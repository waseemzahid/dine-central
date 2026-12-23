import { ALL_PAYMENT_METHODS, type PaymentMethod } from '@dine/shared';
import { prisma } from './prisma.js';
import { riderCash } from './riders.js';

type Range = { from: Date; to: Date };

/**
 * Money by payment mode: what came in, what went back, and the difference. Cash is always there
 * (the drawer is counted against it); other modes only once money has moved by them.
 */
export async function salesByMode(where: { shiftId: string } | ({ restaurantId: string } & Range)) {
  const rows = await prisma.payment.groupBy({
    by: ['method', 'kind'],
    where:
      'shiftId' in where
        ? { shiftId: where.shiftId }
        : { restaurantId: where.restaurantId, createdAt: { gte: where.from, lt: where.to } },
    _sum: { amount: true, tip: true },
    _count: { _all: true },
  });
  return ALL_PAYMENT_METHODS.filter(
    (method) => method === 'CASH' || rows.some((r) => r.method === method),
  ).map((method) => {
    const pay = rows.find((r) => r.method === method && r.kind === 'PAYMENT');
    const ref = rows.find((r) => r.method === method && r.kind === 'REFUND');
    const received = pay?._sum.amount ?? 0;
    const refunded = ref?._sum.amount ?? 0;
    return {
      method: method as PaymentMethod,
      count: pay?._count._all ?? 0,
      received,
      refunded,
      net: received - refunded,
      /** For the staff, on top of the bills; never part of received or net (Day 27). */
      tips: pay?._sum.tip ?? 0,
    };
  });
}

/**
 * Bills settled in a period: how many, for how many guests, and the tax breakdown of what was
 * sold. The dashboard, the day closing and the revenue reports all start from these numbers.
 * A bill without a guest count (takeaway, delivery, nobody typed it) counts as one guest.
 */
export async function billSummary(restaurantId: string, range: Range) {
  const s = await prisma.invoice.aggregate({
    where: { restaurantId, status: 'PAID', paidAt: { gte: range.from, lt: range.to } },
    _count: { _all: true },
    _sum: {
      subtotal: true,
      discount: true,
      serviceCharge: true,
      tax: true,
      deliveryCharge: true,
      total: true,
      guests: true,
    },
  });
  const uncounted = await prisma.invoice.count({
    where: {
      restaurantId,
      status: 'PAID',
      paidAt: { gte: range.from, lt: range.to },
      guests: null,
    },
  });
  const open = await prisma.invoice.aggregate({
    where: { restaurantId, status: 'ISSUED' },
    _count: { _all: true },
    _sum: { total: true },
  });
  const openOrders = await prisma.order.count({
    where: { restaurantId, status: { in: ['OPEN', 'HELD'] } },
  });
  const bills = s._count._all;
  const total = s._sum.total ?? 0;
  return {
    bills,
    guests: (s._sum.guests ?? 0) + uncounted,
    averageTicket: bills ? Math.round(total / bills) : 0,
    subtotal: s._sum.subtotal ?? 0,
    discount: s._sum.discount ?? 0,
    serviceCharge: s._sum.serviceCharge ?? 0,
    tax: s._sum.tax ?? 0,
    deliveryCharge: s._sum.deliveryCharge ?? 0,
    total,
    unpaidBills: open._count._all,
    unpaidTotal: open._sum.total ?? 0,
    openOrders,
  };
}

/**
 * The drawer from opening to now (or to closing): sales by mode, and the cash that should be
 * in it = float + cash taken + cash tips − cash refunded + pay-ins − pay-outs. Tips stay in the
 * drawer until they are handed to the staff with a pay-out. When counted, the variance
 * is counted − expected, so Rs 500 short shows as −500.
 */
export async function shiftReport(shiftId: string) {
  const shift = await prisma.shift.findUniqueOrThrow({
    where: { id: shiftId },
    include: {
      openedBy: { select: { name: true } },
      closedBy: { select: { name: true } },
      movements: { orderBy: { createdAt: 'asc' }, include: { by: { select: { name: true } } } },
    },
  });
  const modes = await salesByMode({ shiftId });
  const cash = modes.find((m) => m.method === 'CASH')!;
  const payIns = shift.movements
    .filter((m) => m.kind === 'PAY_IN')
    .reduce((a, m) => a + m.amount, 0);
  const payOuts = shift.movements
    .filter((m) => m.kind === 'PAY_OUT')
    .reduce((a, m) => a + m.amount, 0);
  const expectedCash = shift.openingFloat + cash.net + cash.tips + payIns - payOuts;
  const bills = await billSummary(shift.restaurantId, {
    from: shift.openedAt,
    to: shift.closedAt ?? new Date(),
  });

  return {
    id: shift.id,
    status: shift.status,
    openedAt: shift.openedAt,
    openedBy: shift.openedBy.name,
    closedAt: shift.closedAt,
    closedBy: shift.closedBy?.name ?? null,
    openingFloat: shift.openingFloat,
    modes,
    received: modes.reduce((a, m) => a + m.received, 0),
    refunded: modes.reduce((a, m) => a + m.refunded, 0),
    cash: {
      float: shift.openingFloat,
      sales: cash.received,
      refunds: cash.refunded,
      tips: cash.tips,
      payIns,
      payOuts,
      expected: shift.status === 'CLOSED' ? (shift.expectedCash ?? expectedCash) : expectedCash,
      counted: shift.countedCash,
      variance: shift.variance,
    },
    /** Cash riders had collected and not handed in (when the shift closed, or now). */
    riders: await riderCash(shift.restaurantId, shift.closedAt ?? undefined),
    movements: shift.movements.map((m) => ({
      id: m.id,
      kind: m.kind,
      amount: m.amount,
      reason: m.reason,
      by: m.by.name,
      createdAt: m.createdAt,
    })),
    bills,
    closeNote: shift.closeNote,
  };
}
export type ShiftReport = Awaited<ReturnType<typeof shiftReport>>;

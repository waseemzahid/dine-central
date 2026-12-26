import { randomBytes } from 'node:crypto';
import { totalsWithPoints } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { nextNumber } from './counters.js';
import { conflict } from './errors.js';
import { addEntry, earnPoints } from './loyalty.js';
import { queueFeedback } from './message-jobs.js';
import { orderDiscount } from './order-shape.js';
import { prisma } from './prisma.js';
import { releaseTable } from './tables.js';

type Tx = Prisma.TransactionClient;

/** One billed line as copied onto the invoice. */
export interface InvoiceLine {
  id: string;
  name: string;
  variantName: string | null;
  extras: string[];
  note: string | null;
  quantity: number;
  unitPaisa: number;
  amountPaisa: number;
}

const formatNumber = (prefix: string, n: number) => `${prefix}${String(n).padStart(6, '0')}`;

/**
 * Issues the bill for a locked order: takes the next invoice number and copies the lines and
 * totals in. Runs inside the caller's transaction, so a failure gives the number back and the
 * series never skips; the counter row lock means two tills never get the same number.
 */
export async function issueInvoice(tx: Tx, restaurantId: string, orderId: string, userId: string) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      table: { select: { label: true } },
      items: {
        where: { status: { not: 'VOIDED' } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: { modifiers: { select: { name: true } } },
      },
    },
  });
  if (order.items.some((i) => i.status === 'PENDING'))
    throw conflict('Send the new items to the kitchen before printing the bill', 'UNSENT_ITEMS');
  if (order.items.length === 0) throw conflict('There is nothing on this order to bill', 'EMPTY');

  const s = await tx.restaurantSettings.upsert({
    where: { restaurantId },
    create: { restaurantId },
    update: {},
  });
  const discount = orderDiscount(order);
  const serviceChargeBp = order.type === 'DINE_IN' ? s.serviceChargeBp : 0;
  // Points the guest asked to use (Day 32) come off as money, after any staff discount.
  const asked = order.guestId && s.loyaltyEnabled ? order.pointsRedeemed : 0;
  const priced = totalsWithPoints(
    {
      lines: order.items.map((i) => ({
        unitPaisa: i.unitPaisa,
        quantity: i.quantity,
        taxInclusive: i.taxInclusive,
      })),
      discount,
      taxRateBp: s.taxRateBp,
      serviceChargeBp,
      pricesIncludeTax: s.pricesIncludeTax,
      deliveryCharge: order.deliveryChargePaisa,
    },
    asked,
    s.pointValuePaisa,
  );
  const totals = priced.totals;
  const labels = [
    !discount
      ? null
      : discount.kind === 'percent'
        ? `Discount (${discount.bp / 100}%)`
        : 'Discount',
    priced.points ? `${priced.points} points` : null,
  ].filter(Boolean);
  const lines: InvoiceLine[] = order.items.map((i) => ({
    id: i.id,
    name: i.name,
    variantName: i.variantName,
    extras: i.contents.length ? i.contents : i.modifiers.map((m) => m.name),
    note: i.note,
    quantity: i.quantity,
    unitPaisa: i.unitPaisa,
    amountPaisa: i.unitPaisa * i.quantity,
  }));

  const invoiceNo = await nextNumber(tx, restaurantId, 'invoice');
  const invoice = await tx.invoice.create({
    data: {
      restaurantId,
      orderId,
      invoiceNo,
      number: formatNumber(s.invoicePrefix, invoiceNo),
      orderNo: order.orderNo,
      orderType: order.type,
      tableLabel: order.table?.label ?? null,
      guests: order.guests,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      lines: lines as unknown as Prisma.InputJsonValue,
      itemCount: totals.itemCount,
      subtotal: totals.subtotal,
      discount: totals.discount,
      discountLabel: labels.length ? labels.join(' + ') : null,
      pointsRedeemed: priced.points,
      pointsValue: priced.pointsValue,
      netBeforeTax: totals.netBeforeTax,
      serviceCharge: totals.serviceCharge,
      serviceChargeBp,
      tax: totals.tax,
      deliveryCharge: totals.deliveryCharge,
      taxRateBp: s.taxRateBp,
      taxLabel: s.taxLabel,
      pricesIncludeTax: s.pricesIncludeTax,
      total: totals.total,
      shareToken: randomBytes(18).toString('base64url'),
      discountApprovedById: order.discountApprovedById,
      billedById: userId,
    },
  });
  // The points leave the balance with the bill, in the same transaction: if the guest no longer
  // has them, nothing is billed. Reopening the bill gives them back (restoreRedeemed).
  if (priced.points && order.guestId) {
    const member = await tx.guest.findFirst({
      where: { id: order.guestId, restaurantId, loyaltyJoinedAt: { not: null } },
      select: { id: true },
    });
    if (!member) throw conflict('This guest is not a loyalty member', 'NOT_A_MEMBER');
    await addEntry(tx, {
      restaurantId,
      guestId: order.guestId,
      kind: 'REDEEM',
      points: -priced.points,
      invoiceId: invoice.id,
      note: invoice.number,
      byId: userId,
    });
  }
  return invoice;
}

/** Locks an invoice row for a payment, split or refund. */
export async function lockInvoice(tx: Tx, restaurantId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM invoices WHERE id = ${id} AND restaurant_id = ${restaurantId} FOR UPDATE`;
  return rows.length > 0;
}

// ───────────────────────── Reading ─────────────────────────

export const invoiceInclude = {
  billedBy: { select: { name: true } },
  cancelledBy: { select: { name: true } },
  order: { select: { customerAddress: true } },
  splits: { orderBy: { position: 'asc' } },
  payments: {
    orderBy: { createdAt: 'asc' },
    include: { takenBy: { select: { name: true } }, approvedBy: { select: { name: true } } },
  },
  restaurant: {
    select: {
      name: true,
      phone: true,
      address: true,
      city: true,
      logoUrl: true,
      settings: {
        select: {
          currencySymbol: true,
          timezone: true,
          receiptHeader: true,
          receiptFooter: true,
          taxNumber: true,
        },
      },
    },
  },
} satisfies Prisma.InvoiceInclude;

type InvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof invoiceInclude }>;

const sum = (xs: { amount: number }[]) => xs.reduce((a, x) => a + x.amount, 0);

export function serializeInvoice(inv: InvoiceRow) {
  const lines = inv.lines as unknown as InvoiceLine[];
  const byId = new Map(lines.map((l) => [l.id, l]));
  const payments = inv.payments.filter((p) => p.kind === 'PAYMENT');
  const refunds = inv.payments.filter((p) => p.kind === 'REFUND');
  const paid = sum(payments);
  const refunded = sum(refunds);
  const { restaurant: r } = inv;
  return {
    id: inv.id,
    number: inv.number,
    invoiceNo: inv.invoiceNo,
    status: inv.status,
    orderId: inv.orderId,
    orderNo: inv.orderNo,
    orderType: inv.orderType,
    table: inv.tableLabel,
    guests: inv.guests,
    customerName: inv.customerName,
    customerPhone: inv.customerPhone,
    lines,
    itemCount: inv.itemCount,
    subtotal: inv.subtotal,
    discount: inv.discount,
    discountLabel: inv.discountLabel,
    netBeforeTax: inv.netBeforeTax,
    serviceCharge: inv.serviceCharge,
    serviceChargeBp: inv.serviceChargeBp,
    tax: inv.tax,
    deliveryCharge: inv.deliveryCharge,
    /** Delivery: where the rider takes it. */
    address: inv.order.customerAddress,
    taxRateBp: inv.taxRateBp,
    taxLabel: inv.taxLabel,
    pricesIncludeTax: inv.pricesIncludeTax,
    pointsRedeemed: inv.pointsRedeemed,
    pointsValue: inv.pointsValue,
    pointsEarned: inv.pointsEarned,
    total: inv.total,
    paid,
    refunded,
    balance: inv.total - paid,
    /** On top of the bill, for the staff (Day 27). */
    tips: payments.reduce((a, p) => a + p.tip, 0),
    splitMode: inv.splitMode,
    splits: inv.splits.map((s) => {
      const sPaid = sum(payments.filter((p) => p.splitId === s.id));
      const picks = (s.lines as { lineId: string; quantity: number }[] | null) ?? [];
      return {
        id: s.id,
        position: s.position,
        label: s.label,
        amount: s.amount,
        paid: sPaid,
        balance: s.amount - sPaid,
        lines: picks.map((p) => ({ ...p, name: byId.get(p.lineId)?.name ?? '' })),
      };
    }),
    payments: inv.payments.map((p) => ({
      id: p.id,
      kind: p.kind,
      method: p.method,
      amount: p.amount,
      tip: p.tip,
      tendered: p.tendered,
      change: p.change,
      reference: p.reference,
      reason: p.reason,
      splitId: p.splitId,
      takenBy: p.takenBy.name,
      approvedBy: p.approvedBy?.name ?? null,
      createdAt: p.createdAt,
    })),
    shareToken: inv.shareToken,
    printCount: inv.printCount,
    billedBy: inv.billedBy.name,
    createdAt: inv.createdAt,
    paidAt: inv.paidAt,
    cancelledAt: inv.cancelledAt,
    cancelledBy: inv.cancelledBy?.name ?? null,
    cancelReason: inv.cancelReason,
    restaurant: {
      name: r.name,
      phone: r.phone,
      address: [r.address, r.city].filter(Boolean).join(', ') || null,
      logoUrl: r.logoUrl,
      taxNumber: r.settings?.taxNumber ?? null,
      receiptHeader: r.settings?.receiptHeader ?? null,
      receiptFooter: r.settings?.receiptFooter ?? null,
      currencySymbol: r.settings?.currencySymbol ?? '£',
      timezone: r.settings?.timezone ?? 'Europe/London',
    },
  };
}
export type InvoiceView = ReturnType<typeof serializeInvoice>;

export async function loadInvoice(restaurantId: string, id: string) {
  const inv = await prisma.invoice.findFirst({
    where: { id, restaurantId },
    include: invoiceInclude,
  });
  return inv ? serializeInvoice(inv) : null;
}

/** The order's current bill: the one not cancelled. */
export async function activeInvoiceId(restaurantId: string, orderId: string) {
  const inv = await prisma.invoice.findFirst({
    where: { restaurantId, orderId, status: { not: 'CANCELLED' } },
    select: { id: true },
  });
  return inv?.id ?? null;
}

// ───────────────────────── Settling ─────────────────────────

/**
 * Closes a fully paid bill: the invoice is PAID, the order PAID, its table freed and its
 * booking (if the party came from one) completed.
 */
export async function settle(tx: Tx, restaurantId: string, invoiceId: string) {
  const now = new Date();
  const inv = await tx.invoice.update({
    where: { id: invoiceId },
    data: { status: 'PAID', paidAt: now },
  });
  const order = await tx.order.update({ where: { id: inv.orderId }, data: { status: 'PAID' } });
  await releaseTable(tx, restaurantId, order.tableId);
  await tx.reservation.updateMany({
    where: { orderId: order.id, status: 'SEATED' },
    data: { status: 'COMPLETED', closedAt: now },
  });
  await earnPoints(tx, restaurantId, invoiceId);
  await queueFeedback(tx, restaurantId, order, now);
}

/**
 * Puts the booking deposit of a seated party onto their new bill, so it counts as paid.
 * Returns true if the deposit covers the whole bill (the caller settles it).
 * A deposit that was refunded (even partly) stays off the bill.
 */
export async function applyDeposit(tx: Tx, orderId: string, invoiceId: string, total: number) {
  const booking = await tx.reservation.findUnique({ where: { orderId }, select: { id: true } });
  if (!booking) return false;
  const refunds = await tx.payment.count({
    where: { reservationId: booking.id, kind: 'REFUND' },
  });
  if (refunds) return false;
  await tx.payment.updateMany({
    where: { reservationId: booking.id, kind: 'PAYMENT', invoiceId: null },
    data: { invoiceId },
  });
  const paid = await tx.payment.aggregate({
    where: { invoiceId, kind: 'PAYMENT' },
    _sum: { amount: true },
  });
  return (paid._sum.amount ?? 0) >= total;
}

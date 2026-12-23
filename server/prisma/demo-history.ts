/**
 * Sixty days of made-up trading for the demo restaurant (Days 26-30): orders, bills, payments,
 * drawers, voids, discounts, refunds, tips, a roster and clocked hours, so the revenue page has
 * something to show. The same numbers every time the seed runs, only the dates move.
 *
 * Runs after the opening stock was counted: what the past orders used is added to that first
 * count and taken off again order by order, so the stock ends where the seed put it.
 */
import { randomUUID } from 'node:crypto';
import {
  UNIT_INFO,
  addDays,
  calculateTotals,
  weekStart,
  type OrderType,
  type PaymentMethod,
  type Unit,
} from '@dine/shared';
import type { Prisma } from '../src/generated/prisma/client.js';
import { atMinute, today } from '../src/lib/dates.js';
import { prisma } from '../src/lib/prisma.js';

const DAYS = 60;
const TZ = 'Europe/London';

/** A small random generator with a fixed start, so the demo is the same every time. */
let seed = 20261215;
const rnd = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
function weighted<T>(rows: readonly (readonly [T, number])[]): T {
  let left = rnd() * rows.reduce((a, r) => a + r[1], 0);
  for (const [value, weight] of rows) if ((left -= weight) < 0) return value;
  return rows[rows.length - 1][0];
}

/** How often a dish is picked; whatever is not listed is hardly ever ordered. */
const POPULAR: Record<string, number> = {
  'Chicken Karahi': 14,
  'Chicken Biryani': 13,
  'BBQ Platter': 7,
  'Zinger Burger': 10,
  'Chicken Tikka': 9,
  'Seekh Kebab (4)': 8,
  'Mutton Karahi': 4,
  'Mutton Biryani': 5,
  'Beef Burger': 4,
  'Daal Makhni': 4,
  'Gulab Jamun (2)': 4,
  Kheer: 2,
  'Chicken Pulao': 2,
};
const BREADS = [
  ['Plain Naan', 6],
  ['Garlic Naan', 4],
  ['Roghni Naan', 2],
] as const;
const DRINKS = [
  ['Mint Margarita', 5],
  ['Soft Drink 1.5 L', 5],
  ['Lassi', 3],
] as const;
/** Lunch, a quiet afternoon and a long dinner. */
const HOURS = [
  [12, 4],
  [13, 9],
  [14, 7],
  [15, 3],
  [16, 2],
  [17, 3],
  [18, 6],
  [19, 11],
  [20, 16],
  [21, 15],
  [22, 8],
] as const;
/** Sunday first. Friday and the weekend are the busy days. */
const ORDERS_ON = [34, 17, 18, 20, 23, 32, 38];

export async function addHistory(restaurantId: string) {
  const now = new Date();
  const todayIs = today(TZ, now);
  const [users, dishes, tables, settings, recipes, ingredients] = await Promise.all([
    prisma.user.findMany({ where: { restaurantId }, orderBy: { createdAt: 'asc' } }),
    prisma.menuItem.findMany({ where: { restaurantId }, include: { variants: true } }),
    prisma.diningTable.findMany({ where: { restaurantId }, orderBy: { label: 'asc' } }),
    prisma.restaurantSettings.findUniqueOrThrow({ where: { restaurantId } }),
    prisma.recipeLine.findMany({ where: { restaurantId } }),
    prisma.ingredient.findMany({ where: { restaurantId } }),
  ]);
  const who = (role: string) => users.filter((u) => u.role === role);
  const [cashier] = who('CASHIER');
  const [manager] = who('MANAGER');
  const [rider] = who('RIDER');
  const [chef] = who('CHEF');
  const waiters = who('WAITER');
  const dish = new Map(dishes.map((d) => [d.name, d]));
  const unit = new Map(ingredients.map((i) => [i.id, { unit: i.unit as Unit, cost: i.costPaisa }]));

  const orders: Prisma.OrderCreateManyInput[] = [];
  const items: Prisma.OrderItemCreateManyInput[] = [];
  const invoices: Prisma.InvoiceCreateManyInput[] = [];
  const payments: Prisma.PaymentCreateManyInput[] = [];
  const shifts: Prisma.ShiftCreateManyInput[] = [];
  const cashOut: Prisma.CashMovementCreateManyInput[] = [];
  const log: Prisma.AuditLogCreateManyInput[] = [];
  const used: { ingredientId: string; quantity: number; orderItemId: string; at: Date }[] = [];
  let orderNo = 0;
  let invoiceNo = 0;

  for (let back = DAYS; back >= 0; back--) {
    const date = addDays(todayIs, -back);
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    // Business grows a little from week to week.
    const count = Math.round(ORDERS_ON[weekday] * (1 - back / 200) * (0.85 + rnd() * 0.3));
    const starts = Array.from({ length: count }, () => weighted(HOURS) * 60 + between(0, 59)).sort(
      (a, b) => a - b,
    );

    const opened = atMinute(date, 11 * 60 + 30, TZ);
    const closed = atMinute(date, 23 * 60 + 50, TZ);
    if (opened.getTime() > now.getTime() - 60 * 60_000) continue; // before opening time today
    const shift = { id: randomUUID(), float: 20_000, cash: 0, tips: 0 };
    let ended = closed < now ? closed : now;

    for (const start of starts) {
      const createdAt = atMinute(date, start, TZ);
      const type: OrderType = weighted([
        ['DINE_IN', 55],
        ['TAKEAWAY', 20],
        ['DELIVERY', 25],
      ]);
      const paidAt = new Date(
        createdAt.getTime() + between(type === 'DINE_IN' ? 35 : 15, 75) * 60_000,
      );
      if (paidAt >= now || paidAt >= closed) continue;

      const id = randomUUID();
      const guests = type === 'DINE_IN' ? weighted([[2, 5], [3, 3], [4, 5], [5, 2], [6, 2], [8, 1]]) : null; // prettier-ignore
      const table = guests ? tables.filter((t) => t.capacity >= guests)[between(0, 3)] : null;
      const by = type === 'DINE_IN' ? weighted([[waiters[0], 5], [waiters[1], 3]]) : cashier; // prettier-ignore
      const base = { restaurantId, orderId: id, addedById: by.id, createdAt, updatedAt: paidAt };
      const lines: Prisma.OrderItemCreateManyInput[] = [];
      const add = (name: string, quantity: number) => {
        const d = dish.get(name)!;
        const size = d.variants.length ? d.variants[between(0, d.variants.length - 1)] : null;
        const line = {
          ...base,
          id: randomUUID(),
          kind: 'ITEM' as const,
          menuItemId: d.id,
          variantId: size?.id ?? null,
          name: d.name,
          variantName: size?.name ?? null,
          contents: [],
          unitPaisa: size?.pricePaisa ?? d.pricePaisa,
          quantity,
          status: 'SERVED' as const,
        };
        lines.push(line);
        for (const r of recipes)
          if (r.menuItemId === d.id && r.variantId === (size?.id ?? null))
            used.push({
              ingredientId: r.ingredientId,
              quantity: Number(r.quantity) * quantity,
              orderItemId: line.id,
              at: createdAt,
            });
      };
      const people = guests ?? between(1, 4);
      const mains = new Set<string>();
      for (let i = 0; i < Math.max(1, Math.round(people * 0.7)); i++)
        mains.add(weighted(Object.entries(POPULAR)));
      mains.forEach((m) =>
        add(m, m.includes('Burger') || m.includes('Biryani') ? between(1, 2) : 1),
      );
      if (![...mains].every((m) => m.includes('Burger'))) add(weighted(BREADS), people);
      if (rnd() < 0.75) add(weighted(DRINKS), Math.max(1, Math.round(people / 2)));

      const order: Prisma.OrderCreateManyInput = {
        id,
        restaurantId,
        orderNo: ++orderNo,
        type,
        status: 'PAID',
        tableId: table?.id,
        guests,
        customerName: type === 'DINE_IN' ? null : weighted([['Hamza Tariq', 1], ['Maria Noor', 1], ['Usman Ali', 1], ['Zara Sheikh', 1]]), // prettier-ignore
        deliveryChargePaisa: type === 'DELIVERY' ? settings.deliveryChargePaisa : 0,
        riderId: type === 'DELIVERY' ? rider.id : null,
        dispatchedAt: type === 'DELIVERY' ? new Date(paidAt.getTime() - 12 * 60_000) : null,
        deliveredAt: type === 'DINE_IN' ? null : paidAt,
        createdById: by.id,
        createdAt,
        updatedAt: paidAt,
      };
      const note = (
        e: Omit<Prisma.AuditLogCreateManyInput, 'restaurantId' | 'orderId' | 'orderNo'>,
      ) => log.push({ restaurantId, orderId: id, orderNo: order.orderNo, ...e });

      // Now and then the whole order is called off, or one line is sent back.
      if (rnd() < 0.008) {
        const reason = 'Guests left';
        order.status = 'VOIDED';
        Object.assign(order, { voidReason: reason, voidedById: manager.id, voidedAt: paidAt });
        const amount = lines.reduce((a, l) => a + l.unitPaisa * l.quantity, 0);
        lines.forEach(
          (l) =>
          Object.assign(l, { status: 'VOIDED', voidReason: reason, voidedById: manager.id, voidedAt: paidAt }), // prettier-ignore
        );
        note({
          action: 'ORDER_VOID',
          byId: manager.id,
          summary: `${lines.length} item${lines.length === 1 ? '' : 's'}${table ? `, table ${table.label}` : ''}`,
          amountPaisa: amount,
          reason,
          createdAt: paidAt,
        });
        orders.push(order);
        items.push(...lines);
        continue;
      }
      if (lines.length > 1 && rnd() < 0.02) {
        const l = lines[lines.length - 1];
        const at = new Date(createdAt.getTime() + 9 * 60_000);
        const reason = weighted([['Wrong item', 3], ['Guest changed their mind', 3], ['Too salty', 1]]); // prettier-ignore
        Object.assign(l, { status: 'VOIDED', voidReason: reason, voidedById: by.id, voidedAt: at });
        note({
          action: 'ITEM_VOID',
          byId: by.id,
          approvedById: by.role === 'WAITER' ? manager.id : null,
          summary: `${l.quantity} x ${l.name}${l.variantName ? ` (${l.variantName})` : ''}`,
          amountPaisa: l.unitPaisa * l.quantity,
          reason,
          createdAt: at,
        });
      }
      const billed = lines.filter((l) => l.status !== 'VOIDED');
      let percent = 0; // basis points
      if (rnd() < 0.05) {
        const value = weighted([[500, 2], [1000, 3], [1500, 1]]); // prettier-ignore
        percent = value;
        Object.assign(order, {
          discountKind: 'PERCENT',
          discountValue: value,
          discountApprovedById: manager.id,
        });
      }
      const totals = calculateTotals({
        lines: billed.map((l) => ({
          unitPaisa: l.unitPaisa,
          quantity: l.quantity,
          taxInclusive: null,
        })),
        discount: percent ? { kind: 'percent', bp: percent } : undefined,
        taxRateBp: settings.taxRateBp,
        serviceChargeBp: type === 'DINE_IN' ? settings.serviceChargeBp : 0,
        pricesIncludeTax: settings.pricesIncludeTax,
        deliveryCharge: Number(order.deliveryChargePaisa),
      });
      const number = `${settings.invoicePrefix}${String(++invoiceNo).padStart(6, '0')}`;
      const invoiceId = randomUUID();
      invoices.push({
        id: invoiceId,
        restaurantId,
        orderId: id,
        invoiceNo,
        number,
        status: 'PAID',
        orderNo: order.orderNo,
        orderType: type,
        tableLabel: table?.label,
        guests,
        customerName: order.customerName,
        lines: billed.map((l) => ({
          id: l.id,
          name: l.name,
          variantName: l.variantName,
          extras: [],
          note: null,
          quantity: l.quantity,
          unitPaisa: l.unitPaisa,
          amountPaisa: l.unitPaisa * l.quantity,
        })) as Prisma.InputJsonValue,
        itemCount: totals.itemCount,
        subtotal: totals.subtotal,
        discount: totals.discount,
        discountLabel: percent ? `${percent / 100}%` : null,
        netBeforeTax: totals.netBeforeTax,
        serviceCharge: totals.serviceCharge,
        serviceChargeBp: type === 'DINE_IN' ? settings.serviceChargeBp : 0,
        tax: totals.tax,
        deliveryCharge: totals.deliveryCharge,
        taxRateBp: settings.taxRateBp,
        taxLabel: settings.taxLabel,
        pricesIncludeTax: settings.pricesIncludeTax,
        total: totals.total,
        shareToken: randomUUID().replaceAll('-', ''),
        printCount: 1,
        discountApprovedById: percent ? manager.id : null,
        billedById: by.id,
        createdAt: new Date(paidAt.getTime() - 4 * 60_000),
        paidAt,
      });
      if (percent)
        note({
          action: 'DISCOUNT',
          byId: by.id,
          approvedById: manager.id,
          summary: `${percent / 100}%`,
          amountPaisa: totals.discount,
          createdAt: new Date(paidAt.getTime() - 5 * 60_000),
        });

      const method: PaymentMethod = weighted([
        ['CASH', 20],
        ['CARD', 38],
        ['AMEX', 5],
        ['APPLE_PAY', 20],
        ['GOOGLE_PAY', 10],
        ['PAY_BY_BANK', 4],
        ['GIFT_CARD', 3],
      ]);
      const tip = type === 'DINE_IN' && rnd() < 0.3 ? between(1, 6) * 100 : 0;
      const pay = { restaurantId, invoiceId, method, takenById: cashier.id };
      payments.push({
        ...pay,
        shiftId: shift.id,
        amount: totals.total,
        tip,
        tendered: method === 'CASH' ? totals.total + tip : null,
        change: method === 'CASH' ? 0 : null,
        reference: method === 'CASH' ? null : String(between(100000, 999999)),
        createdAt: paidAt,
      });
      if (method === 'CASH') {
        shift.cash += totals.total + tip;
        shift.tips += tip;
      }
      const back2 = new Date(paidAt.getTime() + 20 * 60_000);
      if (rnd() < 0.006 && back2 < ended) {
        const amount = Math.min(totals.total, billed[0].unitPaisa);
        payments.push({
          ...pay,
          shiftId: shift.id,
          kind: 'REFUND',
          amount,
          reason: 'Food was cold',
          approvedById: manager.id,
          createdAt: back2,
        });
        if (method === 'CASH') shift.cash -= amount;
        note({
          action: 'REFUND',
          byId: cashier.id,
          approvedById: manager.id,
          invoiceNo: number,
          summary: `${method === 'CASH' ? 'Cash' : 'Other'} refund`,
          amountPaisa: amount,
          reason: 'Food was cold',
          createdAt: back2,
        });
      }
      orders.push(order);
      items.push(...lines);
    }

    // The drawer: tips paid out to the waiters, then counted. Mostly right, sometimes a little off.
    ended = closed < now ? closed : new Date(now.getTime() - 60_000);
    if (shift.tips)
      cashOut.push({
        restaurantId,
        shiftId: shift.id,
        kind: 'PAY_OUT',
        amount: shift.tips,
        reason: 'Tips to the waiters',
        byId: cashier.id,
        createdAt: ended,
      });
    const expected = shift.float + shift.cash - shift.tips;
    const variance = rnd() < 0.8 ? 0 : between(-5, 3) * 50;
    shifts.push({
      id: shift.id,
      restaurantId,
      status: 'CLOSED',
      openingFloat: shift.float,
      openedById: cashier.id,
      openedAt: opened,
      closedById: cashier.id,
      closedAt: ended,
      expectedCash: expected,
      countedCash: expected + variance,
      variance,
    });
  }

  // ── Stock: every order took its ingredients ──
  const movements: Prisma.StockMovementCreateManyInput[] = [];
  const begin = atMinute(addDays(todayIs, -DAYS), 9 * 60, TZ);
  const openings = await prisma.stockMovement.findMany({
    where: { restaurantId, kind: 'OPENING' },
  });
  const left = new Map<string, number>();
  const milli = (v: number) => Math.round(v * 1000) / 1000;
  const worth = (ingredientId: string, quantity: number) => {
    const u = unit.get(ingredientId)!;
    return Math.round((quantity * u.cost) / UNIT_INFO[u.unit].factor);
  };
  for (const o of openings) {
    const more = used
      .filter((m) => m.ingredientId === o.ingredientId)
      .reduce((a, m) => a + m.quantity, 0);
    const quantity = milli(Number(o.quantity) + more);
    left.set(o.ingredientId, quantity);
    await prisma.stockMovement.update({
      where: { id: o.id },
      data: {
        quantity,
        balance: quantity,
        valuePaisa: worth(o.ingredientId, quantity),
        createdAt: begin,
      },
    });
  }
  await prisma.stockCount.updateMany({
    where: { restaurantId, note: 'Opening stock' },
    data: { createdAt: begin },
  });
  used.sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const m of used) {
    const balance = milli((left.get(m.ingredientId) ?? 0) - m.quantity);
    left.set(m.ingredientId, balance);
    movements.push({
      restaurantId,
      ingredientId: m.ingredientId,
      kind: 'SALE',
      quantity: -m.quantity,
      balance,
      valuePaisa: -worth(m.ingredientId, m.quantity),
      orderItemId: m.orderItemId,
      byId: cashier.id,
      createdAt: m.at,
    });
  }

  // ── Roster: this week and the one before; clocked hours for the last two weeks ──
  const monday = weekStart(todayIs);
  const week = [
    { u: manager, off: 1, start: 12 * 60, end: 22 * 60 },
    { u: cashier, off: 2, start: 11 * 60 + 30, end: 24 * 60 },
    { u: waiters[0], off: 1, start: 12 * 60, end: 21 * 60 },
    { u: waiters[1], off: 3, start: 16 * 60, end: 24 * 60 },
    { u: chef, off: 2, start: 11 * 60, end: 23 * 60 },
    { u: rider, off: 4, start: 13 * 60, end: 23 * 60 },
  ];
  const roster: Prisma.RosterShiftCreateManyInput[] = [];
  const clocked: Prisma.AttendanceCreateManyInput[] = [];
  for (let d = -7; d < 7; d++)
    for (const s of week) {
      if ((d + 7) % 7 === s.off) continue; // their day off
      const date = addDays(monday, d);
      roster.push({ restaurantId, userId: s.u.id, date, startMin: s.start, endMin: s.end });
      const clockIn = new Date(
        atMinute(date, s.start, TZ).getTime() + between(-9, rnd() < 0.15 ? 35 : 3) * 60_000,
      );
      if (clockIn >= now) continue;
      const out = new Date(atMinute(date, s.end, TZ).getTime() + between(-5, 20) * 60_000);
      clocked.push({
        restaurantId,
        userId: s.u.id,
        clockIn,
        clockOut: out < now ? out : null,
      });
    }

  await prisma.$transaction(
    async (tx) => {
      await tx.shift.createMany({ data: shifts });
      await tx.cashMovement.createMany({ data: cashOut });
      for (const part of chunks(orders)) await tx.order.createMany({ data: part });
      for (const part of chunks(items)) await tx.orderItem.createMany({ data: part });
      for (const part of chunks(invoices)) await tx.invoice.createMany({ data: part });
      for (const part of chunks(payments)) await tx.payment.createMany({ data: part });
      for (const part of chunks(movements)) await tx.stockMovement.createMany({ data: part });
      await tx.auditLog.createMany({ data: log });
      await tx.rosterShift.createMany({ data: roster });
      await tx.attendance.createMany({ data: clocked });
      await tx.counter.createMany({
        data: [
          { restaurantId, name: 'order', value: orderNo },
          { restaurantId, name: 'invoice', value: invoiceNo },
        ],
      });
    },
    { timeout: 120_000 },
  );
  // So many rows at once: tell the database, so the first report is as quick as the next.
  await prisma.$executeRawUnsafe(
    'ANALYZE orders, order_items, invoices, payments, stock_movements',
  );
  return { orders: orders.length, days: DAYS };
}

function chunks<T>(rows: T[], size = 1000): T[][] {
  return Array.from({ length: Math.ceil(rows.length / size) }, (_, i) =>
    rows.slice(i * size, (i + 1) * size),
  );
}

import {
  ORDER_TYPES,
  ALL_PAYMENT_METHODS,
  addDays,
  daysBetween,
  foodCostBp,
  FORGOT_CLOCK_OUT_HOURS,
} from '@dine/shared';
import { dailyFigures, type DayFigures } from './daily.js';
import { dayRange, timezoneOf, today } from './dates.js';
import { prisma } from './prisma.js';

/**
 * Revenue and reports (Days 29-30): one range of days looked at from every side. Every split
 * (channel, payment mode, dish, staff member, hour) is built from the same daily figures, so
 * they all add back to the same sales.
 */
type Totals = ReturnType<typeof totalsOf>;

function totalsOf(days: DayFigures[]) {
  const sum = (f: (d: DayFigures) => number) => days.reduce((a, d) => a + f(d), 0);
  const modes = (f: (m: DayFigures['modes'][number]) => number) =>
    sum((d) => d.modes.reduce((a, m) => a + f(m), 0));
  const total = sum((d) => d.total);
  const bills = sum((d) => d.bills);
  return {
    bills,
    guests: sum((d) => d.guests),
    subtotal: sum((d) => d.subtotal),
    discount: sum((d) => d.discount),
    net: sum((d) => d.net),
    serviceCharge: sum((d) => d.serviceCharge),
    tax: sum((d) => d.tax),
    deliveryCharge: sum((d) => d.deliveryCharge),
    total,
    averageTicket: bills ? Math.round(total / bills) : 0,
    refunded: modes((m) => m.refunded),
    tips: modes((m) => m.tips),
  };
}

/** Adds rows of every day together by key, keeping the newest name. */
function gather<T, R>(
  rows: T[],
  key: (r: T) => string,
  start: (r: T) => R,
  add: (a: R, r: T) => void,
) {
  const out = new Map<string, R>();
  for (const r of rows) {
    const k = key(r);
    let a = out.get(k);
    if (!a) out.set(k, (a = start(r)));
    add(a, r);
  }
  return [...out.values()];
}

export async function salesReport(restaurantId: string, from: string, to: string) {
  const tz = await timezoneOf(restaurantId);
  const length = daysBetween(from, to);
  const before = { from: addDays(from, -length), to: addDays(from, -1) };
  // Both periods in one go: they touch, so the missing days are filled with one set of queries.
  const all = await dailyFigures(restaurantId, before.from, to, tz);
  const days = all.slice(length);
  const totals = totalsOf(days);

  const dishes = gather(
    days.flatMap((d) => d.dishes),
    (r) => `${r.id}|${r.size ?? ''}`,
    (r) => ({ ...r, quantity: 0, gross: 0, net: 0, cost: 0, costedNet: 0 }),
    (a, r) => {
      a.name = r.name;
      a.quantity += r.quantity;
      a.gross += r.gross;
      a.net += r.net;
      a.cost += r.cost;
      a.costedNet += r.costedNet;
    },
  ).sort((a, b) => b.gross - a.gross);

  const [menu, staff] = await Promise.all([
    prisma.menuItem.findMany({
      where: { restaurantId, isActive: true, category: { isActive: true } },
      select: { id: true, name: true, createdAt: true, category: { select: { name: true } } },
    }),
    staffReport(restaurantId, from, to, tz, days),
  ]);
  const categories = new Map(menu.map((m) => [m.id, m.category.name]));
  const sold = new Map<string, number>();
  for (const d of dishes) sold.set(d.id, (sold.get(d.id) ?? 0) + d.quantity);

  const cost = dishes.reduce((a, d) => a + d.cost, 0);
  const costedNet = dishes.reduce((a, d) => a + d.costedNet, 0);

  const usual = menu.reduce((a, m) => a + (sold.get(m.id) ?? 0), 0) / Math.max(1, menu.length);
  return {
    from,
    to,
    today: today(tz),
    totals,
    previous: { ...before, ...totalsOf(all.slice(0, length)) } as Totals & typeof before,
    days: days.map((d) => ({
      date: d.date,
      bills: d.bills,
      guests: d.guests,
      total: d.total,
      refunded: d.modes.reduce((a, m) => a + m.refunded, 0),
      channels: Object.fromEntries(d.channels.map((c) => [c.type, c.total])),
    })),
    channels: ORDER_TYPES.map((type) => {
      const rows = days.flatMap((d) => d.channels.filter((c) => c.type === type));
      const total = rows.reduce((a, r) => a + r.total, 0);
      const bills = rows.reduce((a, r) => a + r.bills, 0);
      return { type, bills, total, averageTicket: bills ? Math.round(total / bills) : 0 };
    }),
    modes: ALL_PAYMENT_METHODS.filter(
      (method) => method === 'CASH' || days.some((d) => d.modes.some((m) => m.method === method)),
    ).map((method) => {
      const rows = days.flatMap((d) => d.modes.filter((m) => m.method === method));
      const of = (f: (m: DayFigures['modes'][number]) => number) =>
        rows.reduce((a, m) => a + f(m), 0);
      const received = of((m) => m.received);
      const refunded = of((m) => m.refunded);
      return {
        method,
        count: of((m) => m.count),
        received,
        refunded,
        net: received - refunded,
        tips: of((m) => m.tips),
      };
    }),
    dishes: dishes.map(({ costedNet: costed, ...d }) => ({
      ...d,
      category: d.deal ? 'Deals' : (categories.get(d.id) ?? 'Off the menu'),
      /** Null: no recipe when it was sold, so the cost is not known. */
      costBp: costed > 0 ? foodCostBp(d.cost, costed) : null,
    })),
    /** On the menu for the whole range, and ordered less than half as often as the average dish. */
    slow: menu
      .filter((m) => today(tz, m.createdAt) <= from || (sold.get(m.id) ?? 0) > 0)
      .filter((m) => !sold.get(m.id) || sold.get(m.id)! < usual / 2)
      .map((m) => ({
        id: m.id,
        name: m.name,
        category: m.category.name,
        quantity: sold.get(m.id) ?? 0,
      }))
      .sort((a, b) => a.quantity - b.quantity || a.name.localeCompare(b.name))
      .slice(0, 10),
    foodCost: {
      cost,
      net: costedNet,
      bp: foodCostBp(cost, costedNet),
      /** How much of the food sales have a known cost. */
      coveredBp: totals.net > 0 ? Math.min(10000, Math.round((costedNet * 10000) / totals.net)) : 0,
    },
    hours: gather(
      days.flatMap((d) => d.hours),
      (h) => `${h.day}|${h.hour}`,
      (h) => ({ ...h, bills: 0, total: 0 }),
      (a, h) => {
        a.bills += h.bills;
        a.total += h.total;
      },
    ).sort((a, b) => a.day - b.day || a.hour - b.hour),
    staff,
  };
}
export type SalesReport = Awaited<ReturnType<typeof salesReport>>;

/** What each person did: orders, sales and tips, deliveries, hours, voids and discounts. */
async function staffReport(
  restaurantId: string,
  from: string,
  to: string,
  tz: string,
  days: DayFigures[],
) {
  const range = { gte: dayRange(from, tz).from, lt: dayRange(to, tz).to };
  const [users, voids, discounts, delivered, work] = await Promise.all([
    prisma.user.findMany({
      where: { restaurantId },
      select: { id: true, name: true, role: true, status: true },
    }),
    prisma.auditLog.groupBy({
      by: ['byId'],
      where: { restaurantId, createdAt: range, action: { in: ['ITEM_VOID', 'ORDER_VOID'] } },
      _count: { _all: true },
      _sum: { amountPaisa: true },
    }),
    prisma.auditLog.groupBy({
      by: ['byId'],
      where: { restaurantId, createdAt: range, action: 'DISCOUNT' },
      _count: { _all: true },
    }),
    prisma.order.groupBy({
      by: ['riderId'],
      where: { restaurantId, riderId: { not: null }, deliveredAt: range },
      _count: { _all: true },
    }),
    prisma.attendance.findMany({
      where: { restaurantId, clockIn: range },
      select: { userId: true, clockIn: true, clockOut: true },
    }),
  ]);
  const sales = gather(
    days.flatMap((d) => d.staff),
    (r) => r.id,
    (r) => ({ ...r, bills: 0, guests: 0, total: 0, tips: 0 }),
    (a, r) => {
      a.bills += r.bills;
      a.guests += r.guests;
      a.total += r.total;
      a.tips += r.tips;
    },
  );
  const now = Date.now();
  return users
    .map((u) => {
      const s = sales.find((x) => x.id === u.id);
      const v = voids.find((x) => x.byId === u.id);
      const minutes = work
        .filter((w) => w.userId === u.id)
        .reduce((a, w) => {
          const ms = (w.clockOut?.getTime() ?? now) - w.clockIn.getTime();
          const forgot = !w.clockOut && ms > FORGOT_CLOCK_OUT_HOURS * 3600_000;
          return a + (forgot ? 0 : ms / 60_000);
        }, 0);
      return {
        id: u.id,
        name: u.name,
        role: u.role,
        active: u.status === 'ACTIVE',
        orders: s?.bills ?? 0,
        guests: s?.guests ?? 0,
        sales: s?.total ?? 0,
        averageTicket: s?.bills ? Math.round(s.total / s.bills) : 0,
        tips: s?.tips ?? 0,
        delivered: delivered.find((x) => x.riderId === u.id)?._count._all ?? 0,
        minutes: Math.round(minutes),
        voids: v?._count._all ?? 0,
        voidedPaisa: v?._sum.amountPaisa ?? 0,
        discounts: discounts.find((x) => x.byId === u.id)?._count._all ?? 0,
      };
    })
    .filter((u) => u.active || u.orders || u.tips || u.delivered || u.minutes || u.voids)
    .sort((a, b) => b.sales - a.sales || b.delivered - a.delivered || a.name.localeCompare(b.name));
}

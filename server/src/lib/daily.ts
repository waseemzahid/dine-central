import {
  ORDER_TYPES,
  addDays,
  daysBetween,
  type OrderType,
  type PaymentMethod,
} from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { dayRange, timezoneOf, today } from './dates.js';
import { prisma } from './prisma.js';

/**
 * A day of sales, added up (Day 29). A finished day never changes: bills are counted on the day
 * they were paid and refunds on the day the money went back. So each one is worked out once and
 * kept in daily_summaries; today is always worked out live. The nightly job fills in the day
 * that ended, and a report that finds a day missing fills it itself, so a job that did not run
 * costs a moment, never a wrong number.
 */
export const SUMMARY_VERSION = 1;

export interface DayFigures {
  date: string;
  bills: number;
  guests: number;
  subtotal: number;
  discount: number;
  /** Food after discount, without tax: what food cost is measured against. */
  net: number;
  serviceCharge: number;
  tax: number;
  deliveryCharge: number;
  /** The same "net sales" as the day closing report. */
  total: number;
  channels: { type: OrderType; bills: number; guests: number; total: number }[];
  modes: {
    method: PaymentMethod;
    count: number;
    received: number;
    refunded: number;
    tips: number;
  }[];
  dishes: {
    /** Dish or deal id; a size sells as a row of its own. */
    id: string;
    size: string | null;
    name: string;
    deal: boolean;
    quantity: number;
    /** Menu prices, before discount and tax. */
    gross: number;
    net: number;
    /** What the ingredients cost when they were used, and the part of net it belongs to. */
    cost: number;
    costedNet: number;
  }[];
  /** By whoever took the order; tips on the day they were given. */
  staff: { id: string; bills: number; guests: number; total: number; tips: number }[];
  /** When the orders came in: weekday 0 (Sunday) to 6, hour 0 to 23. */
  hours: { day: number; hour: number; bills: number; total: number }[];
}

const empty = (date: string): DayFigures => ({
  date,
  bills: 0,
  guests: 0,
  subtotal: 0,
  discount: 0,
  net: 0,
  serviceCharge: 0,
  tax: 0,
  deliveryCharge: 0,
  total: 0,
  channels: [],
  modes: [],
  dishes: [],
  staff: [],
  hours: [],
});

type Row = Record<string, unknown> & { date: string };
const n = (v: unknown) => Number(v ?? 0);

/** Adds up every day from `from` to `to` straight from the bills, in five queries. */
async function addUp(restaurantId: string, from: string, to: string, tz: string) {
  const start = dayRange(from, tz).from;
  const end = dayRange(to, tz).to;
  const [bills, channels, money, dishes, staff, tips, hours] = await Promise.all([
    prisma.$queryRaw<Row[]>`
      SELECT to_char(paid_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date,
        COUNT(*) AS bills, SUM(COALESCE(guests, 1)) AS guests, SUM(subtotal) AS subtotal,
        SUM(discount) AS discount, SUM(net_before_tax) AS net, SUM(service_charge) AS service,
        SUM(tax) AS tax, SUM(delivery_charge) AS delivery, SUM(total) AS total
      FROM invoices
      WHERE restaurant_id = ${restaurantId} AND status = 'PAID'
        AND paid_at >= ${start} AND paid_at < ${end}
      GROUP BY 1`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(paid_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date,
        order_type::text AS type, COUNT(*) AS bills, SUM(COALESCE(guests, 1)) AS guests,
        SUM(total) AS total
      FROM invoices
      WHERE restaurant_id = ${restaurantId} AND status = 'PAID'
        AND paid_at >= ${start} AND paid_at < ${end}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(created_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date,
        method::text AS method, COUNT(*) FILTER (WHERE kind = 'PAYMENT') AS count,
        SUM(amount) FILTER (WHERE kind = 'PAYMENT') AS received,
        SUM(amount) FILTER (WHERE kind = 'REFUND') AS refunded, SUM(tip) AS tips
      FROM payments
      WHERE restaurant_id = ${restaurantId} AND created_at >= ${start} AND created_at < ${end}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(b.paid_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date,
        COALESCE(i.menu_item_id, i.combo_id) AS id, i.variant_name AS size, MAX(i.name) AS name,
        i.kind = 'COMBO' AS deal, SUM(i.quantity) AS quantity,
        SUM(i.unit_paisa * i.quantity) AS gross,
        ROUND(SUM(v.net)) AS net, SUM(c.cost) AS cost,
        ROUND(SUM(v.net) FILTER (WHERE c.cost IS NOT NULL)) AS costed
      FROM invoices b
      JOIN order_items i ON i.order_id = b.order_id AND i.status <> 'VOIDED'
      -- The line's share of the discount, and the tax inside its price, are not food sales.
      CROSS JOIN LATERAL (SELECT i.unit_paisa::numeric * i.quantity
        * (1 - b.discount::numeric / NULLIF(b.subtotal, 0))
        / CASE WHEN COALESCE(i.tax_inclusive, b.prices_include_tax)
            THEN 1 + b.tax_rate_bp / 10000.0 ELSE 1 END AS net) v
      -- What was taken off the stock for this line (Day 24), at the cost of that moment.
      LEFT JOIN LATERAL (SELECT -SUM(m.value_paisa) AS cost FROM stock_movements m
        WHERE m.order_item_id = i.id AND m.kind IN ('SALE', 'VOID')) c ON true
      WHERE b.restaurant_id = ${restaurantId} AND b.status = 'PAID'
        AND b.paid_at >= ${start} AND b.paid_at < ${end}
      GROUP BY 1, 2, 3, 5`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(b.paid_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date,
        o.created_by_id AS id, COUNT(*) AS bills, SUM(COALESCE(b.guests, 1)) AS guests,
        SUM(b.total) AS total
      FROM invoices b JOIN orders o ON o.id = b.order_id
      WHERE b.restaurant_id = ${restaurantId} AND b.status = 'PAID'
        AND b.paid_at >= ${start} AND b.paid_at < ${end}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(p.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date,
        o.created_by_id AS id, SUM(p.tip) AS tips
      FROM payments p JOIN invoices b ON b.id = p.invoice_id JOIN orders o ON o.id = b.order_id
      WHERE p.restaurant_id = ${restaurantId} AND p.tip > 0
        AND p.created_at >= ${start} AND p.created_at < ${end}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Row[]>`
      SELECT to_char(b.paid_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date,
        EXTRACT(DOW FROM o.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}) AS day,
        EXTRACT(HOUR FROM o.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${tz}) AS hour,
        COUNT(*) AS bills, SUM(b.total) AS total
      FROM invoices b JOIN orders o ON o.id = b.order_id
      WHERE b.restaurant_id = ${restaurantId} AND b.status = 'PAID'
        AND b.paid_at >= ${start} AND b.paid_at < ${end}
      GROUP BY 1, 2, 3`,
  ]);

  const days = new Map<string, DayFigures>();
  for (let i = 0; i < daysBetween(from, to); i++) {
    const date = addDays(from, i);
    days.set(date, empty(date));
  }
  const on = (r: Row) => days.get(r.date)!;
  for (const r of bills)
    Object.assign(on(r), {
      bills: n(r.bills),
      guests: n(r.guests),
      subtotal: n(r.subtotal),
      discount: n(r.discount),
      net: n(r.net),
      serviceCharge: n(r.service),
      tax: n(r.tax),
      deliveryCharge: n(r.delivery),
      total: n(r.total),
    });
  for (const r of channels)
    on(r).channels.push({
      type: r.type as OrderType,
      bills: n(r.bills),
      guests: n(r.guests),
      total: n(r.total),
    });
  for (const r of money)
    on(r).modes.push({
      method: r.method as PaymentMethod,
      count: n(r.count),
      received: n(r.received),
      refunded: n(r.refunded),
      tips: n(r.tips),
    });
  for (const r of dishes)
    on(r).dishes.push({
      id: String(r.id),
      size: (r.size as string | null) ?? null,
      name: String(r.name),
      deal: Boolean(r.deal),
      quantity: n(r.quantity),
      gross: n(r.gross),
      net: n(r.net),
      cost: n(r.cost),
      costedNet: n(r.costed),
    });
  for (const r of staff)
    on(r).staff.push({
      id: String(r.id),
      bills: n(r.bills),
      guests: n(r.guests),
      total: n(r.total),
      tips: 0,
    });
  for (const r of tips) {
    const list = on(r).staff;
    const row = list.find((s) => s.id === r.id);
    if (row) row.tips = n(r.tips);
    else list.push({ id: String(r.id), bills: 0, guests: 0, total: 0, tips: n(r.tips) });
  }
  for (const r of hours)
    on(r).hours.push({ day: n(r.day), hour: n(r.hour), bills: n(r.bills), total: n(r.total) });
  for (const d of days.values())
    d.channels.sort((a, b) => ORDER_TYPES.indexOf(a.type) - ORDER_TYPES.indexOf(b.type));
  return [...days.values()];
}

/** A bill being paid at the stroke of midnight gets this long to land before a day is closed. */
const SETTLE_MS = 10 * 60_000;

/** The last date that is over for good. */
const lastFinished = (tz: string, at = new Date()) =>
  addDays(today(tz, new Date(at.getTime() - SETTLE_MS)), -1);

/** Works out and keeps the finished days that are missing. Returns how many. */
export async function fillDays(restaurantId: string, from: string, to: string, tz: string) {
  const last = lastFinished(tz);
  const end = to < last ? to : last;
  // A bill that came to nothing (100% off) has no payment, and a deposit has no bill yet.
  const [payment, bill] = await Promise.all([
    prisma.payment.aggregate({ where: { restaurantId }, _min: { createdAt: true } }),
    prisma.invoice.aggregate({ where: { restaurantId, status: 'PAID' }, _min: { paidAt: true } }),
  ]);
  const firsts = [payment._min.createdAt, bill._min.paidAt].flatMap((d) => (d ? [+d] : []));
  if (!firsts.length) return 0;
  const began = today(tz, new Date(Math.min(...firsts)));
  const start = from > began ? from : began; // nothing happened before that
  if (start > end) return 0;

  const have = new Set(
    (
      await prisma.dailySummary.findMany({
        where: { restaurantId, date: { gte: start, lte: end }, version: SUMMARY_VERSION },
        select: { date: true },
      })
    ).map((d) => d.date),
  );
  const missing: string[] = [];
  for (let i = 0; i < daysBetween(start, end); i++) {
    const date = addDays(start, i);
    if (!have.has(date)) missing.push(date);
  }
  if (!missing.length) return 0;
  const wanted = new Set(missing);
  const days = (await addUp(restaurantId, missing[0], missing[missing.length - 1], tz)).filter(
    (d) => wanted.has(d.date),
  );
  await prisma.$transaction([
    prisma.dailySummary.deleteMany({
      where: { restaurantId, date: { in: missing }, version: { not: SUMMARY_VERSION } },
    }),
    prisma.dailySummary.createMany({
      // Two reports opened at the same moment write the same numbers: the first one stays.
      skipDuplicates: true,
      data: days.map(({ date, ...data }) => ({
        restaurantId,
        date,
        sales: data.total,
        bills: data.bills,
        guests: data.guests,
        data: data as unknown as Prisma.InputJsonValue,
        version: SUMMARY_VERSION,
      })),
    }),
  ]);
  return days.length;
}

/** Every day of the range, oldest first: finished days from the table, the rest live. */
export async function dailyFigures(restaurantId: string, from: string, to: string, tz: string) {
  await fillDays(restaurantId, from, to, tz);
  const rows = await prisma.dailySummary.findMany({
    where: { restaurantId, date: { gte: from, lte: to }, version: SUMMARY_VERSION },
  });
  const days = new Map(
    rows.map((r) => [
      r.date,
      { ...empty(r.date), ...(r.data as unknown as Omit<DayFigures, 'date'>), date: r.date },
    ]),
  );
  const now = today(tz);
  const live = addDays(lastFinished(tz), 1);
  const start = from > live ? from : live;
  const end = to < now ? to : now;
  if (start <= end) for (const d of await addUp(restaurantId, start, end, tz)) days.set(d.date, d);
  return Array.from({ length: daysBetween(from, to) }, (_, i) => {
    const date = addDays(from, i);
    return days.get(date) ?? empty(date);
  });
}

/**
 * The nightly job: yesterday for every restaurant, and whatever older days are missing. Stops
 * when its time is up; the next run, or the next report, carries on.
 */
export async function fillSummaries(maxMs = 20_000) {
  const until = Date.now() + maxMs;
  const restaurants = await prisma.restaurant.findMany({
    where: { payments: { some: {} } },
    select: { id: true },
  });
  let days = 0;
  let failed = 0;
  let skipped = 0;
  for (const { id } of restaurants) {
    if (Date.now() > until) {
      skipped += 1;
      continue;
    }
    try {
      const tz = await timezoneOf(id);
      const last = lastFinished(tz);
      days += await fillDays(id, addDays(last, -365), last, tz);
    } catch (err) {
      failed += 1; // one restaurant's trouble must not stop the others
      console.error(`Daily summary failed for restaurant ${id}`, err);
    }
  }
  return { restaurants: restaurants.length, days, failed, skipped };
}

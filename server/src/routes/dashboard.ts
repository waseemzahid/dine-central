import { FORGOT_CLOCK_OUT_HOURS, PASSWORD_ROLES, addDays, boardStage } from '@dine/shared';
import { Router } from 'express';
import { dayRange, timezoneOf, today } from '../lib/dates.js';
import { floorMap } from '../lib/floor.js';
import { can } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { billSummary, salesByMode } from '../lib/shift-report.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * The whole restaurant on one screen (Day 28). The money comes from billSummary and salesByMode,
 * the same two functions as the day closing report, so the two can never disagree.
 */
export const dashboardRouter = Router();
dashboardRouter.use(requireAuth, requireRole(...PASSWORD_ROLES));

const LATE_MIN = 15; // the kitchen display turns red at the same age

dashboardRouter.get('/', async (req, res) => {
  const { restaurantId, role } = tenant(req);
  const tz = await timezoneOf(restaurantId);
  const date = today(tz);
  const range = dayRange(date, tz);
  const now = new Date();
  const yesterday = dayRange(addDays(date, -1), tz);
  const soFar = new Date(yesterday.from.getTime() + (now.getTime() - range.from.getTime()));

  const [money, areas, kots, away, atWork, bookings] = await Promise.all([
    can(restaurantId, role, 'reports.view').then((ok) =>
      ok
        ? Promise.all([
            billSummary(restaurantId, range),
            salesByMode({ restaurantId, ...range }),
            billSummary(restaurantId, { from: yesterday.from, to: soFar }),
          ])
        : null,
    ),
    floorMap(restaurantId),
    prisma.kot.findMany({
      where: { restaurantId, status: { in: ['NEW', 'PREPARING', 'READY'] } },
      orderBy: { createdAt: 'asc' },
      select: { status: true, createdAt: true },
    }),
    prisma.order.findMany({
      where: {
        restaurantId,
        type: { not: 'DINE_IN' },
        OR: [
          { deliveredAt: { gte: range.from } },
          { deliveredAt: null, status: { in: ['OPEN', 'BILLED'] } },
          {
            deliveredAt: null,
            status: 'PAID',
            createdAt: { gte: new Date(now.getTime() - 24 * 3600_000) },
          },
        ],
        status: { in: ['OPEN', 'BILLED', 'PAID'] },
      },
      include: { items: { select: { status: true } } },
    }),
    prisma.attendance.findMany({
      where: {
        restaurantId,
        clockOut: null,
        clockIn: { gt: new Date(now.getTime() - FORGOT_CLOCK_OUT_HOURS * 3600_000) },
      },
      orderBy: { clockIn: 'asc' },
      select: { clockIn: true, user: { select: { name: true, role: true } } },
    }),
    prisma.reservation.count({
      where: {
        restaurantId,
        status: { in: ['PENDING', 'CONFIRMED'] },
        startsAt: { gte: now, lt: range.to },
      },
    }),
  ]);

  const stages = away.map((o) => ({ type: o.type, stage: boardStage(o) }));
  const count = (stage: string, type?: string) =>
    stages.filter((s) => s.stage === stage && (!type || s.type === type)).length;
  const inKitchen = kots.filter((k) => k.status !== 'READY');
  const age = (d: Date) => Math.floor((now.getTime() - d.getTime()) / 60_000);

  res.json({
    date,
    at: now,
    /** Null when the owner has not given this manager the reports. */
    sales: money && {
      ...money[0],
      received: money[1].reduce((a, m) => a + m.received, 0),
      refunded: money[1].reduce((a, m) => a + m.refunded, 0),
      tips: money[1].reduce((a, m) => a + m.tips, 0),
      modes: money[1],
      yesterday: { total: money[2].total, bills: money[2].bills },
    },
    floor: areas.map((a) => ({ id: a.id, name: a.name, tables: a.tables })),
    kitchen: {
      new: kots.filter((k) => k.status === 'NEW').length,
      preparing: kots.filter((k) => k.status === 'PREPARING').length,
      ready: kots.filter((k) => k.status === 'READY').length,
      late: inKitchen.filter((k) => age(k.createdAt) >= LATE_MIN).length,
      oldestMin: inKitchen[0] ? age(inKitchen[0].createdAt) : null,
    },
    delivery: {
      new: count('NEW'),
      preparing: count('PREPARING'),
      ready: count('READY'),
      onTheWay: count('ON_THE_WAY'),
      done: count('DELIVERED'),
    },
    atWork: atWork.map((a) => ({ name: a.user.name, role: a.user.role, since: a.clockIn })),
    bookings,
  });
});

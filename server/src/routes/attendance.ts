import {
  FORGOT_CLOCK_OUT_HOURS,
  addDays,
  attendanceSchema,
  clockLookupSchema,
  clockSchema,
  reportRangeSchema,
  timeToMin,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { env } from '../env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { audit } from '../lib/audit.js';
import { atMinute, clockText, dayRange, timezoneOf, today } from '../lib/dates.js';
import { conflict, notFound, unauthorized } from '../lib/errors.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { hashPin } from '../lib/tokens.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Attendance (Day 27). Staff clock in and out with their PIN on the sign-in page, without
 * signing in. Managers see the hours and correct a forgotten clock-out; corrections are marked
 * and go to the activity log.
 *
 *   POST /api/attendance/lookup  { restaurantSlug, pin }           who it is, and since when
 *   POST /api/attendance/clock   { restaurantSlug, pin, action }   IN or OUT
 *   GET  /api/attendance?from&to                                   the hours
 *   POST/PUT/DELETE /api/attendance/:id                            corrections
 */
export const attendanceRouter = Router();
const param = (req: Request, name: string) => String(req.params[name]);
const FORGOT_MS = FORGOT_CLOCK_OUT_HOURS * 3600_000;
const MINUTE_MS = 60_000;

// The same guard as PIN sign-in: a 4-digit PIN is quickly guessed otherwise.
const pinLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  skip: () => env.NODE_ENV === 'test',
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong PINs, wait 5 minutes' } },
});

async function whoIs(slug: string, pin: string) {
  const restaurant = await prisma.restaurant.findUnique({ where: { slug }, select: { id: true } });
  const user =
    restaurant &&
    (await prisma.user.findUnique({
      where: {
        restaurantId_pinHash: { restaurantId: restaurant.id, pinHash: hashPin(restaurant.id, pin) },
      },
    }));
  if (!user || user.status !== 'ACTIVE') throw unauthorized('Wrong PIN', 'BAD_PIN');
  return user;
}

/** Their open shift, unless it is so old that they must have forgotten to clock out. */
const atWork = (tx: Prisma.TransactionClient, userId: string) =>
  tx.attendance.findFirst({
    where: { userId, clockOut: null, clockIn: { gt: new Date(Date.now() - FORGOT_MS) } },
    orderBy: { clockIn: 'desc' },
  });

async function card(user: { id: string; name: string; role: string; restaurantId: string }) {
  const tz = await timezoneOf(user.restaurantId);
  const date = today(tz);
  const [open, plan] = await Promise.all([
    atWork(prisma, user.id),
    prisma.rosterShift.findMany({
      where: { userId: user.id, date: { gte: date, lte: addDays(date, 6) } },
      orderBy: [{ date: 'asc' }, { startMin: 'asc' }],
      select: { id: true, date: true, startMin: true, endMin: true, note: true },
    }),
  ]);
  return {
    name: user.name,
    role: user.role,
    clockedInAt: open?.clockIn ?? null,
    today: date,
    shifts: plan,
  };
}

attendanceRouter.post('/lookup', pinLimiter, async (req, res) => {
  const { restaurantSlug, pin } = clockLookupSchema.parse(req.body);
  res.json(await card(await whoIs(restaurantSlug, pin)));
});

attendanceRouter.post('/clock', pinLimiter, async (req, res) => {
  const { restaurantSlug, pin, action } = clockSchema.parse(req.body);
  const user = await whoIs(restaurantSlug, pin);
  const row = await prisma.$transaction(async (tx) => {
    // One at a time per person, so a double tap clocks in once.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;
    const open = await atWork(tx, user.id);
    if (action === 'IN') {
      if (open) throw conflict(`${user.name} is already clocked in`, 'ALREADY_IN');
      return tx.attendance.create({ data: { restaurantId: user.restaurantId, userId: user.id } });
    }
    if (!open) throw conflict(`${user.name} is not clocked in`, 'NOT_IN');
    return tx.attendance.update({ where: { id: open.id }, data: { clockOut: new Date() } });
  });
  await broadcast(user.restaurantId, 'staff:changed', {});
  res.json({ ...(await card(user)), clockIn: row.clockIn, clockOut: row.clockOut });
});

// ───────────────────────── For managers ─────────────────────────

attendanceRouter.use(requireAuth, requirePermission('staff.manage'));

attendanceRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const tz = await timezoneOf(restaurantId);
  const range = reportRangeSchema.parse({
    from: req.query.from ?? today(tz),
    to: req.query.to ?? today(tz),
  });
  const now = Date.now();
  const [rows, plans] = await Promise.all([
    prisma.attendance.findMany({
      where: {
        restaurantId,
        clockIn: { gte: dayRange(range.from, tz).from, lt: dayRange(range.to, tz).to },
      },
      orderBy: { clockIn: 'desc' },
      include: { user: { select: { name: true, role: true } } },
    }),
    prisma.rosterShift.findMany({
      where: { restaurantId, date: { gte: range.from, lte: range.to } },
      include: { user: { select: { name: true, role: true, status: true } } },
      orderBy: [{ date: 'asc' }, { startMin: 'asc' }],
    }),
  ]);
  const list = rows.map((r) => {
    const forgot = !r.clockOut && now - r.clockIn.getTime() > FORGOT_MS;
    const date = today(tz, r.clockIn);
    // Against the planned shift that starts nearest to when they came.
    const mine = plans
      .filter((p) => p.userId === r.userId && p.date === date)
      .map((p) => ({ p, off: r.clockIn.getTime() - atMinute(p.date, p.startMin, tz).getTime() }))
      .sort((a, b) => Math.abs(a.off) - Math.abs(b.off))[0];
    return {
      id: r.id,
      userId: r.userId,
      name: r.user.name,
      role: r.user.role,
      date,
      clockIn: r.clockIn,
      clockOut: r.clockOut,
      corrected: r.corrected,
      forgot,
      minutes: forgot ? 0 : minutesOf(r.clockIn, r.clockOut),
      planned: mine ? { startMin: mine.p.startMin, endMin: mine.p.endMin } : null,
      lateMin: mine ? Math.max(0, Math.floor(mine.off / MINUTE_MS)) : null,
      planId: mine?.p.id ?? null,
    };
  });
  const came = new Set(list.map((r) => r.planId));
  res.json({
    ...range,
    rows: list.map(({ planId: _p, ...r }) => r),
    /** Planned, the shift has started, and nobody clocked in for it. */
    missing: plans
      .filter((p) => !came.has(p.id) && atMinute(p.date, p.startMin, tz).getTime() < now)
      .map((p) => ({
        id: p.id,
        userId: p.userId,
        name: p.user.name,
        role: p.user.role,
        date: p.date,
        startMin: p.startMin,
        endMin: p.endMin,
      })),
  });
});

const minutesOf = (from: Date, to: Date | null) =>
  Math.max(0, Math.round(((to?.getTime() ?? Date.now()) - from.getTime()) / MINUTE_MS));

/** The typed times as moments, checked against their other shifts. */
async function correction(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  body: unknown,
  except?: string,
) {
  const input = attendanceSchema.parse(body);
  const tz = await timezoneOf(restaurantId);
  const start = timeToMin(input.in);
  const end = input.out === null ? null : timeToMin(input.out);
  const clockIn = atMinute(input.date, start, tz);
  const clockOut =
    end === null ? null : atMinute(input.date, end > start ? end : end + 24 * 60, tz);
  const rows = await tx.$queryRaw<{ name: string }[]>`
    SELECT name FROM users WHERE id = ${input.userId} AND restaurant_id = ${restaurantId} FOR UPDATE`;
  if (!rows[0]) throw notFound('That person does not work here');
  if (clockIn.getTime() > Date.now() || (clockOut && clockOut.getTime() > Date.now()))
    throw conflict('That time is still to come', 'IN_FUTURE');
  const clash = await tx.attendance.findFirst({
    where: {
      userId: input.userId,
      id: { not: except },
      clockIn: { lt: clockOut ?? new Date() },
      OR: [{ clockOut: { gt: clockIn } }, { clockOut: null, clockIn: { gte: clockIn } }],
    },
  });
  if (clash) throw conflict(`${rows[0].name} was already at work then`, 'OVERLAP');
  const text = `${rows[0].name}, ${input.date}: ${clockText(clockIn, tz)} to ${
    clockOut ? clockText(clockOut, tz) : 'still at work'
  }`;
  return { data: { userId: input.userId, clockIn, clockOut, corrected: true }, text };
}

attendanceRouter.post('/', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const row = await prisma.$transaction(async (tx) => {
    const { data, text } = await correction(tx, restaurantId, req.body);
    await audit(tx, restaurantId, { action: 'ATTENDANCE', byId: userId, summary: `Added ${text}` });
    return tx.attendance.create({ data: { ...data, restaurantId } });
  });
  res.status(201).json({ id: row.id });
});

attendanceRouter.put('/:id', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    const old = await tx.attendance.findFirst({ where: { id, restaurantId } });
    if (!old) throw notFound('That entry was removed');
    const { data, text } = await correction(
      tx,
      restaurantId,
      { ...req.body, userId: old.userId },
      id,
    );
    const tz = await timezoneOf(restaurantId);
    const was = `${clockText(old.clockIn, tz)} to ${old.clockOut ? clockText(old.clockOut, tz) : 'open'}`;
    await audit(tx, restaurantId, {
      action: 'ATTENDANCE',
      byId: userId,
      summary: `${text} (was ${was})`,
    });
    await tx.attendance.update({ where: { id }, data });
  });
  res.json({ id });
});

attendanceRouter.delete('/:id', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    const old = await tx.attendance.findFirst({
      where: { id, restaurantId },
      include: { user: { select: { name: true } } },
    });
    if (!old) return;
    const tz = await timezoneOf(restaurantId);
    await audit(tx, restaurantId, {
      action: 'ATTENDANCE',
      byId: userId,
      summary: `Removed ${old.user.name}, ${today(tz, old.clockIn)}: ${clockText(old.clockIn, tz)} to ${
        old.clockOut ? clockText(old.clockOut, tz) : 'open'
      }`,
    });
    await tx.attendance.delete({ where: { id } });
  });
  res.status(204).end();
});

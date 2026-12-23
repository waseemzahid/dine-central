import { cashMovementSchema, closeShiftSchema, openShiftSchema } from '@dine/shared';
import { Router, type Request } from 'express';
import { dayRange, today } from '../lib/dates.js';
import { conflict, notFound } from '../lib/errors.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { billSummary, salesByMode, shiftReport } from '../lib/shift-report.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * The cash drawer (Day 15): open a shift with a float, pay in / pay out during the day, then
 * count the cash and close. One drawer is open per restaurant at a time.
 */
export const shiftRouter = Router();
shiftRouter.use(requireAuth);
/** Whoever takes money sees whether the drawer is open; running it is a permission of its own. */
const seeDrawer = requirePermission('drawer.manage', 'payment.take');
const runDrawer = requirePermission('drawer.manage');
const param = (req: Request, name: string) => String(req.params[name]);

async function ownShift(restaurantId: string, id: string) {
  const shift = await prisma.shift.findFirst({ where: { id, restaurantId } });
  if (!shift) throw notFound('Shift not found');
  return shift;
}

/** The open drawer with its running totals, or null. */
shiftRouter.get('/current', seeDrawer, async (req, res) => {
  const { restaurantId } = tenant(req);
  const open = await prisma.shift.findFirst({
    where: { restaurantId, status: 'OPEN' },
    select: { id: true },
  });
  res.json(open ? await shiftReport(open.id) : null);
});

shiftRouter.post('/', runDrawer, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const { openingFloat } = openShiftSchema.parse(req.body);
  const id = await prisma.$transaction(async (tx) => {
    // Lock the restaurant row so two tills cannot both open a drawer at once.
    await tx.$queryRaw`SELECT id FROM restaurants WHERE id = ${restaurantId} FOR UPDATE`;
    const open = await tx.shift.findFirst({ where: { restaurantId, status: 'OPEN' } });
    if (open) throw conflict('The cash drawer is already open', 'SHIFT_OPEN');
    const shift = await tx.shift.create({
      data: { restaurantId, openingFloat, openedById: userId },
    });
    return shift.id;
  });
  await broadcast(restaurantId, 'shift:changed', {});
  res.status(201).json(await shiftReport(id));
});

/** Cash put in (change top-up) or taken out (paying a supplier) with a reason. */
shiftRouter.post('/:id/movements', runDrawer, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const shift = await ownShift(restaurantId, param(req, 'id'));
  if (shift.status !== 'OPEN') throw conflict('This shift is closed', 'SHIFT_CLOSED');
  const input = cashMovementSchema.parse(req.body);
  await prisma.cashMovement.create({
    data: { restaurantId, shiftId: shift.id, byId: userId, ...input },
  });
  await broadcast(restaurantId, 'shift:changed', {});
  res.status(201).json(await shiftReport(shift.id));
});

/** Day closing: the counted cash against what should be there. */
shiftRouter.post('/:id/close', runDrawer, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = closeShiftSchema.parse(req.body);
  await ownShift(restaurantId, id);

  await prisma.$transaction(async (tx) => {
    // Waits for payments still being taken on this drawer, then keeps new ones out.
    const rows = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM shifts WHERE id = ${id} FOR UPDATE`;
    if (rows[0]?.status !== 'OPEN') throw conflict('This shift is already closed', 'SHIFT_CLOSED');
    const report = await shiftReport(id);
    await tx.shift.update({
      where: { id },
      data: {
        status: 'CLOSED',
        closedAt: new Date(),
        closedById: userId,
        countedCash: input.countedCash,
        expectedCash: report.cash.expected,
        variance: input.countedCash - report.cash.expected,
        closeNote: input.note || null,
      },
    });
  });
  await broadcast(restaurantId, 'shift:changed', {});
  res.json(await shiftReport(id));
});

shiftRouter.get('/:id', runDrawer, async (req, res) => {
  const { restaurantId } = tenant(req);
  const shift = await ownShift(restaurantId, param(req, 'id'));
  res.json(await shiftReport(shift.id));
});

/**
 * Day closing report for the back office: every shift opened that day, money by mode, the
 * bills settled and their tax breakdown. ?date=2026-12-05 (restaurant time; default today)
 */
shiftRouter.get('/', requirePermission('reports.view'), async (req, res) => {
  const { restaurantId } = tenant(req);
  const settings = await prisma.restaurantSettings.findUnique({ where: { restaurantId } });
  const tz = settings?.timezone ?? 'Europe/London';
  const date = String(req.query.date ?? today(tz));
  const range = dayRange(date, tz);
  const shifts = await prisma.shift.findMany({
    where: { restaurantId, openedAt: { gte: range.from, lt: range.to } },
    orderBy: { openedAt: 'asc' },
    select: { id: true },
  });
  const reports = await Promise.all(shifts.map((s) => shiftReport(s.id)));
  res.json({
    date,
    modes: await salesByMode({ restaurantId, ...range }),
    bills: await billSummary(restaurantId, range),
    shifts: reports,
    variance: reports.reduce((a, r) => a + (r.cash.variance ?? 0), 0),
  });
});

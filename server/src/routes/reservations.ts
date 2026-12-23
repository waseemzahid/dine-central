import {
  MAX_DURATION_MIN,
  NEXT_STATUS,
  RESERVATION_ROLES,
  RESERVATION_STATUSES,
  createReservationSchema,
  depositRefundSchema,
  depositSchema,
  normalizePhone,
  reservationCode,
  reservationStatusSchema,
  seatSchema,
  updateReservationSchema,
  type ReservationStatus,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client.js';
import { approvedBy, limitApprovals } from '../lib/approval.js';
import { audit } from '../lib/audit.js';
import { assertTableFree, assertTableFits, bookingRules, tableHolds } from '../lib/availability.js';
import { nextNumber } from '../lib/counters.js';
import { dayRange, today } from '../lib/dates.js';
import { NO_SHIFT, openShift } from '../lib/drawer.js';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors.js';
import { linkGuest } from '../lib/guests.js';
import { queueReminders } from '../lib/message-jobs.js';
import { loadOrder } from '../lib/order-shape.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { ON_TABLE, lockTable } from '../lib/tables.js';
import { sendBookingConfirmation } from '../lib/whatsapp.js';
import { assertCanOrder } from '../lib/subscription.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Reservations (Day 17): bookings from the phone, walk-ins and online, from request to seated.
 *
 *   GET   /api/reservations?date=&status=&q=&partyMin=&partyMax=
 *   GET   /api/reservations/calendar?from=&to=     bookings between two instants (Day 18)
 *   GET   /api/reservations/availability?startsAt= which tables are free then (Day 19)
 *   POST  /api/reservations                 new booking
 *   PATCH /api/reservations/:id             change time, party, table, notes
 *   POST  /api/reservations/:id/status      confirm, cancel, no-show, complete
 *   POST  /api/reservations/:id/seat        seat the party: opens an order on the table
 *   POST  /api/reservations/:id/deposit     advance deposit, taken as a payment
 *   POST  /api/reservations/:id/deposit-refund
 *
 * A deposit is a real payment in the open cash drawer. When the seated party's bill is
 * printed, the deposit moves onto that bill and counts towards it.
 */
export const reservationRouter = Router();
reservationRouter.use(requireAuth, requireRole(...RESERVATION_ROLES));
const canPay = requirePermission('payment.take');
const param = (req: Request, name: string) => String(req.params[name]);
type Tx = Prisma.TransactionClient;
const MIN = 60_000;
const CLOSED: ReservationStatus[] = ['COMPLETED', 'NO_SHOW', 'CANCELLED'];

const include = {
  table: { select: { id: true, label: true, capacity: true } },
  order: { select: { id: true, orderNo: true, status: true } },
  guest: { select: { id: true, allergies: true, isVip: true } },
  createdBy: { select: { name: true } },
  payments: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      kind: true,
      method: true,
      amount: true,
      reference: true,
      reason: true,
      invoiceId: true,
      createdAt: true,
      takenBy: { select: { name: true } },
    },
  },
} satisfies Prisma.ReservationInclude;

type Row = Prisma.ReservationGetPayload<{ include: typeof include }>;

function serialize(r: Row) {
  const sum = (kind: 'PAYMENT' | 'REFUND') =>
    r.payments.filter((p) => p.kind === kind).reduce((a, p) => a + p.amount, 0);
  const paid = sum('PAYMENT');
  const refunded = sum('REFUND');
  return {
    id: r.id,
    code: r.code,
    ref: reservationCode(r.code),
    guestName: r.guestName,
    guestPhone: r.guestPhone,
    partySize: r.partySize,
    startsAt: r.startsAt,
    durationMin: r.durationMin,
    endsAt: new Date(r.startsAt.getTime() + r.durationMin * 60_000),
    table: r.table,
    status: r.status,
    source: r.source,
    notes: r.notes,
    guest: r.guest,
    order: r.order,
    deposit: {
      paid,
      refunded,
      held: paid - refunded,
      onBill: r.payments.some((p) => p.kind === 'PAYMENT' && p.invoiceId !== null),
      payments: r.payments.map((p) => ({
        id: p.id,
        kind: p.kind,
        method: p.method,
        amount: p.amount,
        reference: p.reference,
        reason: p.reason,
        takenBy: p.takenBy.name,
        createdAt: p.createdAt,
      })),
    },
    next: NEXT_STATUS[r.status],
    createdBy: r.createdBy.name,
    createdAt: r.createdAt,
    seatedAt: r.seatedAt,
    closedAt: r.closedAt,
    cancelReason: r.cancelReason,
  };
}
export type ReservationView = ReturnType<typeof serialize>;

async function load(restaurantId: string, id: string) {
  const r = await prisma.reservation.findFirst({ where: { id, restaurantId }, include });
  if (!r) throw notFound('Booking not found');
  return serialize(r);
}

/** Locks a booking row for a change. */
async function lock(tx: Tx, restaurantId: string, id: string) {
  const rows = await tx.$queryRaw<{ status: ReservationStatus }[]>`
    SELECT status FROM reservations WHERE id = ${id} AND restaurant_id = ${restaurantId} FOR UPDATE`;
  if (!rows[0]) throw notFound('Booking not found');
  return rows[0].status;
}

async function ownTable(restaurantId: string, tableId: string | null | undefined) {
  if (!tableId) return;
  const t = await prisma.diningTable.findFirst({
    where: { id: tableId, restaurantId, isActive: true },
    select: { id: true },
  });
  if (!t) throw notFound('That table does not exist', 'TABLE_NOT_FOUND');
}

const announce = async (restaurantId: string, id: string) => {
  await broadcast(restaurantId, 'reservation:changed', { id });
  return load(restaurantId, id);
};

// ───────────────────────── Read ─────────────────────────

reservationRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const settings = await prisma.restaurantSettings.findUnique({ where: { restaurantId } });
  const tz = settings?.timezone ?? 'Europe/London';
  const date = String(req.query.date ?? today(tz));
  const { from, to } = dayRange(date, tz);
  const statuses = req.query.status
    ? String(req.query.status)
        .split(',')
        .filter((s): s is ReservationStatus =>
          (RESERVATION_STATUSES as readonly string[]).includes(s),
        )
    : undefined;
  const q = String(req.query.q ?? '').trim();
  const partyMin = Number(req.query.partyMin) || undefined;
  const partyMax = Number(req.query.partyMax) || undefined;

  const rows = await prisma.reservation.findMany({
    where: {
      restaurantId,
      startsAt: { gte: from, lt: to },
      ...(statuses?.length && { status: { in: statuses } }),
      ...((partyMin || partyMax) && { partySize: { gte: partyMin, lte: partyMax } }),
      ...(q && {
        OR: [
          { guestName: { contains: q, mode: 'insensitive' as const } },
          ...(normalizePhone(q) ? [{ guestPhone: { contains: normalizePhone(q)! } }] : []),
          { notes: { contains: q, mode: 'insensitive' as const } },
          // Booking numbers are short (R-0042); longer digit strings are phone numbers.
          ...(/^(r-?)?\d{1,6}$/i.test(q) ? [{ code: Number(q.replace(/\D/g, '')) }] : []),
        ],
      }),
    },
    orderBy: [{ startsAt: 'asc' }, { code: 'asc' }],
    take: 500,
    include,
  });
  res.json({ date, reservations: rows.map(serialize) });
});

const instant = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const DAY_MS = 24 * 60 * MIN;

/**
 * Bookings for the calendar (Day 18), kept light so a busy month loads quickly. Includes one
 * that started before `from` but is still running then.
 */
reservationRouter.get('/calendar', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { from, to } = z.object({ from: instant, to: instant }).parse(req.query);
  if (to <= from || to.getTime() - from.getTime() > 45 * DAY_MS)
    throw badRequest('Ask for at most 45 days at a time');
  const rows = await prisma.reservation.findMany({
    where: {
      restaurantId,
      startsAt: { gt: new Date(from.getTime() - MAX_DURATION_MIN * MIN), lt: to },
    },
    orderBy: [{ startsAt: 'asc' }, { code: 'asc' }],
    include: {
      table: { select: { id: true, label: true, capacity: true } },
      order: { select: { orderNo: true } },
      guest: { select: { id: true, allergies: true, isVip: true } },
    },
  });
  res.json({
    reservations: rows
      .filter((r) => r.startsAt.getTime() + r.durationMin * MIN > from.getTime())
      .map((r) => ({
        id: r.id,
        ref: reservationCode(r.code),
        guestName: r.guestName,
        guestPhone: r.guestPhone,
        partySize: r.partySize,
        startsAt: r.startsAt,
        durationMin: r.durationMin,
        table: r.table,
        status: r.status,
        source: r.source,
        notes: r.notes,
        guest: r.guest,
        order: r.order,
        next: NEXT_STATUS[r.status],
        cancelReason: r.cancelReason,
      })),
  });
});

/**
 * Every table and whether it is free for a stay, so the booking form can warn before saving
 * (Day 19). `except` leaves out the booking being edited.
 */
reservationRouter.get('/availability', async (req, res) => {
  const { restaurantId } = tenant(req);
  const q = z
    .object({
      startsAt: instant,
      durationMin: z.coerce.number().int().min(15).max(MAX_DURATION_MIN).optional(),
      except: z.uuid().optional(),
    })
    .parse(req.query);
  const rules = await bookingRules(prisma, restaurantId);
  const durationMin = q.durationMin ?? rules.turnTimeMin;
  const start = q.startsAt.getTime();
  const holds = await tableHolds(prisma, restaurantId, rules, {
    start,
    end: start + durationMin * MIN,
    except: q.except,
  });
  const tables = await prisma.diningTable.findMany({
    where: { restaurantId, isActive: true },
    orderBy: [{ area: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { label: 'asc' }],
    select: { id: true, label: true, capacity: true, area: { select: { name: true } } },
  });
  res.json({
    turnTimeMin: rules.turnTimeMin,
    durationMin,
    tables: tables.map((t) => {
      const hold = holds.find((h) => h.tableId === t.id);
      return {
        id: t.id,
        label: t.label,
        capacity: t.capacity,
        area: t.area.name,
        taken: hold ? `Table ${t.label} ${hold.why}` : null,
      };
    }),
  });
});

reservationRouter.get('/:id', async (req, res) => {
  res.json(await load(tenant(req).restaurantId, param(req, 'id')));
});

// ───────────────────────── Create & edit ─────────────────────────

reservationRouter.post('/', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = createReservationSchema.parse(req.body);
  await ownTable(restaurantId, input.tableId);
  const id = await prisma.$transaction(async (tx) => {
    const rules = await bookingRules(tx, restaurantId);
    const durationMin = input.durationMin ?? rules.turnTimeMin;
    if (input.tableId) {
      const start = new Date(input.startsAt).getTime();
      await assertTableFree(tx, restaurantId, rules, input.tableId, {
        start,
        end: start + durationMin * MIN,
      });
      if (!input.allowSmallTable) await assertTableFits(tx, input.tableId, input.partySize);
    }
    const guestId = await linkGuest(tx, restaurantId, {
      phone: input.guestPhone,
      name: input.guestName,
      source: input.source,
    });
    const code = await nextNumber(tx, restaurantId, 'reservation');
    const r = await tx.reservation.create({
      data: {
        restaurantId,
        code,
        guestName: input.guestName,
        guestPhone: normalizePhone(input.guestPhone),
        guestId,
        partySize: input.partySize,
        startsAt: new Date(input.startsAt),
        durationMin,
        tableId: input.tableId ?? null,
        source: input.source,
        notes: input.notes || null,
        // A walk-in is standing at the door: nothing left to confirm.
        status: input.confirmed || input.source === 'WALK_IN' ? 'CONFIRMED' : 'PENDING',
        createdById: userId,
      },
    });
    await queueReminders(tx, restaurantId, r);
    return r.id;
  });
  // Day 33: the guest's WhatsApp confirmation goes out before the till hears back, so it lands
  // within seconds. It never undoes the booking: a message that fails is in the message log.
  const message = await sendBookingConfirmation(restaurantId, id).catch((e: unknown) => {
    console.error('Booking confirmation failed', e);
    return null;
  });
  res.status(201).json({
    ...(await announce(restaurantId, id)),
    confirmation: message && { status: message.status, error: message.error },
  });
});

/** New reminders when a booking's time changes or it comes back (the old ones stand down). */
async function remindAgain(restaurantId: string, id: string) {
  const r = await prisma.reservation.findFirst({ where: { id, restaurantId } });
  if (r) await queueReminders(prisma, restaurantId, r);
}

reservationRouter.patch('/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = updateReservationSchema.parse(req.body);
  await ownTable(restaurantId, input.tableId);
  await prisma.$transaction(async (tx) => {
    const status = await lock(tx, restaurantId, id);
    if (CLOSED.includes(status)) throw conflict('This booking is closed', 'BOOKING_CLOSED');
    if (status === 'SEATED' && (input.tableId !== undefined || input.startsAt !== undefined))
      throw conflict(
        'The party is already seated: move their order to change the table',
        'ALREADY_SEATED',
      );
    if (status !== 'SEATED') {
      // Only what actually changes is checked again, so fixing a name or a note on a booking
      // never trips over a table that was accepted earlier.
      const now = await tx.reservation.findUniqueOrThrow({ where: { id } });
      const tableId = input.tableId === undefined ? now.tableId : input.tableId;
      const start = input.startsAt ? new Date(input.startsAt).getTime() : now.startsAt.getTime();
      const durationMin = input.durationMin ?? now.durationMin;
      const partySize = input.partySize ?? now.partySize;
      const newTable = tableId !== now.tableId;
      if (
        tableId &&
        (newTable || start !== now.startsAt.getTime() || durationMin !== now.durationMin)
      )
        await assertTableFree(tx, restaurantId, await bookingRules(tx, restaurantId), tableId, {
          start,
          end: start + durationMin * MIN,
          except: id,
        });
      if (tableId && (newTable || partySize > now.partySize) && !input.allowSmallTable)
        await assertTableFits(tx, tableId, partySize);
    }
    const guestId =
      input.guestPhone === undefined
        ? undefined
        : await linkGuest(tx, restaurantId, {
            phone: input.guestPhone,
            name: input.guestName,
            source: input.source ?? 'PHONE',
          });
    await tx.reservation.update({
      where: { id },
      data: {
        guestId,
        ...(input.guestName !== undefined && { guestName: input.guestName }),
        ...(input.guestPhone !== undefined && { guestPhone: normalizePhone(input.guestPhone) }),
        ...(input.partySize !== undefined && { partySize: input.partySize }),
        ...(input.startsAt !== undefined && { startsAt: new Date(input.startsAt) }),
        ...(input.durationMin !== undefined && { durationMin: input.durationMin }),
        ...(input.tableId !== undefined && { tableId: input.tableId }),
        ...(input.source !== undefined && { source: input.source }),
        ...(input.notes !== undefined && { notes: input.notes || null }),
      },
    });
  });
  await remindAgain(restaurantId, id);
  res.json(await announce(restaurantId, id));
});

/**
 * Confirm, cancel, no-show, complete, or bring a cancelled booking back. If its table went to
 * someone else meanwhile, it comes back without a table and `tableLost` says why.
 */
reservationRouter.post('/:id/status', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const { status, reason } = reservationStatusSchema.parse(req.body);
  const tableLost = await prisma.$transaction(async (tx) => {
    const current = await lock(tx, restaurantId, id);
    if (status === 'SEATED')
      throw badRequest('Use Seat to seat a party: it opens their order', 'USE_SEAT');
    if (!NEXT_STATUS[current].includes(status))
      throw conflict(
        `A ${current.toLowerCase().replace('_', '-')} booking cannot become ${status.toLowerCase().replace('_', '-')}`,
        'BAD_STATUS',
      );
    const closing = CLOSED.includes(status);
    let lost = null as string | null;
    if (CLOSED.includes(current)) {
      const r = await tx.reservation.findUniqueOrThrow({ where: { id } });
      if (r.tableId) {
        const start = r.startsAt.getTime();
        await assertTableFree(tx, restaurantId, await bookingRules(tx, restaurantId), r.tableId, {
          start,
          end: start + r.durationMin * MIN,
          except: id,
        }).catch((e: unknown) => {
          if (!(e instanceof HttpError)) throw e;
          lost = e.message;
        });
      }
    }
    await tx.reservation.update({
      where: { id },
      data: {
        status,
        ...(lost && { tableId: null }),
        closedAt: closing ? new Date() : null,
        cancelReason: status === 'CANCELLED' ? reason || null : null,
      },
    });
    return lost;
  });
  await remindAgain(restaurantId, id);
  res.json({ ...(await announce(restaurantId, id)), tableLost });
});

// ───────────────────────── Seat (Day 17 done-when) ─────────────────────────

/**
 * Seats the party in one tap: opens an order on the booking's table (or the one given) with
 * the party size and the guest's name, marks the table occupied and the booking seated.
 * The till then adds dishes to that order.
 */
reservationRouter.post('/:id/seat', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = seatSchema.parse(req.body);
  await ownTable(restaurantId, input.tableId);

  const orderId = await prisma.$transaction(async (tx) => {
    const status = await lock(tx, restaurantId, id);
    if (status !== 'PENDING' && status !== 'CONFIRMED')
      throw conflict(
        status === 'SEATED' ? 'This party is already seated' : 'This booking is closed',
        status === 'SEATED' ? 'ALREADY_SEATED' : 'BOOKING_CLOSED',
      );
    const r = await tx.reservation.findUniqueOrThrow({ where: { id } });
    const tableId = input.tableId ?? r.tableId;
    if (!tableId) throw badRequest('Pick a table to seat them at', 'PICK_TABLE');
    if (!(await lockTable(tx, restaurantId, tableId)))
      throw notFound('That table does not exist', 'TABLE_NOT_FOUND');
    const busy = await tx.order.findFirst({
      where: { restaurantId, tableId, status: { in: ON_TABLE } },
      select: { orderNo: true },
    });
    if (busy)
      throw conflict(
        `That table still has order #${busy.orderNo}. Pick another table or settle it first.`,
        'TABLE_BUSY',
      );

    // Another table than the one booked: it must not be promised to someone else meanwhile.
    if (tableId !== r.tableId) {
      const start = Date.now();
      await assertTableFree(tx, restaurantId, await bookingRules(tx, restaurantId), tableId, {
        start,
        end: start + r.durationMin * MIN,
        except: id,
      });
    }

    await assertCanOrder(tx, restaurantId);
    const orderNo = await nextNumber(tx, restaurantId, 'order');
    const order = await tx.order.create({
      data: {
        restaurantId,
        orderNo,
        type: 'DINE_IN',
        tableId,
        guests: r.partySize,
        customerName: r.guestName,
        customerPhone: r.guestPhone,
        guestId: r.guestId,
        createdById: userId,
      },
    });
    await tx.diningTable.update({ where: { id: tableId }, data: { status: 'OCCUPIED' } });
    await tx.reservation.update({
      where: { id },
      data: { status: 'SEATED', seatedAt: new Date(), tableId, orderId: order.id },
    });
    return order.id;
  });

  const order = await loadOrder(restaurantId, orderId);
  await broadcast(restaurantId, 'order:changed', {
    orderId,
    orderNo: order?.orderNo,
    tableId: order?.table?.id ?? null,
    status: 'OPEN',
  });
  res.status(201).json({ reservation: await announce(restaurantId, id), order });
});

// ───────────────────────── Deposit ─────────────────────────

/** An advance deposit, taken into the open cash drawer like any payment. */
reservationRouter.post('/:id/deposit', canPay, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = depositSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    const status = await lock(tx, restaurantId, id);
    if (status !== 'PENDING' && status !== 'CONFIRMED')
      throw conflict('Deposits are taken before the party is seated', 'BOOKING_NOT_OPEN');
    const shiftId = await openShift(tx, restaurantId);
    if (!shiftId) throw NO_SHIFT();
    await tx.payment.create({
      data: {
        restaurantId,
        reservationId: id,
        shiftId,
        method: input.method,
        amount: input.amount,
        reference: input.reference || null,
        takenById: userId,
      },
    });
  });
  await broadcast(restaurantId, 'shift:changed', {});
  res.status(201).json(await announce(restaurantId, id));
});

/** Gives the whole deposit back on a cancelled or no-show booking (manager approval). */
reservationRouter.post('/:id/deposit-refund', canPay, limitApprovals, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = depositRefundSchema.parse(req.body);
  const approver = await approvedBy(
    tenant(req),
    input.approvalPin,
    'bill.refund',
    'Refunding a deposit',
  );
  await prisma.$transaction(async (tx) => {
    const status = await lock(tx, restaurantId, id);
    if (status !== 'CANCELLED' && status !== 'NO_SHOW')
      throw conflict(
        'Deposits are refunded on cancelled or no-show bookings',
        'BOOKING_NOT_CANCELLED',
      );
    const payments = await tx.payment.findMany({ where: { reservationId: id } });
    const held = payments.reduce((a, p) => a + (p.kind === 'PAYMENT' ? p.amount : -p.amount), 0);
    if (held <= 0) throw conflict('There is no deposit to refund', 'NO_DEPOSIT');
    const shiftId = await openShift(tx, restaurantId);
    if (input.method === 'CASH' && !shiftId) throw NO_SHIFT();
    await tx.payment.create({
      data: {
        restaurantId,
        reservationId: id,
        shiftId,
        kind: 'REFUND',
        method: input.method,
        amount: held,
        reason: input.reason,
        takenById: userId,
        approvedById: approver,
      },
    });
    const booking = await tx.reservation.findUniqueOrThrow({ where: { id } });
    await audit(tx, restaurantId, {
      action: 'DEPOSIT_REFUND',
      byId: userId,
      approvedById: approver,
      summary: `Deposit of booking ${booking.code}, ${booking.guestName}`,
      amountPaisa: held,
      reason: input.reason,
    });
  });
  await broadcast(restaurantId, 'shift:changed', {});
  res.status(201).json(await announce(restaurantId, id));
});

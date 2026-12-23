import {
  ORDER_ROLES,
  assignRiderSchema,
  boardStage,
  deliverSchema,
  dispatchSchema,
  settleRiderSchema,
} from '@dine/shared';
import { Router, type Request } from 'express';
import type { Prisma } from '../generated/prisma/client.js';
import { approvedBy, limitApprovals } from '../lib/approval.js';
import { audit } from '../lib/audit.js';
import { billOrder } from '../lib/bill.js';
import { dayRange, today } from '../lib/dates.js';
import { NO_SHIFT, openShift } from '../lib/drawer.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { lockInvoice, settle } from '../lib/invoice.js';
import { foodLeft, lockOrder } from '../lib/kitchen.js';
import { loadKot, loadSettings, orderInclude, serializeOrder } from '../lib/order-shape.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { riderCash } from '../lib/riders.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Takeaway and delivery (Days 21–22).
 *
 *   GET  /api/delivery/board                 the live board, and the riders with their cash
 *   POST /api/delivery/orders/:id/rider      assign a rider (or none)
 *   POST /api/delivery/orders/:id/dispatch   out for delivery: bills the order, notes the time
 *   POST /api/delivery/orders/:id/deliver    delivered or handed over; the rider's cash is noted
 *   POST /api/delivery/orders/:id/back       undo the last of those two
 *   POST /api/delivery/riders/:id/settle     a rider hands in their cash, into the open drawer
 *   GET  /api/delivery/mine                  a rider's own deliveries, for their phone
 *
 * New, Preparing and Ready are never set here: they follow the kitchen's ticket.
 */
export const deliveryRouter = Router();
deliveryRouter.use(requireAuth);
const staff = requireRole(...ORDER_ROLES);
const param = (req: Request, name: string) => String(req.params[name]);
type Tx = Prisma.TransactionClient;
const DAY_MS = 24 * 60 * 60_000;

async function startOfToday(restaurantId: string) {
  const s = await prisma.restaurantSettings.findUnique({
    where: { restaurantId },
    select: { timezone: true },
  });
  const tz = s?.timezone ?? 'Europe/London';
  return dayRange(today(tz), tz).from;
}

/** Orders as cards: what it is, where it goes, and what is still to be paid. */
async function cards(restaurantId: string, where: Prisma.OrderWhereInput) {
  const [orders, settings] = await Promise.all([
    prisma.order.findMany({
      where: { restaurantId, type: { not: 'DINE_IN' }, ...where },
      orderBy: { createdAt: 'asc' },
      take: 300,
      include: orderInclude,
    }),
    loadSettings(restaurantId),
  ]);
  const paid = await prisma.payment.groupBy({
    by: ['invoiceId'],
    where: {
      invoiceId: { in: orders.flatMap((o) => o.invoices.map((i) => i.id)) },
      kind: 'PAYMENT',
    },
    _sum: { amount: true },
  });
  const paidOn = new Map(paid.map((p) => [p.invoiceId, p._sum.amount ?? 0]));
  return orders.map((row) => {
    const o = serializeOrder(row, settings);
    const total = o.bill?.total ?? o.totals.total;
    return {
      id: o.id,
      orderNo: o.orderNo,
      type: o.type,
      stage: boardStage(o),
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      customerAddress: o.customerAddress,
      allergies: o.guest?.allergies ?? null,
      dueAt: o.dueAt,
      createdAt: o.createdAt,
      dispatchedAt: o.dispatchedAt,
      deliveredAt: o.deliveredAt,
      rider: o.rider,
      items: o.items
        .filter((i) => i.status !== 'VOIDED')
        .map((i) => `${i.quantity}× ${i.name}${i.variantName ? ` (${i.variantName})` : ''}`),
      total,
      /** Still to be paid: what a rider collects at the door. */
      balance: o.status === 'PAID' ? 0 : total - (o.bill ? (paidOn.get(o.bill.id) ?? 0) : 0),
      bill: o.bill,
    };
  });
}

deliveryRouter.get('/board', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const since = await startOfToday(restaurantId);
  const orders = await cards(restaurantId, {
    OR: [
      { deliveredAt: { gte: since }, status: { in: ['OPEN', 'BILLED', 'PAID'] } },
      { deliveredAt: null, status: { in: ['OPEN', 'BILLED'] } },
      // Paid but never marked as picked up: gone by the next day.
      { deliveredAt: null, status: 'PAID', createdAt: { gte: new Date(Date.now() - DAY_MS) } },
    ],
  });
  const [riders, cash] = await Promise.all([
    prisma.user.findMany({
      where: { restaurantId, role: 'RIDER', status: 'ACTIVE' },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, phone: true },
    }),
    riderCash(restaurantId),
  ]);
  res.json({
    orders,
    riders: riders.map((r) => {
      const c = cash.find((x) => x.riderId === r.id);
      return {
        ...r,
        out: orders.filter((o) => o.stage === 'ON_THE_WAY' && o.rider?.id === r.id).length,
        held: c?.held ?? 0,
        heldOrders: c?.orders ?? 0,
      };
    }),
  });
});

/** What a rider sees on their own phone: their deliveries and the cash they carry. */
deliveryRouter.get('/mine', requireRole('RIDER'), async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const since = await startOfToday(restaurantId);
  const [orders, delivered, cash] = await Promise.all([
    cards(restaurantId, {
      riderId: userId,
      deliveredAt: null,
      status: { in: ['OPEN', 'BILLED', 'PAID'] },
    }),
    prisma.order.count({ where: { restaurantId, riderId: userId, deliveredAt: { gte: since } } }),
    riderCash(restaurantId),
  ]);
  res.json({
    orders,
    deliveredToday: delivered,
    held: cash.find((c) => c.riderId === userId)?.held ?? 0,
  });
});

/** Tells every screen, then answers with the order's card. */
async function announce(restaurantId: string, id: string, kotIds: string[] = [], money = false) {
  const [card] = await cards(restaurantId, { id });
  const order = await prisma.order.findUniqueOrThrow({ where: { id } });
  await broadcast(restaurantId, 'order:changed', {
    orderId: id,
    orderNo: order.orderNo,
    tableId: null,
    status: order.status,
  });
  for (const k of kotIds) {
    const kot = await loadKot(restaurantId, k);
    if (kot) await broadcast(restaurantId, 'kot:changed', kot);
  }
  if (money) await broadcast(restaurantId, 'shift:changed', {});
  return card;
}

/** Locks a takeaway or delivery that is still going on. */
async function lockOut(tx: Tx, restaurantId: string, id: string) {
  const row = await lockOrder(tx, restaurantId, id);
  if (!row) throw notFound('Order not found');
  const order = await tx.order.findUniqueOrThrow({ where: { id } });
  if (order.type === 'DINE_IN') throw badRequest('This order is eaten here', 'NOT_DELIVERY');
  if (order.status === 'VOIDED') throw conflict('This order was voided', 'ORDER_CLOSED');
  return order;
}

async function activeRider(tx: Tx, restaurantId: string, riderId: string) {
  const rider = await tx.user.findFirst({
    where: { id: riderId, restaurantId, role: 'RIDER', status: 'ACTIVE' },
  });
  if (!rider) throw notFound('That rider does not work here', 'RIDER_NOT_FOUND');
}

deliveryRouter.post('/orders/:id/rider', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const { riderId } = assignRiderSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    const order = await lockOut(tx, restaurantId, id);
    if (order.type !== 'DELIVERY') throw badRequest('Only deliveries have a rider', 'NOT_DELIVERY');
    if (order.deliveredAt) throw conflict('This order is already delivered', 'DELIVERED');
    if (riderId) await activeRider(tx, restaurantId, riderId);
    else if (order.dispatchedAt)
      throw conflict('It is on the way: pick another rider instead', 'ON_THE_WAY');
    await tx.order.update({ where: { id }, data: { riderId } });
  });
  res.json(await announce(restaurantId, id));
});

/**
 * The food leaves. The bill is issued now if it was not yet, so the rider knows what to
 * collect; the kitchen's ticket is cleared.
 */
deliveryRouter.post('/orders/:id/dispatch', staff, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = dispatchSchema.parse(req.body);
  const { invoiceId, kots } = await prisma.$transaction(async (tx) => {
    const order = await lockOut(tx, restaurantId, id);
    if (order.type !== 'DELIVERY') throw badRequest('A takeaway is picked up', 'NOT_DELIVERY');
    if (order.dispatchedAt) throw conflict('This order has already left', 'ON_THE_WAY');
    const riderId = input.riderId ?? order.riderId;
    if (!riderId) throw badRequest('Choose a rider first', 'PICK_RIDER');
    await activeRider(tx, restaurantId, riderId);
    const { invoiceId } = await billOrder(tx, restaurantId, order, userId);
    const kots = await foodLeft(tx, id);
    await tx.order.update({ where: { id }, data: { riderId, dispatchedAt: new Date() } });
    return { invoiceId, kots };
  });
  res.json({ ...(await announce(restaurantId, id, kots)), invoiceId });
});

/**
 * Delivered, or a takeaway handed over. It must be paid: earlier on the till, or now in cash
 * to the rider. That cash settles the guest's bill but stays with the rider until they hand
 * it in, so the drawer is never expected to hold money that is still on a motorbike.
 */
deliveryRouter.post(
  '/orders/:id/deliver',
  requireRole(...ORDER_ROLES, 'RIDER'),
  async (req, res) => {
    const { restaurantId, userId, role } = tenant(req);
    const id = param(req, 'id');
    const { collectedCash } = deliverSchema.parse(req.body);
    const kots = await prisma.$transaction(async (tx) => {
      // The bill is locked before the order, as a payment on the till does: no deadlock.
      const bill = await tx.invoice.findFirst({
        where: { orderId: id, restaurantId, status: 'ISSUED' },
        select: { id: true },
      });
      if (bill) await lockInvoice(tx, restaurantId, bill.id);
      const order = await lockOut(tx, restaurantId, id);
      if (role === 'RIDER' && order.riderId !== userId) throw notFound('Order not found');
      if (order.deliveredAt) throw conflict('This order is already delivered', 'DELIVERED');
      if (order.type === 'DELIVERY' && !order.dispatchedAt)
        throw conflict('Send it out with a rider first', 'NOT_SENT');

      if (order.status !== 'PAID') {
        if (!collectedCash || order.type !== 'DELIVERY' || !bill)
          throw conflict('Take the payment first', 'NOT_PAID');
        const inv = await tx.invoice.findUniqueOrThrow({
          where: { id: bill.id },
          include: { payments: { where: { kind: 'PAYMENT' } }, splits: { select: { id: true } } },
        });
        if (inv.splits.length)
          throw conflict('This bill is split: take the payment on the till', 'SPLIT_BILL');
        const owed = inv.total - inv.payments.reduce((a, p) => a + p.amount, 0);
        await tx.payment.create({
          data: {
            restaurantId,
            invoiceId: inv.id,
            riderId: order.riderId,
            method: 'CASH',
            amount: owed,
            tendered: owed,
            change: 0,
            takenById: userId,
          },
        });
        await settle(tx, restaurantId, inv.id);
      }
      const kots = await foodLeft(tx, id);
      await tx.order.update({ where: { id }, data: { deliveredAt: new Date() } });
      return kots;
    });
    res.json(await announce(restaurantId, id, kots, true));
  },
);

/** A wrong tap: not delivered after all, or it never left. */
deliveryRouter.post('/orders/:id/back', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    const order = await lockOut(tx, restaurantId, id);
    if (order.deliveredAt) {
      const cash = await tx.payment.count({
        where: { riderId: { not: null }, invoice: { orderId: id } },
      });
      if (cash)
        throw conflict(
          'The rider already collected the cash for it. Refund the bill instead.',
          'CASH_COLLECTED',
        );
      await tx.order.update({ where: { id }, data: { deliveredAt: null } });
    } else if (order.dispatchedAt)
      await tx.order.update({ where: { id }, data: { dispatchedAt: null } });
    else throw conflict('Nothing to undo', 'NOTHING_TO_UNDO');
  });
  res.json(await announce(restaurantId, id));
});

// ───────────────────────── Rider cash (Day 22) ─────────────────────────

/**
 * A rider hands in what they carry. Their payments join the open shift, so the drawer now
 * expects them. If the count is short (a manager approves) or over, the difference is written
 * down as a pay-out or pay-in with the rider's name, and the drawer still matches.
 */
deliveryRouter.post(
  '/riders/:id/settle',
  requirePermission('payment.take'),
  limitApprovals,
  async (req, res) => {
    const { restaurantId, userId } = tenant(req);
    const riderId = param(req, 'id');
    const input = settleRiderSchema.parse(req.body);
    const rider = await prisma.user.findFirst({ where: { id: riderId, restaurantId } });
    if (!rider) throw notFound('Rider not found');
    const approver =
      input.counted < input.expected
        ? await approvedBy(tenant(req), input.approvalPin, 'rider.short', 'Accepting less cash')
        : null;

    await prisma.$transaction(async (tx) => {
      const held = await tx.$queryRaw<{ id: string; amount: number }[]>`
        SELECT id, amount FROM payments
        WHERE restaurant_id = ${restaurantId} AND rider_id = ${riderId} AND settled_at IS NULL
        FOR UPDATE`;
      const total = held.reduce((a, p) => a + p.amount, 0);
      if (!held.length) throw conflict(`${rider.name} has no cash to hand in`, 'NOTHING_HELD');
      if (total !== input.expected)
        throw conflict(
          `${rider.name} finished another delivery meanwhile. Check the new amount.`,
          'HELD_CHANGED',
        );
      const shiftId = await openShift(tx, restaurantId);
      if (!shiftId) throw NO_SHIFT();
      await tx.payment.updateMany({
        where: { id: { in: held.map((p) => p.id) } },
        data: { shiftId, settledAt: new Date(), settledById: userId },
      });
      const diff = input.counted - total;
      if (diff)
        await tx.cashMovement.create({
          data: {
            restaurantId,
            shiftId,
            byId: userId,
            kind: diff < 0 ? 'PAY_OUT' : 'PAY_IN',
            amount: Math.abs(diff),
            reason: `Rider ${rider.name}: cash ${diff < 0 ? 'short' : 'over'}`,
          },
        });
      if (diff < 0)
        await audit(tx, restaurantId, {
          action: 'RIDER_SHORT',
          byId: userId,
          approvedById: approver,
          summary: `${rider.name} handed in less than they collected`,
          amountPaisa: -diff,
        });
    });
    await broadcast(restaurantId, 'shift:changed', {});
    res.json({ riders: await riderCash(restaurantId) });
  },
);

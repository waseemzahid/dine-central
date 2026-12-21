import {
  ORDER_ROLES,
  ORDER_STATUSES,
  addItemsSchema,
  createOrderSchema,
  guestPhone,
  normalizePhone,
  percentOf,
  redeemPointsSchema,
  reopenBillSchema,
  updateOrderSchema,
  voidOrderSchema,
  voidSchema,
  type OrderStatus,
  type OrderType,
} from '@dine/shared';
import { Router, type Request } from 'express';
import type { Prisma } from '../generated/prisma/client.js';
import { approvedBy, limitApprovals } from '../lib/approval.js';
import { audit } from '../lib/audit.js';
import { billOrder } from '../lib/bill.js';
import { nextNumber } from '../lib/counters.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { activeKots, linkGuest } from '../lib/guests.js';
import { loadInvoice } from '../lib/invoice.js';
import { loyaltySettings, restoreRedeemed } from '../lib/loyalty.js';
import { lockOrder, refreshKotStatus, sendPendingToKitchen } from '../lib/kitchen.js';
import { loadKot, loadOrder, type OrderView } from '../lib/order-shape.js';
import { insertLines, priceLines } from '../lib/pricing.js';
import { prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { returnStock } from '../lib/stock.js';
import { ACTIVE, ON_TABLE, lockTable, releaseTable } from '../lib/tables.js';
import { assertCanOrder } from '../lib/subscription.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Orders (Day 8). Lines are only ever appended, and every change to one order runs with that
 * order's row locked, so two waiters adding to the same table both land on the order.
 * Day 11: printing the bill locks the order; reopening the bill (with approval) unlocks it.
 */
export const orderRouter = Router();
orderRouter.use(requireAuth);
const takeOrders = requireRole(...ORDER_ROLES);

type Tx = Prisma.TransactionClient;

function customerData(input: {
  customerName?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
}) {
  const clean = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null);
  return {
    customerName: clean(input.customerName),
    customerPhone:
      input.customerPhone === undefined ? undefined : normalizePhone(input.customerPhone),
    customerAddress: clean(input.customerAddress),
  };
}

/** Pickup or promised time, and the delivery charge (deliveries only). */
function deliveryData(
  type: OrderType,
  input: { dueAt?: string | null; deliveryChargePaisa?: number },
) {
  return {
    ...(input.dueAt !== undefined && {
      dueAt: input.dueAt && type !== 'DINE_IN' ? new Date(input.dueAt) : null,
    }),
    ...(input.deliveryChargePaisa !== undefined &&
      type === 'DELIVERY' && { deliveryChargePaisa: input.deliveryChargePaisa }),
  };
}

/** A delivery only goes to the kitchen when a rider could find the guest afterwards. */
async function canDeliver(tx: Tx, orderId: string) {
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
  if (o.type === 'DELIVERY' && !(guestPhone(o.customerPhone) && o.customerAddress))
    throw badRequest('A delivery needs a phone number and an address', 'DELIVERY_DETAILS');
}

type DiscountInput = { kind: 'flat'; paisa: number } | { kind: 'percent'; bp: number };

/**
 * The discount columns to save. Setting or changing a discount needs a manager: their own
 * session, or their PIN sent by whoever is on the till. Removing one never does.
 */
async function discountData(
  req: Request,
  d: DiscountInput | null | undefined,
  pin: string | undefined,
  current?: { discountKind: string | null; discountValue: number | null },
) {
  if (d === undefined) return {};
  if (d === null) return { discountKind: null, discountValue: null, discountApprovedById: null };
  const kind = d.kind === 'flat' ? ('FLAT' as const) : ('PERCENT' as const);
  const value = d.kind === 'flat' ? d.paisa : d.bp;
  if (current?.discountKind === kind && current.discountValue === value) return {};
  const approver = await approvedBy(tenant(req), pin, 'discount.apply', 'A discount');
  return { discountKind: kind, discountValue: value, discountApprovedById: approver };
}

/** Notes a discount given, changed or taken off, with what it is worth right now. */
async function auditDiscount(
  tx: Tx,
  restaurantId: string,
  userId: string,
  orderId: string,
  d: Awaited<ReturnType<typeof discountData>>,
) {
  if (d.discountKind === undefined) return; // not touched
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      id: true,
      orderNo: true,
      items: {
        where: { status: { not: 'VOIDED' } },
        select: { unitPaisa: true, quantity: true },
      },
    },
  });
  const subtotal = order.items.reduce((a, i) => a + i.unitPaisa * i.quantity, 0);
  const off = d.discountKind === null;
  const value = d.discountValue ?? 0;
  await audit(tx, restaurantId, {
    action: off ? 'DISCOUNT_OFF' : 'DISCOUNT',
    byId: userId,
    approvedById: d.discountApprovedById,
    order,
    summary: off
      ? 'No discount'
      : d.discountKind === 'PERCENT'
        ? `${value / 100}% off`
        : 'Amount off',
    amountPaisa: off
      ? null
      : d.discountKind === 'PERCENT'
        ? percentOf(subtotal, value)
        : Math.min(value, subtotal || value),
  });
}

/** After a change is committed: tell every screen, then return the fresh order. */
async function announce(
  restaurantId: string,
  orderId: string,
  kots: { created?: string | null; changed?: string[] } = {},
): Promise<OrderView> {
  const order = await loadOrder(restaurantId, orderId);
  if (!order) throw notFound('Order not found');
  await broadcast(restaurantId, 'order:changed', {
    orderId: order.id,
    orderNo: order.orderNo,
    tableId: order.table?.id ?? null,
    status: order.status,
  });
  if (kots.created) {
    const kot = await loadKot(restaurantId, kots.created);
    if (kot) await broadcast(restaurantId, 'kot:new', kot);
  }
  for (const id of new Set(kots.changed ?? [])) {
    const kot = await loadKot(restaurantId, id);
    if (kot) await broadcast(restaurantId, 'kot:changed', kot);
  }
  return order;
}

/** Locks an order that can still change, or explains why it cannot. */
async function openOrder(tx: Tx, restaurantId: string, id: string) {
  const row = await lockOrder(tx, restaurantId, id);
  if (!row) throw notFound('Order not found');
  if (row.status === 'BILLED')
    throw conflict('The bill is printed. Reopen the bill to change this order.', 'BILL_PRINTED');
  if (!ACTIVE.includes(row.status as OrderStatus))
    throw conflict('This order is closed and can no longer change', 'ORDER_CLOSED');
  return row;
}

const param = (req: Request, name: string) => String(req.params[name]);

// ───────────────────────── Read ─────────────────────────

/** Orders on the floor: open, held and billed by default, newest first. ?status=OPEN,HELD,... */
orderRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const asked = String(req.query.status ?? 'OPEN,HELD,BILLED').split(',');
  const statuses = asked.filter((s): s is OrderStatus =>
    (ORDER_STATUSES as readonly string[]).includes(s),
  );
  if (statuses.length === 0) throw badRequest('Unknown status');

  const ids = await prisma.order.findMany({
    where: { restaurantId, status: { in: statuses } },
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: { id: true },
  });
  const orders = await Promise.all(ids.map((o) => loadOrder(restaurantId, o.id)));
  res.json(
    orders.flatMap((o) =>
      o
        ? [
            {
              id: o.id,
              orderNo: o.orderNo,
              type: o.type,
              status: o.status,
              table: o.table,
              guests: o.guests,
              customerName: o.customerName,
              createdBy: o.createdBy,
              createdAt: o.createdAt,
              updatedAt: o.updatedAt,
              itemCount: o.totals.itemCount,
              total: o.totals.total,
              pendingCount: o.pendingCount,
              readyCount: o.readyCount,
              bill: o.bill,
            },
          ]
        : [],
    ),
  );
});

orderRouter.get('/:id', async (req, res) => {
  const order = await loadOrder(tenant(req).restaurantId, param(req, 'id'));
  if (!order) throw notFound('Order not found');
  res.json(order);
});

// ───────────────────────── Create & add ─────────────────────────

/**
 * New order. For dine-in the table row is locked first: if the table already has an open
 * order (another waiter got there a moment earlier), these lines join that order instead of
 * starting a second one. The reply says so with `joined: true`.
 */
orderRouter.post('/', takeOrders, limitApprovals, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = createOrderSchema.parse(req.body);
  const discount = await discountData(req, input.discount, input.approvalPin);
  const guest = {
    phone: input.customerPhone,
    name: input.customerName,
    address: input.type === 'DELIVERY' ? input.customerAddress : null,
    source: input.type === 'DELIVERY' ? ('PHONE' as const) : ('WALK_IN' as const),
  };

  const result = await prisma.$transaction(async (tx) => {
    const lines = await priceLines(tx, restaurantId, input.items);
    let orderId: string | null = null;

    if (input.type === 'DINE_IN' && input.tableId) {
      if (!(await lockTable(tx, restaurantId, input.tableId)))
        throw notFound('That table does not exist', 'TABLE_NOT_FOUND');
      const open = await tx.order.findFirst({
        where: { restaurantId, tableId: input.tableId, status: { in: ON_TABLE } },
        select: { id: true, status: true, guestId: true },
      });
      if (open?.status === 'BILLED')
        throw conflict(
          "This table's bill is printed. Reopen the bill to add more, or take payment first.",
          'TABLE_BILLED',
        );
      if (open) {
        orderId = open.id;
        await lockOrder(tx, restaurantId, open.id);
        // The second waiter knows who is sitting here: put the guest on the order.
        const guestId = open.guestId ? null : await linkGuest(tx, restaurantId, guest);
        if (guestId)
          await tx.order.update({
            where: { id: open.id },
            data: { guestId, ...customerData(input) },
          });
      }
    }
    const joined = orderId !== null;

    if (!orderId) {
      await assertCanOrder(tx, restaurantId);
      const guestId = await linkGuest(tx, restaurantId, guest);
      const usual =
        input.type === 'DELIVERY' && input.deliveryChargePaisa === undefined
          ? await tx.restaurantSettings.findUnique({ where: { restaurantId } })
          : null;
      const orderNo = await nextNumber(tx, restaurantId, 'order');
      const order = await tx.order.create({
        data: {
          restaurantId,
          orderNo,
          type: input.type,
          tableId: input.tableId ?? null,
          guests: input.guests ?? null,
          ...customerData(input),
          guestId,
          deliveryChargePaisa: usual?.deliveryChargePaisa ?? 0,
          ...deliveryData(input.type, input),
          ...discount,
          createdById: userId,
        },
      });
      orderId = order.id;
      if (input.tableId)
        await tx.diningTable.update({ where: { id: input.tableId }, data: { status: 'OCCUPIED' } });
    }

    await insertLines(tx, restaurantId, orderId, userId, lines);
    if (!joined) await auditDiscount(tx, restaurantId, userId, orderId, discount);
    let kotId: string | null = null;
    if (input.action === 'kot') {
      await canDeliver(tx, orderId);
      kotId = await sendPendingToKitchen(tx, restaurantId, orderId, userId);
      await tx.order.update({ where: { id: orderId }, data: { status: 'OPEN', heldAt: null } });
    }
    if (input.action === 'hold')
      await tx.order.update({
        where: { id: orderId },
        data: { status: 'HELD', heldAt: new Date() },
      });
    return { orderId, joined, kotId };
  });

  const order = await announce(restaurantId, result.orderId, { created: result.kotId });
  res
    .status(result.joined ? 200 : 201)
    .json({ ...order, joined: result.joined, kotId: result.kotId });
});

/** Adds lines to an open order. `action: 'kot'` also sends everything new to the kitchen. */
orderRouter.post('/:id/items', takeOrders, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = addItemsSchema.parse(req.body);
  if (input.items.length === 0 && input.action !== 'kot') throw badRequest('Add at least one item');

  const kotId = await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    const lines = await priceLines(tx, restaurantId, input.items);
    await insertLines(tx, restaurantId, id, userId, lines);
    if (input.action !== 'kot') return null;
    await canDeliver(tx, id);
    const sent = await sendPendingToKitchen(tx, restaurantId, id, userId);
    if (!sent)
      throw conflict('Everything on this order is already in the kitchen', 'NOTHING_TO_SEND');
    await tx.order.update({ where: { id }, data: { status: 'OPEN', heldAt: null } });
    return sent;
  });
  res.json({ ...(await announce(restaurantId, id, { created: kotId })), kotId });
});

/** Sends whatever the kitchen has not seen yet. A second send only carries the new lines. */
orderRouter.post('/:id/kot', takeOrders, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const kotId = await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    await canDeliver(tx, id);
    const sent = await sendPendingToKitchen(tx, restaurantId, id, userId);
    if (!sent)
      throw conflict('Everything on this order is already in the kitchen', 'NOTHING_TO_SEND');
    await tx.order.update({ where: { id }, data: { status: 'OPEN', heldAt: null } });
    return sent;
  });
  res.status(201).json({ ...(await announce(restaurantId, id, { created: kotId })), kotId });
});

// ───────────────────────── Hold / recall / edit ─────────────────────────

orderRouter.post('/:id/hold', takeOrders, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    await tx.order.update({ where: { id }, data: { status: 'HELD', heldAt: new Date() } });
  });
  res.json(await announce(restaurantId, id));
});

orderRouter.post('/:id/recall', takeOrders, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    await tx.order.update({ where: { id }, data: { status: 'OPEN', heldAt: null } });
  });
  res.json(await announce(restaurantId, id));
});

/** Guests, customer details, discount, or moving a dine-in order to another free table. */
orderRouter.patch('/:id', takeOrders, limitApprovals, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = updateOrderSchema.parse(req.body);

  const newGuest = await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    const order = await tx.order.findUniqueOrThrow({ where: { id } });
    const discount = await discountData(req, input.discount, input.approvalPin, order);

    if (input.tableId && input.tableId !== order.tableId) {
      if (order.type !== 'DINE_IN') throw badRequest('Only dine-in orders have a table');
      if (!(await lockTable(tx, restaurantId, input.tableId)))
        throw notFound('That table does not exist', 'TABLE_NOT_FOUND');
      const busy = await tx.order.findFirst({
        where: { restaurantId, tableId: input.tableId, status: { in: ON_TABLE }, id: { not: id } },
        select: { id: true },
      });
      if (busy) throw conflict('That table already has an order', 'TABLE_BUSY');
      await tx.order.update({ where: { id }, data: { tableId: input.tableId } });
      // A seated booking moves with its party, so the calendar shows the right table.
      await tx.reservation.updateMany({
        where: { orderId: id },
        data: { tableId: input.tableId },
      });
      await tx.diningTable.update({ where: { id: input.tableId }, data: { status: 'OCCUPIED' } });
      await releaseTable(tx, restaurantId, order.tableId);
    }

    const who = customerData(input);
    let guestId = order.guestId;
    if (Object.values(who).some((v) => v !== undefined))
      guestId = await linkGuest(tx, restaurantId, {
        phone: who.customerPhone === undefined ? order.customerPhone : who.customerPhone,
        name: who.customerName,
        address: order.type === 'DELIVERY' ? who.customerAddress : null,
        source: order.type === 'DELIVERY' ? 'PHONE' : 'WALK_IN',
      });

    await tx.order.update({
      where: { id },
      data: {
        ...(input.guests !== undefined && { guests: input.guests }),
        ...who,
        guestId,
        // Points belong to a guest: another guest on the order starts again from none.
        ...(guestId !== order.guestId && { pointsRedeemed: 0 }),
        ...deliveryData(order.type, input),
        ...discount,
      },
    });
    // Taking "no discount" off an order that had none is not worth a line in the log.
    if (discount.discountKind !== null || order.discountKind)
      await auditDiscount(tx, restaurantId, userId, id, discount);
    return guestId !== order.guestId || input.dueAt !== undefined;
  });
  // Another guest may mean another allergy: tickets already in the kitchen must show it.
  const changed = newGuest ? await activeKots([id]) : [];
  res.json(await announce(restaurantId, id, { changed }));
});

/**
 * Loyalty points off this order's bill (Day 32); 0 takes them off. Checked against the
 * guest's balance now, and taken from it only when the bill is printed.
 */
orderRouter.post('/:id/points', takeOrders, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const { points } = redeemPointsSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    const order = await tx.order.findUniqueOrThrow({
      where: { id },
      select: { guest: { select: { loyaltyJoinedAt: true, points: true } } },
    });
    if (points > 0) {
      const s = await loyaltySettings(tx, restaurantId);
      if (!s.loyaltyEnabled) throw conflict('Loyalty points are switched off', 'LOYALTY_OFF');
      if (!order.guest?.loyaltyJoinedAt)
        throw conflict('Add a loyalty member to this order first', 'NOT_A_MEMBER');
      if (points > order.guest.points)
        throw conflict(`The guest has only ${order.guest.points} points`, 'NOT_ENOUGH_POINTS');
      if (points < s.minRedeemPoints)
        throw badRequest(`Use at least ${s.minRedeemPoints} points at a time`, 'TOO_FEW_POINTS');
    }
    await tx.order.update({ where: { id }, data: { pointsRedeemed: points } });
  });
  res.json(await announce(restaurantId, id));
});

// ───────────────────────── Voids ─────────────────────────

/**
 * Voids a line, or part of it (2 of 4 naan), with a reason. Lines the kitchen has not seen can
 * be voided by whoever took the order; once the kitchen has them it takes 'order.void'.
 */
orderRouter.post('/:id/items/:itemId/void', takeOrders, limitApprovals, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const itemId = param(req, 'itemId');
  const input = voidSchema.parse(req.body);

  const kotId = await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    const line = await tx.orderItem.findFirst({
      where: { id: itemId, orderId: id, restaurantId },
      include: { modifiers: true },
    });
    if (!line) throw notFound('That line is not on this order');
    if (line.status === 'VOIDED') throw conflict('That line is already voided', 'ALREADY_VOIDED');
    const approver =
      line.status === 'PENDING'
        ? null
        : await approvedBy(
            tenant(req),
            input.approvalPin,
            'order.void',
            'Voiding food the kitchen already has',
          );

    const qty = input.quantity ?? line.quantity;
    if (qty > line.quantity) throw badRequest(`Only ${line.quantity} on this line`);
    const voided = {
      status: 'VOIDED' as const,
      voidReason: input.reason,
      voidedById: userId,
      voidedAt: new Date(),
    };

    if (qty === line.quantity) {
      await tx.orderItem.update({ where: { id: line.id }, data: voided });
    } else {
      // Part of the line: keep the rest, and record the voided part as its own line.
      const { id: _id, modifiers, createdAt: _c, updatedAt: _u, ...copy } = line;
      await tx.orderItem.update({
        where: { id: line.id },
        data: { quantity: line.quantity - qty },
      });
      await tx.orderItem.create({
        data: {
          ...copy,
          ...voided,
          quantity: qty,
          modifiers: {
            create: modifiers.map(({ id: _m, orderItemId: _o, ...m }) => m),
          },
        },
      });
    }
    await returnStock(
      tx,
      restaurantId,
      userId,
      [{ id: line.id, quantity: qty, of: line.quantity, status: line.status }],
      input.reason,
    );
    const order = await tx.order.findUniqueOrThrow({
      where: { id },
      select: { id: true, orderNo: true },
    });
    await audit(tx, restaurantId, {
      action: 'ITEM_VOID',
      byId: userId,
      approvedById: approver,
      order,
      summary: `${qty} x ${line.name}${line.variantName ? ` (${line.variantName})` : ''}${
        line.status === 'PENDING' ? ', before the kitchen had it' : ''
      }`,
      amountPaisa: line.unitPaisa * qty,
      reason: input.reason,
    });
    if (line.kotId) await refreshKotStatus(tx, line.kotId);
    return line.kotId;
  });
  res.json(await announce(restaurantId, id, { changed: kotId ? [kotId] : [] }));
});

/** Cancels the whole order with a reason: every line is voided and the table freed. */
orderRouter.post('/:id/void', takeOrders, limitApprovals, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const { reason, approvalPin } = voidOrderSchema.parse(req.body);
  const approver = await approvedBy(tenant(req), approvalPin, 'order.void', 'Voiding an order');

  const kotIds = await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    const now = new Date();
    const order = await tx.order.update({
      where: { id },
      data: { status: 'VOIDED', voidReason: reason, voidedById: userId, voidedAt: now },
    });
    const lines = await tx.orderItem.findMany({
      where: { orderId: id, status: { not: 'VOIDED' } },
      select: { id: true, quantity: true, status: true, unitPaisa: true, name: true },
    });
    await audit(tx, restaurantId, {
      action: 'ORDER_VOID',
      byId: userId,
      approvedById: approver,
      order,
      summary: lines.map((l) => `${l.quantity} x ${l.name}`).join(', ') || 'Empty order',
      amountPaisa: lines.reduce((a, l) => a + l.unitPaisa * l.quantity, 0),
      reason,
    });
    await returnStock(
      tx,
      restaurantId,
      userId,
      lines.map((l) => ({ ...l, of: l.quantity })),
      reason,
    );
    await tx.orderItem.updateMany({
      where: { orderId: id, status: { not: 'VOIDED' } },
      data: {
        status: 'VOIDED',
        voidReason: `Order voided: ${reason}`,
        voidedById: userId,
        voidedAt: now,
      },
    });
    const kots = await tx.kot.findMany({ where: { orderId: id }, select: { id: true } });
    for (const k of kots) await refreshKotStatus(tx, k.id);
    await releaseTable(tx, restaurantId, order.tableId);
    await tx.reservation.updateMany({
      where: { orderId: id, status: 'SEATED' },
      data: { status: 'COMPLETED', closedAt: now },
    });
    return kots.map((k) => k.id);
  });
  res.json(await announce(restaurantId, id, { changed: kotIds }));
});

// ───────────────────────── Bill (Day 11) ─────────────────────────

/**
 * Prints the bill: issues the next invoice number and locks the order. Pressing it again (or
 * on a second till at the same moment) returns the same bill rather than a second number.
 */
orderRouter.post('/:id/bill', takeOrders, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');

  const { invoiceId, created } = await prisma.$transaction(async (tx) => {
    const row = await lockOrder(tx, restaurantId, id);
    if (!row) throw notFound('Order not found');
    return billOrder(tx, restaurantId, row, userId);
  });

  if (created) await announce(restaurantId, id);
  res.status(created ? 201 : 200).json(await loadInvoice(restaurantId, invoiceId));
});

/**
 * Reopens a printed bill so the order can change again (a guest orders dessert after all).
 * The bill is cancelled but keeps its number, so the invoice series never has a gap.
 * Needs a manager; not possible once money has been taken on it.
 */
orderRouter.post('/:id/reopen', takeOrders, limitApprovals, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = reopenBillSchema.parse(req.body);
  const approver = await approvedBy(
    tenant(req),
    input.approvalPin,
    'bill.reopen',
    'Reopening a bill',
  );

  await prisma.$transaction(async (tx) => {
    const row = await lockOrder(tx, restaurantId, id);
    if (!row) throw notFound('Order not found');
    if (row.status !== 'BILLED') throw conflict('This order has no open bill', 'NOT_BILLED');
    const invoice = await tx.invoice.findFirstOrThrow({
      where: { orderId: id, status: 'ISSUED' },
      // A booking deposit does not count: it comes off the bill again below.
      include: { payments: { where: { reservationId: null }, select: { id: true }, take: 1 } },
    });
    if (invoice.payments.length)
      throw conflict(
        'Money has already been taken on this bill. Finish the payment, then refund.',
        'BILL_HAS_PAYMENTS',
      );
    await tx.payment.updateMany({
      where: { invoiceId: invoice.id, reservationId: { not: null } },
      data: { invoiceId: null },
    });
    await tx.invoice.update({
      where: { id: invoice.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelledById: approver,
        cancelReason: input.reason,
      },
    });
    await restoreRedeemed(tx, restaurantId, invoice.id);
    const order = await tx.order.update({
      where: { id },
      // A delivery whose bill is reopened did not leave after all.
      data: { status: 'OPEN', dispatchedAt: null },
    });
    await audit(tx, restaurantId, {
      action: 'BILL_REOPEN',
      byId: userId,
      approvedById: approver,
      order,
      invoiceNo: invoice.number,
      summary: `Bill ${invoice.number} cancelled`,
      amountPaisa: invoice.total,
      reason: input.reason,
    });
    if (order.tableId)
      await tx.diningTable.update({ where: { id: order.tableId }, data: { status: 'OCCUPIED' } });
  });
  res.json(await announce(restaurantId, id));
});

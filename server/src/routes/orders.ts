import {
  ORDER_ROLES,
  ORDER_STATUSES,
  VOID_ROLES,
  addItemsSchema,
  createOrderSchema,
  updateOrderSchema,
  voidOrderSchema,
  voidSchema,
  type OrderStatus,
} from '@dine/shared';
import { Router, type Request } from 'express';
import type { Prisma } from '../generated/prisma/client.js';
import { nextNumber } from '../lib/counters.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { lockOrder, refreshKotStatus, sendPendingToKitchen } from '../lib/kitchen.js';
import { loadKot, loadOrder, type OrderView } from '../lib/order-shape.js';
import { priceLines, type PricedLine } from '../lib/pricing.js';
import { prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Orders (Day 8). Lines are only ever appended, and every change to one order runs with that
 * order's row locked, so two waiters adding to the same table both land on the order.
 */
export const orderRouter = Router();
orderRouter.use(requireAuth);
const takeOrders = requireRole(...ORDER_ROLES);
const canVoid = requireRole(...VOID_ROLES);

type Tx = Prisma.TransactionClient;
const ACTIVE: OrderStatus[] = ['OPEN', 'HELD'];

async function insertLines(
  tx: Tx,
  restaurantId: string,
  orderId: string,
  userId: string,
  lines: PricedLine[],
) {
  for (const { modifiers, ...line } of lines) {
    await tx.orderItem.create({
      data: {
        ...line,
        restaurantId,
        orderId,
        addedById: userId,
        modifiers: { create: modifiers.map((m) => ({ ...m, restaurantId })) },
      },
    });
  }
}

/** Marks a table free once no active order is left on it. */
async function releaseTable(tx: Tx, restaurantId: string, tableId: string | null) {
  if (!tableId) return;
  const busy = await tx.order.count({ where: { restaurantId, tableId, status: { in: ACTIVE } } });
  if (!busy) await tx.diningTable.update({ where: { id: tableId }, data: { status: 'FREE' } });
}

/** Locks a table row; returns false if it is not this restaurant's active table. */
async function lockTable(tx: Tx, restaurantId: string, tableId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM tables
    WHERE id = ${tableId} AND restaurant_id = ${restaurantId} AND is_active = true
    FOR UPDATE`;
  return rows.length > 0;
}

function customerData(input: {
  customerName?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
}) {
  const clean = (v: string | null | undefined) => (v === undefined ? undefined : v?.trim() || null);
  return {
    customerName: clean(input.customerName),
    customerPhone: clean(input.customerPhone),
    customerAddress: clean(input.customerAddress),
  };
}

function discountData(
  d: { kind: 'flat'; paisa: number } | { kind: 'percent'; bp: number } | null | undefined,
) {
  if (d === undefined) return {};
  if (d === null) return { discountKind: null, discountValue: null };
  return d.kind === 'flat'
    ? { discountKind: 'FLAT' as const, discountValue: d.paisa }
    : { discountKind: 'PERCENT' as const, discountValue: d.bp };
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
  if (!ACTIVE.includes(row.status as OrderStatus))
    throw conflict('This order is closed and can no longer change', 'ORDER_CLOSED');
  return row;
}

const param = (req: Request, name: string) => String(req.params[name]);

// ───────────────────────── Read ─────────────────────────

/** Orders on the floor: open and held by default, newest first. ?status=OPEN,HELD,... */
orderRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const asked = String(req.query.status ?? 'OPEN,HELD').split(',');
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
orderRouter.post('/', takeOrders, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = createOrderSchema.parse(req.body);

  const result = await prisma.$transaction(async (tx) => {
    const lines = await priceLines(tx, restaurantId, input.items);
    let orderId: string | null = null;

    if (input.type === 'DINE_IN' && input.tableId) {
      if (!(await lockTable(tx, restaurantId, input.tableId)))
        throw notFound('That table does not exist', 'TABLE_NOT_FOUND');
      const open = await tx.order.findFirst({
        where: { restaurantId, tableId: input.tableId, status: { in: ACTIVE } },
        select: { id: true },
      });
      if (open) {
        orderId = open.id;
        await lockOrder(tx, restaurantId, open.id);
      }
    }
    const joined = orderId !== null;

    if (!orderId) {
      const orderNo = await nextNumber(tx, restaurantId, 'order');
      const order = await tx.order.create({
        data: {
          restaurantId,
          orderNo,
          type: input.type,
          tableId: input.tableId ?? null,
          guests: input.guests ?? null,
          ...customerData(input),
          ...discountData(input.discount),
          createdById: userId,
        },
      });
      orderId = order.id;
      if (input.tableId)
        await tx.diningTable.update({ where: { id: input.tableId }, data: { status: 'OCCUPIED' } });
    }

    await insertLines(tx, restaurantId, orderId, userId, lines);
    let kotId: string | null = null;
    if (input.action === 'kot') {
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
orderRouter.patch('/:id', takeOrders, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = updateOrderSchema.parse(req.body);

  await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    const order = await tx.order.findUniqueOrThrow({ where: { id } });

    if (input.tableId && input.tableId !== order.tableId) {
      if (order.type !== 'DINE_IN') throw badRequest('Only dine-in orders have a table');
      if (!(await lockTable(tx, restaurantId, input.tableId)))
        throw notFound('That table does not exist', 'TABLE_NOT_FOUND');
      const busy = await tx.order.findFirst({
        where: { restaurantId, tableId: input.tableId, status: { in: ACTIVE }, id: { not: id } },
        select: { id: true },
      });
      if (busy) throw conflict('That table already has an order', 'TABLE_BUSY');
      await tx.order.update({ where: { id }, data: { tableId: input.tableId } });
      await tx.diningTable.update({ where: { id: input.tableId }, data: { status: 'OCCUPIED' } });
      await releaseTable(tx, restaurantId, order.tableId);
    }

    await tx.order.update({
      where: { id },
      data: {
        ...(input.guests !== undefined && { guests: input.guests }),
        ...customerData(input),
        ...discountData(input.discount),
      },
    });
  });
  res.json(await announce(restaurantId, id));
});

// ───────────────────────── Voids ─────────────────────────

/**
 * Voids a line, or part of it (2 of 4 naan), with a reason. Lines the kitchen has not seen can
 * be voided by whoever took the order; once the kitchen has them it takes a cashier or manager.
 */
orderRouter.post('/:id/items/:itemId/void', takeOrders, async (req, res) => {
  const { restaurantId, userId, role } = tenant(req);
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
    if (line.status !== 'PENDING' && !(VOID_ROLES as readonly string[]).includes(role))
      throw forbidden(
        'The kitchen already has this. Ask a cashier or manager to void it.',
        'VOID_NEEDS_MANAGER',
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
    if (line.kotId) await refreshKotStatus(tx, line.kotId);
    return line.kotId;
  });
  res.json(await announce(restaurantId, id, { changed: kotId ? [kotId] : [] }));
});

/** Cancels the whole order with a reason: every line is voided and the table freed. */
orderRouter.post('/:id/void', canVoid, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const { reason } = voidOrderSchema.parse(req.body);

  const kotIds = await prisma.$transaction(async (tx) => {
    await openOrder(tx, restaurantId, id);
    const now = new Date();
    const order = await tx.order.update({
      where: { id },
      data: { status: 'VOIDED', voidReason: reason, voidedById: userId, voidedAt: now },
    });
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
    return kots.map((k) => k.id);
  });
  res.json(await announce(restaurantId, id, { changed: kotIds }));
});

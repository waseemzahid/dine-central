import { KITCHEN_ROLES, kitchenStepSchema, type KitchenStep } from '@dine/shared';
import { Router, type Request } from 'express';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { refreshKotStatus } from '../lib/kitchen.js';
import { kotInclude, loadKot, loadOrder, serializeKot } from '../lib/order-shape.js';
import { prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Kitchen order tickets (Days 9–10). The kitchen display moves tickets, or single lines,
 * New → Preparing → Ready; Served is marked from the till or the kitchen. Every move is
 * pushed to the restaurant's room so the waiter's till updates without a refresh.
 */
export const kotRouter = Router();
kotRouter.use(requireAuth, requireRole(...KITCHEN_ROLES));

const param = (req: Request, name: string) => String(req.params[name]);

/** Waiters may only mark food Served; the cooking steps belong to the kitchen. */
function checkStep(role: string, status: KitchenStep) {
  if (role === 'WAITER' && status !== 'SERVED')
    throw forbidden('Only the kitchen can change cooking status', 'KITCHEN_ONLY');
}

/** ?scope=active (default): New, Preparing, Ready. ?scope=done: served or voided in the last 3 h. */
kotRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const done = req.query.scope === 'done';
  const kots = await prisma.kot.findMany({
    where: done
      ? {
          restaurantId,
          status: { in: ['SERVED', 'VOIDED'] },
          createdAt: { gte: new Date(Date.now() - 3 * 3600_000) },
        }
      : { restaurantId, status: { in: ['NEW', 'PREPARING', 'READY'] } },
    orderBy: { createdAt: done ? 'desc' : 'asc' },
    take: done ? 40 : 200,
    include: kotInclude,
  });
  res.json(kots.map(serializeKot));
});

kotRouter.get('/:id', async (req, res) => {
  const kot = await loadKot(tenant(req).restaurantId, param(req, 'id'));
  if (!kot) throw notFound('Ticket not found');
  res.json(kot);
});

async function announce(restaurantId: string, kotId: string) {
  const kot = await loadKot(restaurantId, kotId);
  if (!kot) throw notFound('Ticket not found');
  await broadcast(restaurantId, 'kot:changed', kot);
  const order = await loadOrder(restaurantId, kot.orderId);
  if (order)
    await broadcast(restaurantId, 'order:changed', {
      orderId: order.id,
      orderNo: order.orderNo,
      tableId: order.table?.id ?? null,
      status: order.status,
    });
  return kot;
}

/** Moves the whole ticket: every line that is not voided takes the new status. */
kotRouter.patch('/:id', async (req, res) => {
  const { restaurantId, role } = tenant(req);
  const id = param(req, 'id');
  const { status } = kitchenStepSchema.parse(req.body);
  checkStep(role, status);

  await prisma.$transaction(async (tx) => {
    const kot = await tx.kot.findFirst({ where: { id, restaurantId } });
    if (!kot) throw notFound('Ticket not found');
    await tx.orderItem.updateMany({
      where: { kotId: id, status: { notIn: ['VOIDED', 'PENDING'] } },
      data: { status },
    });
    await refreshKotStatus(tx, id);
  });
  res.json(await announce(restaurantId, id));
});

/** Moves one line, e.g. the naan is ready while the karahi is still cooking. */
kotRouter.patch('/:id/items/:itemId', async (req, res) => {
  const { restaurantId, role } = tenant(req);
  const id = param(req, 'id');
  const itemId = param(req, 'itemId');
  const { status } = kitchenStepSchema.parse(req.body);
  checkStep(role, status);

  await prisma.$transaction(async (tx) => {
    const line = await tx.orderItem.findFirst({ where: { id: itemId, kotId: id, restaurantId } });
    if (!line) throw notFound('That line is not on this ticket');
    if (line.status === 'VOIDED') throw conflict('That line was voided', 'ALREADY_VOIDED');
    await tx.orderItem.update({ where: { id: itemId }, data: { status } });
    await refreshKotStatus(tx, id);
  });
  res.json(await announce(restaurantId, id));
});

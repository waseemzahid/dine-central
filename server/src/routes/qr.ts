import {
  ORDER_ROLES,
  QR_ORDER_STATUSES,
  qrMenuSettingsSchema,
  rejectQrOrderSchema,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { notFound } from '../lib/errors.js';
import { loadKot, loadOrder } from '../lib/order-shape.js';
import { prisma } from '../lib/prisma.js';
import {
  acceptQrOrder,
  newQrToken,
  qrOrderInclude,
  rejectQrOrder,
  serializeQrOrder,
} from '../lib/qr-orders.js';
import { broadcast } from '../lib/realtime.js';
import { publicUrl } from '../lib/whatsapp.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Digital QR menu for staff (Day 35).
 *
 *   GET   /api/qr                    links: the menu, the join page, every table's code
 *   PATCH /api/qr/settings           menu on or off, ordering from the table on or off
 *   POST  /api/qr/tables/:id/rotate  a new code for one table (the old sticker stops working)
 *   GET   /api/qr/orders?status=     the till's inbox of guest orders
 *   POST  /api/qr/orders/:id/accept  becomes a real order and goes to the kitchen
 *   POST  /api/qr/orders/:id/reject
 */
export const qrRouter = Router();
qrRouter.use(requireAuth);
const staff = requireRole(...ORDER_ROLES);
const managers = requireRole('OWNER', 'MANAGER');
const param = (req: Request, name: string) => String(req.params[name]);

qrRouter.get('/', managers, async (req, res) => {
  const { restaurantId } = tenant(req);
  // Tables get their secret the first time codes are printed.
  const missing = await prisma.diningTable.findMany({
    where: { restaurantId, qrToken: null },
    select: { id: true },
  });
  for (const t of missing)
    await prisma.diningTable.update({ where: { id: t.id }, data: { qrToken: newQrToken() } });
  const [r, tables] = await Promise.all([
    prisma.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
      select: { name: true, slug: true, settings: true },
    }),
    prisma.diningTable.findMany({
      where: { restaurantId, isActive: true },
      orderBy: [{ area: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { label: 'asc' }],
      select: { id: true, label: true, qrToken: true, area: { select: { name: true } } },
    }),
  ]);
  const base = publicUrl();
  res.json({
    restaurant: r.name,
    menuUrl: `${base}/m/${r.slug}`,
    joinUrl: `${base}/j/${r.slug}`,
    qrMenuEnabled: r.settings?.qrMenuEnabled ?? true,
    qrOrderingEnabled: r.settings?.qrOrderingEnabled ?? false,
    tables: tables.map((t) => ({
      id: t.id,
      label: t.label,
      area: t.area.name,
      url: `${base}/m/${r.slug}?table=${t.qrToken}`,
    })),
  });
});

qrRouter.patch('/settings', managers, async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = qrMenuSettingsSchema.parse(req.body);
  const s = await prisma.restaurantSettings.update({
    where: { restaurantId },
    data: input,
    select: { qrMenuEnabled: true, qrOrderingEnabled: true },
  });
  res.json(s);
});

qrRouter.post('/tables/:id/rotate', managers, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { count } = await prisma.diningTable.updateMany({
    where: { id: param(req, 'id'), restaurantId },
    data: { qrToken: newQrToken() },
  });
  if (!count) throw notFound('Table not found');
  res.json({ ok: true });
});

qrRouter.get('/orders', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { status } = z
    .object({ status: z.enum(QR_ORDER_STATUSES).default('PENDING') })
    .parse(req.query);
  const rows = await prisma.qrOrder.findMany({
    where: {
      restaurantId,
      status,
      // Decided ones: today's are enough for the till.
      ...(status !== 'PENDING' && { decidedAt: { gte: new Date(Date.now() - 12 * 3_600_000) } }),
    },
    orderBy: { createdAt: status === 'PENDING' ? 'asc' : 'desc' },
    take: 100,
    include: qrOrderInclude,
  });
  res.json(rows.map(serializeQrOrder));
});

qrRouter.post('/orders/:id/accept', staff, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const { orderId, kotId, tableId } = await acceptQrOrder(restaurantId, id, userId);
  const order = await loadOrder(restaurantId, orderId);
  await broadcast(restaurantId, 'order:changed', {
    orderId,
    orderNo: order?.orderNo,
    tableId,
    status: order?.status,
  });
  if (kotId) {
    const kot = await loadKot(restaurantId, kotId);
    if (kot) await broadcast(restaurantId, 'kot:new', kot);
  }
  await broadcast(restaurantId, 'qr:decided', { id, status: 'ACCEPTED' });
  res.json({ order, kotId });
});

qrRouter.post('/orders/:id/reject', staff, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const { reason } = rejectQrOrderSchema.parse(req.body);
  await rejectQrOrder(restaurantId, id, userId, reason);
  await broadcast(restaurantId, 'qr:decided', { id, status: 'REJECTED' });
  res.json({ ok: true });
});

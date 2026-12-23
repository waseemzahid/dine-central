import {
  EXPIRY_WARN_DAYS,
  UNIT_INFO,
  sameKind,
  stockCountSchema,
  stockState,
  toBase,
  valueOf,
  wasteSchema,
  type Unit,
} from '@dine/shared';
import { Router, type Request } from 'express';
import type { Prisma, StockKind } from '../generated/prisma/client.js';
import { dayRange, today } from '../lib/dates.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { expiringLots, moveStock } from '../lib/stock.js';
import { requireFeature } from '../lib/subscription.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Stock in the house (Days 24-25). Amounts come back in g, ml or pieces, with the unit each
 * ingredient is bought in next to them.
 *
 *   GET  /api/stock                 every ingredient: stock, value, and the total value
 *   GET  /api/stock/alerts          low stock and expiry reminders
 *   GET  /api/stock/movements       ?ingredientId= &kind= &from= &to=
 *   GET  /api/stock/report          ?from= &to=   bought, used, wasted, counted: in money
 *   POST /api/stock/waste           wastage with a reason
 *   POST /api/stock/counts          a stock count; also how the opening stock is entered
 *   POST /api/stock/lots/:id/clear  a dated delivery is used up: no more reminders
 */
export const stockRouter = Router();
stockRouter.use(requireAuth, requirePermission('inventory.manage'), requireFeature('inventory'));

async function stockList(restaurantId: string) {
  const rows = await prisma.ingredient.findMany({
    where: { restaurantId, isActive: true },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      unit: true,
      costPaisa: true,
      stock: true,
      lowStock: true,
      _count: { select: { movements: true } },
    },
  });
  return rows.map(({ _count, ...i }) => {
    const stock = Number(i.stock);
    const lowStock = i.lowStock === null ? null : Number(i.lowStock);
    return {
      ...i,
      stock,
      lowStock,
      state: stockState(stock, lowStock),
      /** False until it was counted, received or sold for the first time. */
      started: _count.movements > 0,
      // Less than nothing is a missing entry, not a debt: it is worth nothing.
      valuePaisa: Math.max(0, valueOf(stock, i.unit, i.costPaisa)),
    };
  });
}
const total = (items: { valuePaisa: number }[]) => items.reduce((a, i) => a + i.valuePaisa, 0);

stockRouter.get('/', async (req, res) => {
  const items = await stockList(tenant(req).restaurantId);
  res.json({ items, valuePaisa: total(items) });
});

stockRouter.get('/alerts', async (req, res) => {
  const { restaurantId } = tenant(req);
  const items = await stockList(restaurantId);
  res.json({
    low: items
      .filter((i) => i.state !== 'OK')
      // The emptiest first, measured against its own warning level.
      .sort((a, b) => a.stock / (a.lowStock || 1) - b.stock / (b.lowStock || 1)),
    expiring: await expiringLots(restaurantId),
    warnDays: EXPIRY_WARN_DAYS,
    valuePaisa: total(items),
  });
});

/** ?from=2026-12-01&to=2026-12-11, both included, in the restaurant's time. */
async function period(req: Request, restaurantId: string) {
  const settings = await prisma.restaurantSettings.findUnique({ where: { restaurantId } });
  const tz = settings?.timezone ?? 'Europe/London';
  const to = String(req.query.to ?? today(tz));
  const from = String(req.query.from ?? to);
  const range = { gte: dayRange(from, tz).from, lt: dayRange(to, tz).to };
  if (range.gte >= range.lt) throw badRequest('The first day is after the last one');
  return { from, to, range };
}

const KINDS: StockKind[] = ['OPENING', 'SALE', 'VOID', 'RECEIVE', 'WASTE', 'COUNT'];

stockRouter.get('/movements', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { ingredientId, kind } = req.query;
  if (kind && !KINDS.includes(kind as StockKind)) throw badRequest('Unknown kind');
  const dated = req.query.from || req.query.to;
  const rows = await prisma.stockMovement.findMany({
    where: {
      restaurantId,
      ...(ingredientId && { ingredientId: String(ingredientId) }),
      ...(kind && { kind: kind as StockKind }),
      ...(dated && { createdAt: (await period(req, restaurantId)).range }),
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
    include: {
      ingredient: { select: { name: true, unit: true } },
      by: { select: { name: true } },
      orderItem: { select: { name: true, order: { select: { orderNo: true } } } },
      receipt: { select: { grnNo: true, supplier: { select: { name: true } } } },
    },
  });
  res.json(
    rows.map((m) => ({
      id: m.id,
      ingredientId: m.ingredientId,
      name: m.ingredient.name,
      unit: m.ingredient.unit,
      kind: m.kind,
      quantity: Number(m.quantity),
      balance: Number(m.balance),
      valuePaisa: m.valuePaisa,
      reason: m.reason,
      note: m.note,
      orderNo: m.orderItem?.order.orderNo ?? null,
      dish: m.orderItem?.name ?? null,
      grnNo: m.receipt?.grnNo ?? null,
      supplier: m.receipt?.supplier?.name ?? null,
      by: m.by.name,
      createdAt: m.createdAt,
    })),
  );
});

/** What is in the house now, and where the food went in a period: in amounts and in money. */
stockRouter.get('/report', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { from, to, range } = await period(req, restaurantId);
  const where = { restaurantId, createdAt: range };
  const [sums, reasons, items] = await Promise.all([
    prisma.stockMovement.groupBy({
      by: ['ingredientId', 'kind'],
      where,
      _sum: { valuePaisa: true, quantity: true },
    }),
    prisma.stockMovement.groupBy({
      by: ['reason'],
      where: { ...where, kind: 'WASTE' },
      _sum: { valuePaisa: true },
    }),
    stockList(restaurantId),
  ]);
  const value = (...kinds: StockKind[]) =>
    sums.filter((s) => kinds.includes(s.kind)).reduce((a, s) => a + (s._sum.valuePaisa ?? 0), 0);
  const quantity = (id: string, ...kinds: StockKind[]) =>
    sums
      .filter((s) => s.ingredientId === id && kinds.includes(s.kind))
      .reduce((a, s) => a + Number(s._sum.quantity ?? 0), 0);
  res.json({
    from,
    to,
    valuePaisa: total(items),
    opening: value('OPENING'),
    bought: value('RECEIVE'),
    used: 0 - value('SALE', 'VOID'),
    wasted: 0 - value('WASTE'),
    counted: value('COUNT'),
    reasons: reasons
      .map((r) => ({ reason: r.reason ?? 'OTHER', valuePaisa: 0 - (r._sum.valuePaisa ?? 0) }))
      .sort((a, b) => b.valuePaisa - a.valuePaisa),
    items: items.map((i) => ({
      id: i.id,
      name: i.name,
      unit: i.unit,
      stock: i.stock,
      costPaisa: i.costPaisa,
      valuePaisa: i.valuePaisa,
      opening: quantity(i.id, 'OPENING'),
      bought: quantity(i.id, 'RECEIVE'),
      used: 0 - quantity(i.id, 'SALE', 'VOID'),
      wasted: 0 - quantity(i.id, 'WASTE'),
      counted: quantity(i.id, 'COUNT'),
    })),
  });
});

/** 250 g typed for something bought by the kg: fine. 250 g of buns: not. */
async function amounts(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  lines: { ingredientId: string; quantity: number; unit: Unit }[],
) {
  const rows = await tx.ingredient.findMany({
    where: { restaurantId, isActive: true, id: { in: lines.map((l) => l.ingredientId) } },
  });
  return lines.map((l) => {
    const ing = rows.find((i) => i.id === l.ingredientId);
    if (!ing) throw notFound('One of the ingredients is no longer on the list', 'GONE');
    if (!sameKind(l.unit, ing.unit))
      throw badRequest(
        `${ing.name} is bought by the ${UNIT_INFO[ing.unit].label}, so it cannot be measured in ${UNIT_INFO[l.unit].label}`,
        'BAD_UNIT',
      );
    return { ingredientId: ing.id, base: toBase(l.quantity, l.unit) };
  });
}

stockRouter.post('/waste', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = wasteSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    const [a] = await amounts(tx, restaurantId, [input]);
    if (a.base <= 0) throw badRequest('That amount is too small', 'BAD_QUANTITY');
    if (input.lotId) {
      // Two taps on "Throw away" must not throw it away twice.
      const { count } = await tx.goodsLine.updateMany({
        where: {
          id: input.lotId,
          restaurantId,
          ingredientId: input.ingredientId,
          clearedAt: null,
        },
        data: { clearedAt: new Date() },
      });
      if (!count) throw conflict('That delivery was already dealt with', 'CLEARED');
    }
    await moveStock(tx, restaurantId, userId, [
      {
        ingredientId: input.ingredientId,
        kind: 'WASTE',
        change: -a.base,
        reason: input.reason,
        note: input.note,
      },
    ]);
  });
  res.status(201).json({ ok: true });
});

stockRouter.post('/lots/:id/clear', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { count } = await prisma.goodsLine.updateMany({
    where: { id: String(req.params.id), restaurantId, expiresOn: { not: null } },
    data: { clearedAt: new Date() },
  });
  if (!count) throw notFound('Delivery not found');
  res.json({ ok: true });
});

/**
 * Sets the stock to what was counted. The difference is worked out while the ingredients are
 * locked, so a sale at the same moment lands before or after the count, never inside it.
 */
stockRouter.post('/counts', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = stockCountSchema.parse(req.body);
  const id = await prisma.$transaction(async (tx) => {
    const lines = await amounts(tx, restaurantId, input.lines);
    const count = await tx.stockCount.create({
      data: { restaurantId, note: input.note || null, byId: userId },
    });
    await moveStock(
      tx,
      restaurantId,
      userId,
      lines.map((l) => ({
        ingredientId: l.ingredientId,
        kind: 'COUNT' as const,
        counted: l.base,
        countId: count.id,
        note: input.note,
      })),
    );
    return count.id;
  });
  const sum = await prisma.stockMovement.aggregate({
    where: { countId: id },
    _sum: { valuePaisa: true },
    _count: true,
  });
  res.status(201).json({ id, lines: sum._count, differencePaisa: sum._sum.valuePaisa ?? 0 });
});

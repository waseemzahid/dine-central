import {
  fromBase,
  goodsReceiptSchema,
  purchaseOrderSchema,
  supplierSchema,
  toBase,
  updateSupplierSchema,
  valueOf,
  type Unit,
} from '@dine/shared';
import { Router, type Request } from 'express';
import type { Prisma } from '../generated/prisma/client.js';
import { nextNumber } from '../lib/counters.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { moveStock } from '../lib/stock.js';
import { requireFeature } from '../lib/subscription.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Suppliers, purchase orders and goods received (Day 25). A purchase order changes no stock;
 * receiving the goods does, and moves the ingredient's price to the weighted average.
 *
 *   /api/purchasing/suppliers   GET, POST, PATCH /:id, DELETE /:id
 *   /api/purchasing/orders      GET, POST, PUT /:id, POST /:id/cancel, POST /:id/close
 *   /api/purchasing/receipts    GET, POST
 */
export const purchasingRouter = Router();
purchasingRouter.use(
  requireAuth,
  requirePermission('inventory.manage'),
  requireFeature('inventory'),
);
const param = (req: Request, name: string) => String(req.params[name]);
type Tx = Prisma.TransactionClient;

// ───────────────────────── Suppliers ─────────────────────────

const supplierFields = { id: true, name: true, phone: true, address: true, notes: true } as const;

purchasingRouter.get('/suppliers', async (req, res) => {
  const { restaurantId } = tenant(req);
  const [rows, bought] = await Promise.all([
    prisma.supplier.findMany({
      where: { restaurantId, isActive: true },
      orderBy: { name: 'asc' },
      select: supplierFields,
    }),
    prisma.goodsReceipt.groupBy({
      by: ['supplierId'],
      where: { restaurantId },
      _sum: { totalPaisa: true },
      _max: { createdAt: true },
    }),
  ]);
  res.json(
    rows.map((s) => {
      const b = bought.find((x) => x.supplierId === s.id);
      return { ...s, boughtPaisa: b?._sum.totalPaisa ?? 0, lastAt: b?._max.createdAt ?? null };
    }),
  );
});

async function supplierNameFree(restaurantId: string, name: string, except?: string) {
  const same = await prisma.supplier.findFirst({
    where: {
      restaurantId,
      isActive: true,
      name: { equals: name, mode: 'insensitive' },
      id: { not: except },
    },
  });
  if (same) throw conflict(`${same.name} is already on the list`, 'NAME_TAKEN');
}

async function ownSupplier(tx: Tx, restaurantId: string, id: string) {
  const row = await tx.supplier.findFirst({ where: { id, restaurantId, isActive: true } });
  if (!row) throw notFound('Supplier not found');
  return row;
}

purchasingRouter.post('/suppliers', async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = supplierSchema.parse(req.body);
  await supplierNameFree(restaurantId, input.name);
  const row = await prisma.supplier.create({
    data: { ...input, restaurantId },
    select: supplierFields,
  });
  res.status(201).json(row);
});

purchasingRouter.patch('/suppliers/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = updateSupplierSchema.parse(req.body);
  await ownSupplier(prisma, restaurantId, id);
  if (input.name) await supplierNameFree(restaurantId, input.name, id);
  res.json(await prisma.supplier.update({ where: { id }, data: input, select: supplierFields }));
});

/** Hidden rather than deleted: old purchases keep their supplier. */
purchasingRouter.delete('/suppliers/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const row = await ownSupplier(prisma, restaurantId, id);
  const open = await prisma.purchaseOrder.findFirst({
    where: { supplierId: id, status: { in: ['ORDERED', 'PARTIAL'] } },
  });
  if (open) throw conflict(`${row.name} still has open order PO-${open.poNo}`, 'IN_USE');
  await prisma.supplier.update({ where: { id }, data: { isActive: false } });
  res.status(204).end();
});

// ───────────────────────── Lines ─────────────────────────

/** Typed lines checked against the ingredient list, with the amounts in g, ml or pieces. */
async function buyLines(
  tx: Tx,
  restaurantId: string,
  lines: { ingredientId: string; quantity: number; costPaisa: number }[],
) {
  const rows = await tx.ingredient.findMany({
    where: { restaurantId, isActive: true, id: { in: lines.map((l) => l.ingredientId) } },
  });
  let total = 0;
  const data = lines.map((l, sortOrder) => {
    const ing = rows.find((i) => i.id === l.ingredientId);
    if (!ing) throw notFound('One of the ingredients is no longer on the list', 'GONE');
    const base = toBase(l.quantity, ing.unit);
    if (base <= 0) throw badRequest(`The amount of ${ing.name} is too small`, 'BAD_QUANTITY');
    total += valueOf(base, ing.unit, l.costPaisa);
    return {
      restaurantId,
      ingredientId: ing.id,
      quantity: base,
      unit: ing.unit,
      costPaisa: l.costPaisa,
      sortOrder,
    };
  });
  if (total > 2_000_000_000)
    throw badRequest('That total is too big. Check the amounts and prices.', 'TOO_BIG');
  return { data, total };
}

const inUnit = (base: number, unit: Unit) => Math.round(fromBase(base, unit) * 1e6) / 1e6;
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

// ───────────────────────── Purchase orders ─────────────────────────

const orderInclude = {
  supplier: { select: { id: true, name: true, phone: true } },
  by: { select: { name: true } },
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    include: { ingredient: { select: { name: true } } },
  },
  receipts: {
    orderBy: { createdAt: 'asc' as const },
    select: {
      grnNo: true,
      totalPaisa: true,
      createdAt: true,
      lines: { select: { ingredientId: true, quantity: true } },
    },
  },
} satisfies Prisma.PurchaseOrderInclude;

function shapeOrder(o: Prisma.PurchaseOrderGetPayload<{ include: typeof orderInclude }>) {
  const came = new Map<string, number>();
  for (const l of o.receipts.flatMap((r) => r.lines))
    came.set(l.ingredientId, (came.get(l.ingredientId) ?? 0) + Number(l.quantity));
  return {
    id: o.id,
    poNo: o.poNo,
    supplier: o.supplier,
    status: o.status,
    expectedOn: day(o.expectedOn),
    note: o.note,
    by: o.by.name,
    createdAt: o.createdAt,
    totalPaisa: o.lines.reduce((a, l) => a + valueOf(Number(l.quantity), l.unit, l.costPaisa), 0),
    receivedPaisa: o.receipts.reduce((a, r) => a + r.totalPaisa, 0),
    receipts: o.receipts.map((r) => ({
      grnNo: r.grnNo,
      totalPaisa: r.totalPaisa,
      createdAt: r.createdAt,
    })),
    lines: o.lines.map((l) => ({
      ingredientId: l.ingredientId,
      name: l.ingredient.name,
      unit: l.unit,
      quantity: inUnit(Number(l.quantity), l.unit),
      received: inUnit(came.get(l.ingredientId) ?? 0, l.unit),
      costPaisa: l.costPaisa,
    })),
  };
}

async function loadPurchase(restaurantId: string, id: string) {
  const row = await prisma.purchaseOrder.findFirst({
    where: { id, restaurantId },
    include: orderInclude,
  });
  if (!row) throw notFound('Purchase order not found');
  return shapeOrder(row);
}

purchasingRouter.get('/orders', async (req, res) => {
  const rows = await prisma.purchaseOrder.findMany({
    where: { restaurantId: tenant(req).restaurantId },
    orderBy: { poNo: 'desc' },
    take: 100,
    include: orderInclude,
  });
  res.json(rows.map(shapeOrder));
});

const orderData = (input: {
  supplierId: string;
  expectedOn?: string | null;
  note?: string | null;
}) => ({
  supplierId: input.supplierId,
  expectedOn: input.expectedOn ? new Date(input.expectedOn) : null,
  note: input.note || null,
});

purchasingRouter.post('/orders', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = purchaseOrderSchema.parse(req.body);
  const id = await prisma.$transaction(async (tx) => {
    await ownSupplier(tx, restaurantId, input.supplierId);
    const { data } = await buyLines(tx, restaurantId, input.lines);
    const poNo = await nextNumber(tx, restaurantId, 'purchase');
    const row = await tx.purchaseOrder.create({
      data: { restaurantId, poNo, byId: userId, ...orderData(input) },
    });
    await tx.purchaseLine.createMany({ data: data.map((d) => ({ ...d, orderId: row.id })) });
    return row.id;
  });
  res.status(201).json(await loadPurchase(restaurantId, id));
});

/** Locks a purchase order, so two people receiving it follow each other. */
async function lockPurchase(tx: Tx, restaurantId: string, id: string) {
  const rows = await tx.$queryRaw<{ status: string; supplierId: string; poNo: number }[]>`
    SELECT status::text AS status, supplier_id AS "supplierId", po_no AS "poNo"
    FROM purchase_orders WHERE id = ${id} AND restaurant_id = ${restaurantId} FOR UPDATE`;
  if (!rows[0]) throw notFound('Purchase order not found');
  return rows[0];
}

/** Changes an order nothing has come in on yet. */
purchasingRouter.put('/orders/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = purchaseOrderSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    const now = await lockPurchase(tx, restaurantId, id);
    if (now.status !== 'ORDERED')
      throw conflict(
        'This order has started coming in or is closed, so it stays as it is',
        'STARTED',
      );
    await ownSupplier(tx, restaurantId, input.supplierId);
    const { data } = await buyLines(tx, restaurantId, input.lines);
    await tx.purchaseLine.deleteMany({ where: { orderId: id } });
    await tx.purchaseLine.createMany({ data: data.map((d) => ({ ...d, orderId: id })) });
    await tx.purchaseOrder.update({ where: { id }, data: orderData(input) });
  });
  res.json(await loadPurchase(restaurantId, id));
});

purchasingRouter.post('/orders/:id/cancel', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    const now = await lockPurchase(tx, restaurantId, id);
    if (now.status !== 'ORDERED')
      throw conflict('Only an order nothing has come in on can be cancelled', 'STARTED');
    await tx.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED' } });
  });
  res.json(await loadPurchase(restaurantId, id));
});

/** The rest is not coming: the order is done with what came. */
purchasingRouter.post('/orders/:id/close', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    const now = await lockPurchase(tx, restaurantId, id);
    if (now.status !== 'PARTIAL') throw conflict('This order is not waiting for more', 'STARTED');
    await tx.purchaseOrder.update({ where: { id }, data: { status: 'RECEIVED' } });
  });
  res.json(await loadPurchase(restaurantId, id));
});

// ───────────────────────── Goods received (GRN) ─────────────────────────

const receiptInclude = {
  supplier: { select: { name: true } },
  order: { select: { poNo: true } },
  by: { select: { name: true } },
  lines: {
    orderBy: { sortOrder: 'asc' as const },
    include: { ingredient: { select: { name: true } } },
  },
} satisfies Prisma.GoodsReceiptInclude;

const shapeReceipt = (r: Prisma.GoodsReceiptGetPayload<{ include: typeof receiptInclude }>) => ({
  id: r.id,
  grnNo: r.grnNo,
  poNo: r.order?.poNo ?? null,
  supplier: r.supplier?.name ?? null,
  billNo: r.billNo,
  note: r.note,
  totalPaisa: r.totalPaisa,
  by: r.by.name,
  createdAt: r.createdAt,
  lines: r.lines.map((l) => ({
    ingredientId: l.ingredientId,
    name: l.ingredient.name,
    unit: l.unit,
    quantity: inUnit(Number(l.quantity), l.unit),
    costPaisa: l.costPaisa,
    expiresOn: day(l.expiresOn),
  })),
});

purchasingRouter.get('/receipts', async (req, res) => {
  const rows = await prisma.goodsReceipt.findMany({
    where: { restaurantId: tenant(req).restaurantId },
    orderBy: { grnNo: 'desc' },
    take: 100,
    include: receiptInclude,
  });
  res.json(rows.map(shapeReceipt));
});

/** Goods came in: the stock goes up, the price follows, and the order knows what is missing. */
purchasingRouter.post('/receipts', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = goodsReceiptSchema.parse(req.body);
  const orderId = input.orderId ?? null;
  const id = await prisma.$transaction(async (tx) => {
    const po = orderId ? await lockPurchase(tx, restaurantId, orderId) : null;
    if (po && po.status !== 'ORDERED' && po.status !== 'PARTIAL')
      throw conflict(`PO-${po.poNo} is already closed`, 'ORDER_CLOSED');
    if (!po && input.supplierId) await ownSupplier(tx, restaurantId, input.supplierId);

    const { data, total } = await buyLines(tx, restaurantId, input.lines);
    const grnNo = await nextNumber(tx, restaurantId, 'receipt');
    const receipt = await tx.goodsReceipt.create({
      data: {
        restaurantId,
        grnNo,
        orderId,
        supplierId: po?.supplierId ?? input.supplierId ?? null,
        billNo: input.billNo || null,
        note: input.note || null,
        totalPaisa: total,
        byId: userId,
      },
    });
    await tx.goodsLine.createMany({
      data: data.map((d, i) => {
        const { expiresOn } = input.lines[i];
        return { ...d, receiptId: receipt.id, expiresOn: expiresOn ? new Date(expiresOn) : null };
      }),
    });
    await moveStock(
      tx,
      restaurantId,
      userId,
      data.map((d) => ({
        ingredientId: d.ingredientId,
        kind: 'RECEIVE' as const,
        change: d.quantity,
        costPaisa: d.costPaisa,
        receiptId: receipt.id,
      })),
    );

    if (orderId) {
      const ordered = await tx.purchaseLine.findMany({ where: { orderId } });
      const came = await tx.goodsLine.groupBy({
        by: ['ingredientId'],
        where: { receipt: { orderId } },
        _sum: { quantity: true },
      });
      const complete = ordered.every(
        (o) =>
          Number(came.find((c) => c.ingredientId === o.ingredientId)?._sum.quantity ?? 0) >=
          Number(o.quantity),
      );
      await tx.purchaseOrder.update({
        where: { id: orderId },
        data: { status: complete ? 'RECEIVED' : 'PARTIAL' },
      });
    }
    return receipt.id;
  });
  const row = await prisma.goodsReceipt.findUniqueOrThrow({
    where: { id },
    include: receiptInclude,
  });
  res.status(201).json(shapeReceipt(row));
});

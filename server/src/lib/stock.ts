import {
  EXPIRY_WARN_DAYS,
  averageCost,
  daysUntil,
  fromMilli,
  lotsLeft,
  toMilli,
  valueOf,
  type Unit,
  type WasteReason,
} from '@dine/shared';
import type { ItemStatus, Prisma, StockKind } from '../generated/prisma/client.js';
import { today } from './dates.js';
import { badRequest, notFound } from './errors.js';
import { prisma } from './prisma.js';

/**
 * Stock (Days 24-25). Every change goes through moveStock, which writes the stock_movements
 * row and the ingredient's new stock together, so the two can never disagree.
 */
type Tx = Prisma.TransactionClient;

export interface Move {
  ingredientId: string;
  kind: StockKind;
  /** In g, ml or pieces; minus when it leaves. A count says what was counted instead. */
  change?: number;
  counted?: number;
  /** RECEIVE: what one unit cost this time. */
  costPaisa?: number;
  /** When a sale is taken back it is worth what it was sold at, not today's cost. */
  valuePaisa?: number;
  reason?: WasteReason | 'VOIDED';
  note?: string | null;
  orderItemId?: string;
  receiptId?: string;
  countId?: string;
}

const MAX_PAISA = 2_000_000_000; // about what an integer column holds: Rs 2 crore

export async function moveStock(tx: Tx, restaurantId: string, userId: string, moves: Move[]) {
  if (!moves.length) return;
  const ids = [...new Set(moves.map((m) => m.ingredientId))];
  // Always locked in the same order, so two orders going out at once wait instead of clashing.
  const rows = await tx.$queryRaw<
    { id: string; name: string; unit: Unit; stock: string; cost: number }[]
  >`
    SELECT id, name, unit::text AS unit, stock::text AS stock, cost_paisa AS cost
    FROM ingredients WHERE restaurant_id = ${restaurantId} AND id = ANY(${ids}::text[])
    ORDER BY id FOR UPDATE`;
  const now = new Map(rows.map((r) => [r.id, { ...r, milli: toMilli(Number(r.stock)) }]));
  if (now.size !== ids.length)
    throw notFound('One of the ingredients is no longer on the list', 'GONE');

  // The first count of something nobody counted or received before is its opening stock, not
  // a difference someone has to explain.
  const counted = moves.flatMap((m) => (m.counted === undefined ? [] : [m.ingredientId]));
  const known = new Set(
    counted.length
      ? (
          await tx.stockMovement.findMany({
            where: {
              ingredientId: { in: counted },
              kind: { in: ['OPENING', 'COUNT', 'RECEIVE'] },
            },
            distinct: ['ingredientId'],
            select: { ingredientId: true },
          })
        ).map((m) => m.ingredientId)
      : [],
  );

  const start = Date.now();
  const data = moves.map((m, i) => {
    const ing = now.get(m.ingredientId)!;
    const milli = m.counted !== undefined ? toMilli(m.counted) - ing.milli : toMilli(m.change ?? 0);
    let value = m.valuePaisa ?? valueOf(fromMilli(milli), ing.unit, m.costPaisa ?? ing.cost);
    if (Math.abs(value) > MAX_PAISA) {
      // Never stop a sale over this; anything typed by hand is surely a slip.
      if (m.kind !== 'SALE' && m.kind !== 'VOID')
        throw badRequest(
          `That is too much ${ing.name}. Check the amount and the price.`,
          'TOO_BIG',
        );
      value = Math.sign(value) * MAX_PAISA;
    }
    if (m.kind === 'RECEIVE' && m.costPaisa !== undefined)
      ing.cost = averageCost(
        { base: fromMilli(ing.milli), costPaisa: ing.cost },
        { base: fromMilli(milli), costPaisa: m.costPaisa },
      );
    ing.milli += milli;
    return {
      restaurantId,
      ingredientId: ing.id,
      kind: m.kind === 'COUNT' && !known.has(ing.id) ? ('OPENING' as const) : m.kind,
      quantity: fromMilli(milli),
      balance: fromMilli(ing.milli),
      valuePaisa: value,
      reason: m.reason ?? null,
      note: m.note || null,
      orderItemId: m.orderItemId ?? null,
      receiptId: m.receiptId ?? null,
      countId: m.countId ?? null,
      byId: userId,
      createdAt: new Date(start + i), // keeps the rows of one batch in order
    };
  });
  await tx.stockMovement.createMany({ data });
  const after = [...now.values()];
  await tx.$executeRaw`
    UPDATE ingredients AS i SET stock = v.stock, cost_paisa = v.cost, updated_at = now()
    FROM unnest(
      ${after.map((a) => a.id)}::text[],
      ${after.map((a) => String(fromMilli(a.milli)))}::numeric[],
      ${after.map((a) => a.cost)}::int[]
    ) AS v(id, stock, cost)
    WHERE i.id = v.id`;
}

/**
 * Takes the ingredients of these order lines off the stock: the dish's recipe (of its size),
 * or the recipes of every dish in a deal. Dishes without a recipe take nothing. Selling is
 * never refused for lack of stock: the food is real, so a stock below zero means a delivery
 * or a count was not entered.
 */
export async function sellStock(tx: Tx, restaurantId: string, userId: string, lineIds: string[]) {
  const lines = await tx.orderItem.findMany({
    where: { id: { in: lineIds }, restaurantId },
    select: { id: true, quantity: true, menuItemId: true, variantId: true, comboId: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const comboIds = lines.flatMap((l) => (l.comboId ? [l.comboId] : []));
  const parts = comboIds.length
    ? await tx.comboItem.findMany({ where: { comboId: { in: comboIds }, restaurantId } })
    : [];
  const dishesOf = (l: (typeof lines)[number]) =>
    l.comboId
      ? parts.filter((p) => p.comboId === l.comboId)
      : l.menuItemId
        ? [{ menuItemId: l.menuItemId, variantId: l.variantId, quantity: 1 }]
        : [];
  const dishIds = new Set(lines.flatMap((l) => dishesOf(l).map((d) => d.menuItemId)));
  const recipe = await tx.recipeLine.findMany({
    where: { restaurantId, menuItemId: { in: [...dishIds] } },
  });
  const moves = lines.flatMap((l) => {
    const used = new Map<string, number>();
    for (const d of dishesOf(l))
      for (const r of recipe)
        if (r.menuItemId === d.menuItemId && r.variantId === d.variantId)
          used.set(
            r.ingredientId,
            (used.get(r.ingredientId) ?? 0) + toMilli(Number(r.quantity)) * d.quantity * l.quantity,
          );
    return [...used].map(([ingredientId, milli]) => ({
      ingredientId,
      kind: 'SALE' as const,
      change: -fromMilli(milli),
      orderItemId: l.id,
    }));
  });
  await moveStock(tx, restaurantId, userId, moves);
}

/**
 * Takes sales back after a void. It reverses what was really taken off for the line, so a
 * recipe changed in between makes no difference. When the kitchen had already started, the
 * ingredients are gone all the same: the sale is taken back and the food is written to
 * wastage instead.
 */
export async function returnStock(
  tx: Tx,
  restaurantId: string,
  userId: string,
  voided: { id: string; quantity: number; of: number; status: ItemStatus }[],
  note: string,
) {
  const sums = await tx.stockMovement.groupBy({
    by: ['orderItemId', 'ingredientId'],
    where: {
      restaurantId,
      orderItemId: { in: voided.map((v) => v.id) },
      kind: { in: ['SALE', 'VOID'] },
    },
    _sum: { quantity: true, valuePaisa: true },
  });
  const moves = sums.flatMap((s): Move[] => {
    const line = voided.find((v) => v.id === s.orderItemId)!;
    const share = (total: number) => Math.round((-total * line.quantity) / line.of);
    const milli = share(toMilli(Number(s._sum.quantity ?? 0)));
    const valuePaisa = share(s._sum.valuePaisa ?? 0);
    if (milli <= 0) return [];
    const base = { ingredientId: s.ingredientId, orderItemId: line.id, note };
    const back: Move = { ...base, kind: 'VOID', change: fromMilli(milli), valuePaisa };
    const cooked = line.status !== 'PENDING' && line.status !== 'NEW';
    if (!cooked) return [back];
    return [
      back,
      {
        ...base,
        kind: 'WASTE',
        reason: 'VOIDED',
        change: -fromMilli(milli),
        valuePaisa: -valuePaisa,
      },
    ];
  });
  await moveStock(tx, restaurantId, userId, moves);
}

/** Dated deliveries that are still (partly) in the house and expire soon, or already have. */
export async function expiringLots(restaurantId: string) {
  const settings = await prisma.restaurantSettings.findUnique({ where: { restaurantId } });
  const date = today(settings?.timezone ?? 'Europe/London');
  const lines = await prisma.goodsLine.findMany({
    where: {
      restaurantId,
      clearedAt: null,
      expiresOn: { not: null },
      ingredient: { isActive: true, stock: { gt: 0 } },
    },
    include: {
      ingredient: { select: { name: true, unit: true, stock: true, costPaisa: true } },
      receipt: { select: { grnNo: true, supplier: { select: { name: true } } } },
    },
  });
  const lots = lines.map((line) => ({
    id: line.id,
    quantity: Number(line.quantity),
    expiresOn: line.expiresOn!.toISOString().slice(0, 10),
    line,
  }));
  return [...new Set(lines.map((l) => l.ingredientId))]
    .flatMap((id) => {
      const mine = lots.filter((l) => l.line.ingredientId === id);
      return lotsLeft(mine, Number(mine[0].line.ingredient.stock));
    })
    .map(({ line, left, expiresOn }) => ({
      id: line.id,
      ingredientId: line.ingredientId,
      name: line.ingredient.name,
      unit: line.ingredient.unit,
      left,
      valuePaisa: valueOf(left, line.ingredient.unit, line.ingredient.costPaisa),
      expiresOn,
      days: daysUntil(expiresOn, date),
      grnNo: line.receipt.grnNo,
      supplier: line.receipt.supplier?.name ?? null,
    }))
    .filter((l) => l.days <= EXPIRY_WARN_DAYS)
    .sort((a, b) => a.days - b.days || a.name.localeCompare(b.name));
}

import {
  findSpot,
  inside,
  layOut,
  rectsOverlap,
  tableSize,
  type PlanTable,
  type Rect,
} from '@dine/shared';
import { notFound } from './errors.js';
import type { Prisma } from './prisma.js';

type Tx = Prisma.TransactionClient;

/** One person at a time changes a floor's plan: locks the floor and reads it. */
export async function lockArea(tx: Tx, restaurantId: string, areaId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM floor_areas
    WHERE id = ${areaId} AND restaurant_id = ${restaurantId} FOR UPDATE`;
  if (!rows.length) throw notFound('That floor does not exist', 'AREA_NOT_FOUND');
  return tx.floorArea.findUniqueOrThrow({
    where: { id: areaId },
    include: {
      zones: true,
      tables: { where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] },
    },
  });
}

export const rectOf = (t: PlanTable): Rect | null =>
  t.posX === null || t.posY === null ? null : { x: t.posX, y: t.posY, ...tableSize(t) };

/**
 * Writes down a place for every table on a floor that has none, so that adding, removing or
 * dragging one table never moves another. `changedId` is a table that was just resized, turned or
 * brought back: if it no longer fits where it was, it goes to the closest free place. The plan
 * grows if it is full. Call it with the floor locked.
 */
export async function settle(tx: Tx, restaurantId: string, areaId: string, changedId?: string) {
  const area = await lockArea(tx, restaurantId, areaId);
  const plan = { w: area.planW, h: area.planH };
  const tables = area.tables.map((t) => {
    const rect = t.id === changedId ? rectOf(t) : null;
    if (!rect) return t;
    const others = area.tables.flatMap((o) => (o.id === t.id ? [] : (rectOf(o) ?? [])));
    if (inside(rect, plan) && !others.some((o) => rectsOverlap(o, rect))) return t;
    const spot = findSpot(rect, others, plan, rect);
    return { ...t, posX: spot.x, posY: spot.y };
  });
  const { placed, h } = layOut(tables, plan);
  for (const t of placed) {
    const was = area.tables.find((x) => x.id === t.id)!;
    if (was.posX !== t.x || was.posY !== t.y)
      await tx.diningTable.update({ where: { id: t.id }, data: { posX: t.x, posY: t.y } });
  }
  if (h > area.planH) await tx.floorArea.update({ where: { id: areaId }, data: { planH: h } });
}

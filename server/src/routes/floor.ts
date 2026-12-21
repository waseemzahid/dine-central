import {
  FLOOR_ROLES,
  areaSchema,
  bulkTablesSchema,
  findSpot,
  inside,
  layOut,
  layoutSchema,
  rectsOverlap,
  reorderSchema,
  tableSchema,
  updateAreaSchema,
  updateTableSchema,
  zoneSchema,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { conflict, notFound } from '../lib/errors.js';
import { lockArea, rectOf, settle } from '../lib/floor-plan.js';
import { floorMap, planOf } from '../lib/floor.js';
import { Prisma, prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { ON_TABLE } from '../lib/tables.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * The floor (Day 16): floors (Ground floor, Rooftop: "areas" in the code), the portions drawn on
 * them (Family hall, Smoking: "zones") and their tables.
 *
 *   GET  /api/floor                  the live map: each table's place, state, order and next booking
 *   GET  /api/floor/setup            the same plan for editing, hidden tables included
 *   PUT  /api/floor/areas/:id/layout what was dragged: tables and portions
 *   POST/PATCH/DELETE ...            floors, portions and tables (owner, manager)
 *
 * A table's state comes from what is on it, not from a stored flag: an order with a printed
 * bill → BILL_PRINTED, any other open order → OCCUPIED, a booking starting within the hour
 * (or up to half an hour late) → RESERVED, otherwise FREE.
 */
export const floorRouter = Router();
floorRouter.use(requireAuth);
const canEdit = requireRole(...FLOOR_ROLES);
const param = (req: Request, name: string) => String(req.params[name]);

floorRouter.get('/', async (req, res) => {
  res.json(await floorMap(tenant(req).restaurantId));
});

// ───────────────────────── Setup (owner, manager) ─────────────────────────

const setupTable = {
  id: true,
  label: true,
  capacity: true,
  isActive: true,
  areaId: true,
  shape: true,
  rotated: true,
  posX: true,
  posY: true,
} as const;

floorRouter.get('/setup', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const areas = await prisma.floorArea.findMany({
    where: { restaurantId },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: {
      zones: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] },
      tables: { orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }], select: setupTable },
    },
  });
  res.json(
    areas.map((a) => {
      const shown = a.tables.filter((t) => t.isActive);
      const hidden = a.tables.filter((t) => !t.isActive);
      return {
        ...planOf({ ...a, tables: shown }),
        tables: [
          ...layOut(shown, { w: a.planW, h: a.planH }).placed,
          ...hidden.map((t) => ({ ...t, x: 0, y: 0, w: 0, h: 0 })),
        ].map(({ posX: _x, posY: _y, ...t }) => t),
      };
    }),
  );
});

const changed = (restaurantId: string) => broadcast(restaurantId, 'floor:changed', {});

floorRouter.post('/areas', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { name } = areaSchema.parse(req.body);
  const last = await prisma.floorArea.aggregate({
    where: { restaurantId },
    _max: { sortOrder: true },
  });
  const area = await prisma.floorArea.create({
    data: { restaurantId, name, sortOrder: (last._max.sortOrder ?? -1) + 1 },
  });
  await changed(restaurantId);
  res.status(201).json(area);
});

floorRouter.patch('/areas/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = updateAreaSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    await settle(tx, restaurantId, id);
    const area = await lockArea(tx, restaurantId, id);
    const plan = { w: input.planW ?? area.planW, h: input.planH ?? area.planH };
    const out = area.tables.find((t) => !inside(rectOf(t)!, plan));
    if (out)
      throw conflict(`Table ${out.label} would be off the plan. Move it first`, 'PLAN_TOO_SMALL');
    const zone = area.zones.find(
      (z) => !inside({ x: z.posX, y: z.posY, w: z.width, h: z.height }, plan),
    );
    if (zone) throw conflict(`${zone.name} would be off the plan. Move it first`, 'PLAN_TOO_SMALL');
    await tx.floorArea.update({ where: { id }, data: input });
  });
  await changed(restaurantId);
  res.json({ id, ...input });
});

/**
 * Removes a floor. Tables still in use have to go first; tables that are only kept for old bills
 * move to another floor, hidden as they were.
 */
floorRouter.delete('/areas/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    const area = await lockArea(tx, restaurantId, id);
    if (area.tables.length)
      throw conflict('Move or remove the tables on this floor first', 'AREA_HAS_TABLES');
    if (await tx.diningTable.count({ where: { areaId: id } })) {
      const other = await tx.floorArea.findFirst({
        where: { restaurantId, id: { not: id } },
        orderBy: { sortOrder: 'asc' },
      });
      if (!other)
        throw conflict('Old bills still point at this floor. Rename it instead', 'AREA_HAS_TABLES');
      await tx.diningTable.updateMany({
        where: { areaId: id },
        data: { areaId: other.id, posX: null, posY: null },
      });
    }
    await tx.floorArea.delete({ where: { id } });
  });
  await changed(restaurantId);
  res.status(204).end();
});

/** Saves what was dragged on a floor. A table cannot be put on top of another. */
floorRouter.put('/areas/:id/layout', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = layoutSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    await settle(tx, restaurantId, id);
    const area = await lockArea(tx, restaurantId, id);
    const plan = { w: area.planW, h: area.planH };
    const moved = new Map(input.tables.map((t) => [t.id, t]));
    if (input.tables.some((m) => !area.tables.some((t) => t.id === m.id)))
      throw notFound('That table is no longer on this floor', 'TABLE_NOT_FOUND');
    const now = area.tables.map((t) => {
      const m = moved.get(t.id);
      return { id: t.id, label: t.label, ...rectOf(m ? { ...t, posX: m.x, posY: m.y } : t)! };
    });
    for (const t of now) {
      if (!moved.has(t.id)) continue;
      if (!inside(t, plan)) throw conflict(`${t.label} would be off the plan`, 'OFF_PLAN');
      const hit = now.find((o) => o.id !== t.id && rectsOverlap(o, t));
      if (hit) throw conflict(`${t.label} would stand on ${hit.label}`, 'TABLE_OVERLAP');
      await tx.diningTable.update({ where: { id: t.id }, data: { posX: t.x, posY: t.y } });
    }
    for (const z of input.zones) {
      if (!area.zones.some((x) => x.id === z.id))
        throw notFound('That portion is no longer on this floor', 'ZONE_NOT_FOUND');
      if (!inside(z, plan)) throw conflict('The portion would be off the plan', 'OFF_PLAN');
      await tx.floorZone.update({
        where: { id: z.id },
        data: { posX: z.x, posY: z.y, width: z.w, height: z.h },
      });
    }
  });
  await changed(restaurantId);
  res.status(204).end();
});

// ── Portions ──

floorRouter.post('/areas/:id/zones', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const areaId = param(req, 'id');
  const { name } = zoneSchema.parse(req.body);
  const zone = await prisma.$transaction(async (tx) => {
    const area = await lockArea(tx, restaurantId, areaId);
    const plan = { w: area.planW, h: area.planH };
    const size = { w: Math.min(10, plan.w), h: Math.min(6, plan.h) };
    const taken = area.zones.map((z) => ({ x: z.posX, y: z.posY, w: z.width, h: z.height }));
    // Beside the other portions if there is room; otherwise in the corner, to be dragged.
    const spot = findSpot(size, taken, plan, { x: 0, y: 0 });
    const at = inside({ ...spot, ...size }, plan) ? spot : { x: 0, y: 0 };
    return tx.floorZone.create({
      data: {
        restaurantId,
        areaId,
        name,
        posX: at.x,
        posY: at.y,
        width: size.w,
        height: size.h,
        sortOrder: Math.max(-1, ...area.zones.map((z) => z.sortOrder)) + 1,
      },
    });
  });
  await changed(restaurantId);
  res.status(201).json({ id: zone.id, name: zone.name });
});

floorRouter.patch('/zones/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const { name } = zoneSchema.parse(req.body);
  const { count } = await prisma.floorZone.updateMany({
    where: { id, restaurantId },
    data: { name },
  });
  if (!count) throw notFound('Portion not found');
  await changed(restaurantId);
  res.json({ id, name });
});

/** Only the name and the box go; the tables in it stay where they are. */
floorRouter.delete('/zones/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { count } = await prisma.floorZone.deleteMany({
    where: { id: param(req, 'id'), restaurantId },
  });
  if (!count) throw notFound('Portion not found');
  await changed(restaurantId);
  res.status(204).end();
});

/** New order of the areas (first to last). */
floorRouter.put('/areas/order', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { ids } = reorderSchema.parse(req.body);
  await prisma.$transaction(
    ids.map((id, sortOrder) =>
      prisma.floorArea.updateMany({ where: { id, restaurantId }, data: { sortOrder } }),
    ),
  );
  await changed(restaurantId);
  res.status(204).end();
});

/** New order of the tables in one area. */
floorRouter.put('/areas/:id/tables/order', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { ids } = reorderSchema.parse(req.body);
  await prisma.$transaction(
    ids.map((id, sortOrder) =>
      prisma.diningTable.updateMany({
        where: { id, restaurantId, areaId: param(req, 'id') },
        data: { sortOrder },
      }),
    ),
  );
  await changed(restaurantId);
  res.status(204).end();
});

// ── Tables ──

function labelTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
    throw conflict('Another table already has this name', 'TABLE_LABEL_TAKEN');
  throw err;
}

/** A table with guests on it, or that someone has booked, cannot be taken off the floor. */
async function assertRemovable(tx: Prisma.TransactionClient, id: string, label: string) {
  const busy = await tx.order.count({ where: { tableId: id, status: { in: ON_TABLE } } });
  if (busy) throw conflict('This table has an open order', 'TABLE_BUSY');
  const booked = await tx.reservation.count({
    where: {
      tableId: id,
      status: { in: ['PENDING', 'CONFIRMED'] },
      startsAt: { gte: new Date(Date.now() - 30 * 60_000) },
    },
  });
  if (booked)
    throw conflict(
      `${label} has ${booked} upcoming booking${booked === 1 ? '' : 's'}. Give them another table first`,
      'TABLE_BOOKED',
    );
}

/**
 * Whole floors of numbered tables at once (Day 37): "Hall, 10 tables of 4". A floor with that
 * name gets the tables added to it; numbers go on from the highest one ever used.
 */
floorRouter.post('/tables/bulk', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { floors } = bulkTablesSchema.parse(req.body);
  await prisma
    .$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM restaurants WHERE id = ${restaurantId} FOR UPDATE`;
        const areas = await tx.floorArea.findMany({ where: { restaurantId } });
        const labels = await tx.diningTable.findMany({
          where: { restaurantId },
          select: { label: true },
        });
        let n = Math.max(0, ...labels.map((l) => Number(/^T(\d{1,4})$/i.exec(l.label)?.[1] ?? 0)));
        let sort = Math.max(-1, ...areas.map((a) => a.sortOrder));
        for (const f of floors) {
          const area =
            areas.find((a) => a.name.toLowerCase() === f.name.toLowerCase()) ??
            (await tx.floorArea.create({
              data: { restaurantId, name: f.name, sortOrder: ++sort },
            }));
          const last = await tx.diningTable.aggregate({
            where: { restaurantId, areaId: area.id },
            _max: { sortOrder: true },
          });
          const from = (last._max.sortOrder ?? -1) + 1;
          await tx.diningTable.createMany({
            data: Array.from({ length: f.count }, (_, i) => ({
              restaurantId,
              areaId: area.id,
              label: `T${String(++n).padStart(2, '0')}`,
              capacity: f.capacity,
              shape: 'SQUARE' as const,
              sortOrder: from + i,
            })),
          });
          await settle(tx, restaurantId, area.id);
        }
      },
      { timeout: 20_000 },
    )
    .catch(labelTaken);
  await changed(restaurantId);
  res.status(201).json({ added: floors.reduce((a, f) => a + f.count, 0) });
});

/** Adds a table in the first free place. The name of a removed table brings that table back. */
floorRouter.post('/tables', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = tableSchema.parse(req.body);
  const table = await prisma
    .$transaction(async (tx) => {
      await settle(tx, restaurantId, input.areaId);
      const last = await tx.diningTable.aggregate({
        where: { restaurantId, areaId: input.areaId },
        _max: { sortOrder: true },
      });
      const data = {
        shape: 'SQUARE' as const,
        ...input,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
      };
      const hidden = await tx.diningTable.findFirst({
        where: { restaurantId, label: input.label, isActive: false },
      });
      const row = hidden
        ? await tx.diningTable.update({
            where: { id: hidden.id },
            data: { ...data, isActive: true, rotated: false, posX: null, posY: null },
          })
        : await tx.diningTable.create({ data: { restaurantId, ...data } });
      await settle(tx, restaurantId, input.areaId);
      return tx.diningTable.findUniqueOrThrow({ where: { id: row.id }, select: setupTable });
    })
    .catch(labelTaken);
  await changed(restaurantId);
  res.status(201).json(table);
});

floorRouter.patch('/tables/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = updateTableSchema.parse(req.body);
  const saved = await prisma
    .$transaction(async (tx) => {
      const table = await tx.diningTable.findFirst({ where: { id, restaurantId } });
      if (!table) throw notFound('Table not found');
      if (input.isActive === false) await assertRemovable(tx, id, table.label);
      // Everyone else on the floor it leaves keeps their place.
      await settle(tx, restaurantId, table.areaId);
      const moves = input.areaId !== undefined && input.areaId !== table.areaId;
      if (moves) await settle(tx, restaurantId, input.areaId!);
      await tx.diningTable.update({
        where: { id },
        data: { ...input, ...(moves && { posX: null, posY: null }) },
      });
      await settle(tx, restaurantId, input.areaId ?? table.areaId, id);
      return tx.diningTable.findUniqueOrThrow({ where: { id }, select: setupTable });
    })
    .catch(labelTaken);
  await changed(restaurantId);
  res.json(saved);
});

/**
 * Removes a table. One that was never used is deleted; one with past orders or bookings is
 * only hidden (isActive false), so old bills still say where the guests sat.
 */
floorRouter.delete('/tables/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const hidden = await prisma.$transaction(async (tx) => {
    const table = await tx.diningTable.findFirst({
      where: { id, restaurantId },
      include: { _count: { select: { orders: true, reservations: true } } },
    });
    if (!table) throw notFound('Table not found');
    await assertRemovable(tx, id, table.label);
    await settle(tx, restaurantId, table.areaId);
    const used = table._count.orders + table._count.reservations > 0;
    if (used) await tx.diningTable.update({ where: { id }, data: { isActive: false } });
    else await tx.diningTable.delete({ where: { id } });
    return used;
  });
  await changed(restaurantId);
  if (hidden) res.json({ id, hidden: true });
  else res.status(204).end();
});

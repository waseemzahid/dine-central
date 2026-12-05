import {
  FLOOR_ROLES,
  RESERVED_BEFORE_MIN,
  RESERVED_GRACE_MIN,
  areaSchema,
  reorderSchema,
  tableSchema,
  updateTableSchema,
  type TableState,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { conflict, notFound } from '../lib/errors.js';
import { Prisma, prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { ON_TABLE } from '../lib/tables.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * The floor (Day 16): areas (Hall, Rooftop) and their tables.
 *
 *   GET  /api/floor          the live map: each table's state, its order and its next booking
 *   GET  /api/floor/setup    every area and table, inactive ones included (back office)
 *   POST/PATCH/DELETE ...    areas and tables (owner, manager)
 *
 * A table's state comes from what is on it, not from a stored flag: an order with a printed
 * bill → BILL_PRINTED, any other open order → OCCUPIED, a booking starting within the hour
 * (or up to half an hour late) → RESERVED, otherwise FREE.
 */
export const floorRouter = Router();
floorRouter.use(requireAuth);
const canEdit = requireRole(...FLOOR_ROLES);
const param = (req: Request, name: string) => String(req.params[name]);
const MIN = 60 * 1000;

floorRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const now = Date.now();
  const [areas, orders, bookings] = await Promise.all([
    prisma.floorArea.findMany({
      where: { restaurantId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        tables: {
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
          select: { id: true, label: true, capacity: true },
        },
      },
    }),
    prisma.order.findMany({
      where: { restaurantId, tableId: { not: null }, status: { in: ON_TABLE } },
      select: {
        id: true,
        orderNo: true,
        status: true,
        tableId: true,
        guests: true,
        createdAt: true,
        customerName: true,
        createdBy: { select: { name: true } },
        items: { where: { status: 'READY' }, select: { id: true } },
        invoices: { where: { status: 'ISSUED' }, select: { total: true }, take: 1 },
        reservation: { select: { guestName: true } },
      },
    }),
    prisma.reservation.findMany({
      where: {
        restaurantId,
        tableId: { not: null },
        status: { in: ['PENDING', 'CONFIRMED'] },
        startsAt: {
          gte: new Date(now - RESERVED_GRACE_MIN * MIN),
          lte: new Date(now + RESERVED_BEFORE_MIN * MIN),
        },
      },
      orderBy: { startsAt: 'asc' },
      select: {
        id: true,
        code: true,
        tableId: true,
        guestName: true,
        partySize: true,
        startsAt: true,
        status: true,
        notes: true,
      },
    }),
  ]);
  const orderOn = new Map(orders.map((o) => [o.tableId, o]));
  const bookingFor = new Map<string | null, (typeof bookings)[number]>();
  for (const b of bookings) if (!bookingFor.has(b.tableId)) bookingFor.set(b.tableId, b);

  res.json(
    areas.map(({ restaurantId: _r, ...a }) => ({
      ...a,
      tables: a.tables.map((t) => {
        const o = orderOn.get(t.id);
        const r = bookingFor.get(t.id);
        const state: TableState = o
          ? o.status === 'BILLED'
            ? 'BILL_PRINTED'
            : 'OCCUPIED'
          : r
            ? 'RESERVED'
            : 'FREE';
        return {
          ...t,
          state,
          // Kept for older screens that read the stored flag's name.
          status: state,
          order: o
            ? {
                id: o.id,
                orderNo: o.orderNo,
                status: o.status,
                guests: o.guests,
                since: o.createdAt,
                waiter: o.createdBy.name,
                guestName: o.reservation?.guestName ?? o.customerName,
                readyCount: o.items.length,
                billTotal: o.invoices[0]?.total ?? null,
              }
            : null,
          reservation: r
            ? {
                id: r.id,
                code: r.code,
                guestName: r.guestName,
                partySize: r.partySize,
                startsAt: r.startsAt,
                status: r.status,
                notes: r.notes,
              }
            : null,
        };
      }),
    })),
  );
});

// ───────────────────────── Setup (owner, manager) ─────────────────────────

floorRouter.get('/setup', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const areas = await prisma.floorArea.findMany({
    where: { restaurantId },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: {
      tables: {
        orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
        select: { id: true, label: true, capacity: true, isActive: true, areaId: true },
      },
    },
  });
  res.json(areas.map(({ restaurantId: _r, ...a }) => a));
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
  const { name } = areaSchema.parse(req.body);
  const { count } = await prisma.floorArea.updateMany({
    where: { id: param(req, 'id'), restaurantId },
    data: { name },
  });
  if (!count) throw notFound('Area not found');
  await changed(restaurantId);
  res.json({ id: param(req, 'id'), name });
});

floorRouter.delete('/areas/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const area = await prisma.floorArea.findFirst({
    where: { id, restaurantId },
    include: { _count: { select: { tables: true } } },
  });
  if (!area) throw notFound('Area not found');
  if (area._count.tables)
    throw conflict('Move or remove the tables in this area first', 'AREA_HAS_TABLES');
  await prisma.floorArea.delete({ where: { id } });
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

async function ownArea(restaurantId: string, areaId: string) {
  const area = await prisma.floorArea.findFirst({ where: { id: areaId, restaurantId } });
  if (!area) throw notFound('That area does not exist', 'AREA_NOT_FOUND');
}

function labelTaken(err: unknown): never {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
    throw conflict('Another table already has this name', 'TABLE_LABEL_TAKEN');
  throw err;
}

floorRouter.post('/tables', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = tableSchema.parse(req.body);
  await ownArea(restaurantId, input.areaId);
  const last = await prisma.diningTable.aggregate({
    where: { restaurantId, areaId: input.areaId },
    _max: { sortOrder: true },
  });
  const table = await prisma.diningTable
    .create({
      data: { restaurantId, ...input, sortOrder: (last._max.sortOrder ?? -1) + 1 },
      select: { id: true, label: true, capacity: true, isActive: true, areaId: true },
    })
    .catch(labelTaken);
  await changed(restaurantId);
  res.status(201).json(table);
});

floorRouter.patch('/tables/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = updateTableSchema.parse(req.body);
  const table = await prisma.diningTable.findFirst({ where: { id, restaurantId } });
  if (!table) throw notFound('Table not found');
  if (input.areaId) await ownArea(restaurantId, input.areaId);
  if (input.isActive === false) {
    const busy = await prisma.order.count({ where: { tableId: id, status: { in: ON_TABLE } } });
    if (busy) throw conflict('This table has an open order', 'TABLE_BUSY');
  }
  const saved = await prisma.diningTable
    .update({
      where: { id },
      data: input,
      select: { id: true, label: true, capacity: true, isActive: true, areaId: true },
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
  const table = await prisma.diningTable.findFirst({
    where: { id, restaurantId },
    include: { _count: { select: { orders: true, reservations: true } } },
  });
  if (!table) throw notFound('Table not found');
  const busy = await prisma.order.count({ where: { tableId: id, status: { in: ON_TABLE } } });
  if (busy) throw conflict('This table has an open order', 'TABLE_BUSY');
  if (table._count.orders || table._count.reservations) {
    await prisma.diningTable.update({ where: { id }, data: { isActive: false } });
    await changed(restaurantId);
    res.json({ id, hidden: true });
    return;
  }
  await prisma.diningTable.delete({ where: { id } });
  await changed(restaurantId);
  res.status(204).end();
});

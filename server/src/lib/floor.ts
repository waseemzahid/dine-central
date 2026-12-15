import {
  layOut,
  RESERVED_BEFORE_MIN,
  RESERVED_GRACE_MIN,
  type PlanTable,
  type TableState,
} from '@dine/shared';
import { prisma } from './prisma.js';
import { ON_TABLE } from './tables.js';

const MIN = 60 * 1000;

/** A floor's drawing: its size (tall enough for every table) and its portions. */
export function planOf(a: {
  id: string;
  name: string;
  sortOrder: number;
  planW: number;
  planH: number;
  zones: { id: string; name: string; posX: number; posY: number; width: number; height: number }[];
  tables: readonly PlanTable[];
}) {
  return {
    id: a.id,
    name: a.name,
    sortOrder: a.sortOrder,
    planW: a.planW,
    planH: layOut(a.tables, { w: a.planW, h: a.planH }).h,
    zones: a.zones.map((z) => ({
      id: z.id,
      name: z.name,
      x: z.posX,
      y: z.posY,
      w: z.width,
      h: z.height,
    })),
  };
}

/** The live map: each table's state, its order and its next booking. See routes/floor.ts. */
export async function floorMap(restaurantId: string) {
  const now = Date.now();
  const [areas, orders, bookings] = await Promise.all([
    prisma.floorArea.findMany({
      where: { restaurantId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        zones: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] },
        tables: {
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
          select: {
            id: true,
            label: true,
            capacity: true,
            shape: true,
            rotated: true,
            posX: true,
            posY: true,
          },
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

  return areas.map((a) => ({
    ...planOf(a),
    tables: layOut(a.tables, { w: a.planW, h: a.planH }).placed.map(({ posX, posY, ...t }) => {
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
  }));
}

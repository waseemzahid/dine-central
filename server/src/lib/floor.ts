import { RESERVED_BEFORE_MIN, RESERVED_GRACE_MIN, type TableState } from '@dine/shared';
import { prisma } from './prisma.js';
import { ON_TABLE } from './tables.js';

const MIN = 60 * 1000;

/** The live map: each table's state, its order and its next booking. See routes/floor.ts. */
export async function floorMap(restaurantId: string) {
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

  return areas.map(({ restaurantId: _r, ...a }) => ({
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
  }));
}

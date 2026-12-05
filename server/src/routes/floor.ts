import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Floor plan for the till's table picker, with the open order on each table (if any).
 * Editing tables comes with the floor screens.
 */
export const floorRouter = Router();
floorRouter.use(requireAuth);

floorRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const [areas, open] = await Promise.all([
    prisma.floorArea.findMany({
      where: { restaurantId },
      orderBy: { sortOrder: 'asc' },
      include: {
        tables: {
          where: { isActive: true },
          orderBy: { sortOrder: 'asc' },
          select: { id: true, label: true, capacity: true, status: true },
        },
      },
    }),
    prisma.order.findMany({
      where: { restaurantId, tableId: { not: null }, status: { in: ['OPEN', 'HELD', 'BILLED'] } },
      select: {
        id: true,
        orderNo: true,
        status: true,
        tableId: true,
        guests: true,
        createdAt: true,
        createdBy: { select: { name: true } },
        items: { where: { status: 'READY' }, select: { id: true } },
      },
    }),
  ]);
  const byTable = new Map(open.map((o) => [o.tableId, o]));
  res.json(
    areas.map(({ restaurantId: _r, ...a }) => ({
      ...a,
      tables: a.tables.map((t) => {
        const o = byTable.get(t.id);
        return {
          ...t,
          order: o
            ? {
                id: o.id,
                orderNo: o.orderNo,
                status: o.status,
                guests: o.guests,
                since: o.createdAt,
                waiter: o.createdBy.name,
                readyCount: o.items.length,
              }
            : null,
        };
      }),
    })),
  );
});

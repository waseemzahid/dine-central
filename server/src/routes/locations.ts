import { MAX_LOCATIONS } from '@dine/shared';
import { Router } from 'express';
import { z } from 'zod';
import { dayRange, timezoneOf, today } from '../lib/dates.js';
import { forbidden } from '../lib/errors.js';
import { addLocation, locationsOf, rootOf } from '../lib/locations.js';
import { prisma } from '../lib/prisma.js';
import { billSummary } from '../lib/shift-report.js';
import { accessFor } from '../lib/subscription.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Multi-location (Premium, up to 3).
 *
 *   GET  /api/locations            the group's locations and whether more can be added
 *   GET  /api/locations/overview   today's sales, bills, guests and open orders per location
 *   POST /api/locations            opens another location (the first location's owner only)
 */
export const locationsRouter = Router();
locationsRouter.use(requireAuth, requireRole('OWNER', 'MANAGER'));

const createSchema = z
  .object({
    name: z.string().trim().min(2, 'Give the location a name').max(80),
    city: z.string().trim().max(80).nullish(),
    address: z.string().trim().max(200).nullish(),
    phone: z.string().trim().max(30).nullish(),
    copyMenu: z.boolean().default(true),
  })
  .strict();

/** Only the owner of the first location runs the group; anyone else sees their own location. */
async function group(req: Parameters<typeof tenant>[0]) {
  const { restaurantId, userId, role } = tenant(req);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const rootId = await rootOf(restaurantId);
  const owner = role === 'OWNER' && user.restaurantId === rootId;
  const all = await locationsOf(rootId);
  return {
    restaurantId,
    rootId,
    owner,
    list: owner ? all : all.filter((l) => l.id === restaurantId),
  };
}

locationsRouter.get('/', async (req, res) => {
  const g = await group(req);
  const access = await accessFor(g.rootId);
  const allowed = access.features.includes('multiLocation');
  res.json({
    current: g.restaurantId,
    canManage: g.owner,
    allowed,
    max: MAX_LOCATIONS,
    canAdd: g.owner && allowed && g.list.length < MAX_LOCATIONS,
    locations: g.list.map((l) => ({ ...l, isFirst: l.parentId === null })),
  });
});

locationsRouter.get('/overview', async (req, res) => {
  const g = await group(req);
  const rows = await Promise.all(
    g.list.map(async (l) => {
      const tz = await timezoneOf(l.id);
      const range = dayRange(today(tz), tz);
      const [s, tables] = await Promise.all([
        billSummary(l.id, range),
        prisma.order.count({
          where: {
            restaurantId: l.id,
            type: 'DINE_IN',
            status: { in: ['OPEN', 'BILLED', 'HELD'] },
          },
        }),
      ]);
      return {
        id: l.id,
        name: l.name,
        city: l.city,
        isFirst: l.parentId === null,
        sales: s.total,
        bills: s.bills,
        guests: s.guests,
        openOrders: s.openOrders,
        busyTables: tables,
      };
    }),
  );
  const sum = (k: 'sales' | 'bills' | 'guests' | 'openOrders' | 'busyTables') =>
    rows.reduce((t, r) => t + (r[k] ?? 0), 0);
  res.json({
    locations: rows,
    total: {
      sales: sum('sales'),
      bills: sum('bills'),
      guests: sum('guests'),
      openOrders: sum('openOrders'),
      busyTables: sum('busyTables'),
    },
  });
});

locationsRouter.post('/', requireRole('OWNER'), async (req, res) => {
  const g = await group(req);
  if (!g.owner) throw forbidden('Only the owner of the first location can add locations');
  const access = await accessFor(g.rootId);
  if (!access.features.includes('multiLocation'))
    throw forbidden('More locations come with the Premium plan', 'FEATURE_LOCKED');
  const input = createSchema.parse(req.body);
  const loc = await addLocation({ rootId: g.rootId, ...input });
  res.status(201).json({ id: loc.id, name: loc.name, slug: loc.slug });
});

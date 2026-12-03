import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Live updates for screens that cannot keep a socket open (the API on Vercel).
 *
 *   GET /api/events            -> { cursor, events: [] }   where to start from
 *   GET /api/events?after=42   -> { cursor, events }       everything newer than 42, oldest first
 *
 * Events are the same ones Socket.IO sends (see lib/realtime.ts), only for the caller's restaurant.
 */
export const eventsRouter = Router();
eventsRouter.use(requireAuth);

const querySchema = z.object({ after: z.coerce.number().int().min(0).optional() });
const PAGE = 200;

eventsRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { after } = querySchema.parse(req.query);
  res.set('Cache-Control', 'no-store');

  if (after === undefined) {
    const last = await prisma.realtimeEvent.findFirst({
      where: { restaurantId },
      orderBy: { id: 'desc' },
      select: { id: true },
    });
    res.json({ cursor: last?.id ?? 0, events: [] });
    return;
  }

  const rows = await prisma.realtimeEvent.findMany({
    where: { restaurantId, id: { gt: after } },
    orderBy: { id: 'asc' },
    take: PAGE,
    select: { id: true, event: true, payload: true },
  });
  res.json({
    cursor: rows.at(-1)?.id ?? after,
    events: rows,
    more: rows.length === PAGE,
  });
});

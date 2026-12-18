import { Router } from 'express';
import { z } from 'zod';
import { maybeRun } from '../lib/message-jobs.js';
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
  // On Vercel nothing runs between requests: the tills' polls send due WhatsApp reminders
  // (Day 34), once a minute per restaurant at most. A failure never breaks live updates.
  if (process.env.VERCEL) await maybeRun(restaurantId).catch((e: unknown) => console.error(e));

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

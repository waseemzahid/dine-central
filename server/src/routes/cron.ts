import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { env } from '../env.js';
import { fillSummaries } from '../lib/daily.js';
import { notFound } from '../lib/errors.js';
import { sha256 } from '../lib/tokens.js';

/**
 * The nightly job (Day 29). On Vercel the schedule in vercel.json calls it with CRON_SECRET; a
 * server that stays up runs the same function by itself (src/index.ts).
 */
export const cronRouter = Router();

cronRouter.get('/daily-summaries', async (req, res) => {
  const sent = Buffer.from(sha256(req.headers.authorization ?? ''));
  const wanted = Buffer.from(sha256(`Bearer ${env.CRON_SECRET}`));
  // Without the secret it does not let on that it exists.
  if (!env.CRON_SECRET || !timingSafeEqual(sent, wanted)) throw notFound();
  res.json(await fillSummaries());
});

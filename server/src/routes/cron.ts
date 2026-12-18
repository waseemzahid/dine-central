import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { env } from '../env.js';
import { fillSummaries } from '../lib/daily.js';
import { runMessages } from '../lib/message-jobs.js';
import { notFound } from '../lib/errors.js';
import { sha256 } from '../lib/tokens.js';

/**
 * The nightly job (Day 29). On Vercel the schedule in vercel.json calls it with CRON_SECRET; a
 * server that stays up runs the same function by itself (src/index.ts).
 */
export const cronRouter = Router();

function checkSecret(authorization: string | undefined) {
  const sent = Buffer.from(sha256(authorization ?? ''));
  const wanted = Buffer.from(sha256(`Bearer ${env.CRON_SECRET}`));
  // Without the secret it does not let on that it exists.
  if (!env.CRON_SECRET || !timingSafeEqual(sent, wanted)) throw notFound();
}

cronRouter.get('/daily-summaries', async (req, res) => {
  checkSecret(req.headers.authorization);
  res.json(await fillSummaries());
});

/**
 * WhatsApp automations (Day 34): due reminders, feedback, campaigns, and the daily birthday and
 * win-back sweep. Vercel's cron calls it daily; an outside scheduler (cron-job.org, UptimeRobot)
 * calling it every few minutes keeps reminders on time when no till is open.
 */
cronRouter.get('/messages', async (req, res) => {
  checkSecret(req.headers.authorization);
  res.json(await runMessages());
});

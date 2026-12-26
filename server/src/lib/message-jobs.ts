import { randomBytes } from 'node:crypto';
import {
  AT_RISK_DAYS,
  guestTags,
  tierFor,
  type Segment,
  type TemplateKind,
  type Tier,
} from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { today } from './dates.js';
import { guestStatsSql } from './guests.js';
import { prisma } from './prisma.js';
import { bookingValues, publicUrl, restaurantValues, sendMessage } from './whatsapp.js';

/**
 * Automatic messages (Day 34). The plan named BullMQ, which needs a Redis server that keeps
 * running; the API runs as a Vercel function, so the queue is a table instead. Jobs are claimed
 * with FOR UPDATE SKIP LOCKED, so two runners never send the same message, and every job
 * checks again at its time whether it still should go out (a cancelled or moved booking).
 *
 * Who runs the queue:
 *  - a server that stays up: a timer in src/index.ts, every 30 seconds;
 *  - on Vercel: the tills' live-update polls (once a minute per restaurant, see `maybeRun`),
 *    GET /api/cron/messages from any outside scheduler, and the daily Vercel cron.
 */

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
const MIN = 60_000;
const HOUR = 60 * MIN;
const MAX_ATTEMPTS = 3;

// ───────────────────────── Queueing ─────────────────────────

async function queue(
  db: Db,
  jobs: {
    restaurantId: string;
    kind: TemplateKind;
    runAt: Date;
    dedupeKey: string;
    reservationId?: string;
    guestId?: string;
    orderId?: string;
    campaignId?: string;
  }[],
) {
  if (jobs.length === 0) return 0;
  const { count } = await db.messageJob.createMany({ data: jobs, skipDuplicates: true });
  return count;
}

/**
 * The 24-hour and 2-hour reminders for a booking. The booking's time is part of each job's key:
 * moving a booking queues new reminders, and the old ones see the change and stand down.
 */
export async function queueReminders(
  db: Db,
  restaurantId: string,
  b: { id: string; startsAt: Date; guestPhone: string | null; source: string; status: string },
  now = new Date(),
) {
  if (!b.guestPhone || b.source === 'WALK_IN' || !['PENDING', 'CONFIRMED'].includes(b.status))
    return 0;
  const s = await db.restaurantSettings.findUnique({ where: { restaurantId } });
  const at = b.startsAt.getTime();
  const jobs = [];
  if (s?.remind24h !== false && at - 24 * HOUR > now.getTime())
    jobs.push({
      restaurantId,
      kind: 'REMINDER_24H' as const,
      runAt: new Date(at - 24 * HOUR),
      dedupeKey: `r24:${b.id}:${at}`,
      reservationId: b.id,
    });
  if (s?.remind2h !== false && at - 2 * HOUR > now.getTime())
    jobs.push({
      restaurantId,
      kind: 'REMINDER_2H' as const,
      runAt: new Date(at - 2 * HOUR),
      dedupeKey: `r2:${b.id}:${at}`,
      reservationId: b.id,
    });
  return queue(db, jobs);
}

/** After a paid bill: ask how it was, a little later (called from `settle`). */
export async function queueFeedback(
  tx: Tx,
  restaurantId: string,
  order: { id: string; guestId: string | null },
  now = new Date(),
) {
  if (!order.guestId) return;
  const s = await tx.restaurantSettings.findUnique({ where: { restaurantId } });
  if (!s?.feedbackEnabled) return;
  await queue(tx, [
    {
      restaurantId,
      kind: 'FEEDBACK',
      runAt: new Date(now.getTime() + s.feedbackDelayMin * MIN),
      dedupeKey: `fb:${order.id}`,
      orderId: order.id,
      guestId: order.guestId,
    },
  ]);
}

// ───────────────────────── Audiences (campaigns) ─────────────────────────

/** Guests a campaign reaches: they have a number and have not said stop. */
export async function audience(
  restaurantId: string,
  segment: Segment,
  tier: Tier | null,
  now = Date.now(),
) {
  const [guests, stats, s] = await Promise.all([
    prisma.guest.findMany({
      where: { restaurantId, marketingOptOut: false },
      select: { id: true, phone: true, isVip: true, loyaltyJoinedAt: true, lifetimePoints: true },
    }),
    prisma.$queryRaw<{ guest_id: string; visits: number; last_visit: Date }[]>(
      guestStatsSql(restaurantId),
    ),
    prisma.restaurantSettings.findUnique({ where: { restaurantId } }),
  ]);
  const statOf = new Map(stats.map((x) => [x.guest_id, x]));
  const thresholds = {
    silverAt: s?.silverAt ?? 500,
    goldAt: s?.goldAt ?? 2000,
    platinumAt: s?.platinumAt ?? 5000,
  };
  return guests.filter((g) => {
    const st = statOf.get(g.id);
    const tags = guestTags(
      { isVip: g.isVip, visits: st?.visits ?? 0, lastVisitAt: st?.last_visit ?? null },
      now,
    );
    switch (segment) {
      case 'ALL':
        return true;
      case 'MEMBERS':
        return !!g.loyaltyJoinedAt;
      case 'VIP':
        return g.isVip;
      case 'REGULAR':
      case 'NEW':
      case 'AT_RISK':
        return tags.includes(segment);
      case 'TIER':
        return !!g.loyaltyJoinedAt && tierFor(g.lifetimePoints, thresholds) === tier;
    }
  });
}

/** Campaigns whose time has come get one job per guest. */
async function launchCampaigns(now: Date, restaurantId?: string) {
  const due = await prisma.campaign.findMany({
    where: {
      status: 'SCHEDULED',
      scheduledAt: { lte: now },
      ...(restaurantId && { restaurantId }),
    },
    take: 5,
  });
  for (const c of due) {
    // Only one runner launches it.
    const { count } = await prisma.campaign.updateMany({
      where: { id: c.id, status: 'SCHEDULED' },
      data: { status: 'SENDING' },
    });
    if (!count) continue;
    const guests = await audience(c.restaurantId, c.segment as Segment, c.tier as Tier | null);
    await queue(
      prisma,
      guests.map((g) => ({
        restaurantId: c.restaurantId,
        kind: 'CUSTOM' as const,
        runAt: now,
        dedupeKey: `cp:${c.id}:${g.id}`,
        guestId: g.id,
        campaignId: c.id,
      })),
    );
    await prisma.campaign.update({ where: { id: c.id }, data: { audience: guests.length } });
    if (guests.length === 0)
      await prisma.campaign.update({
        where: { id: c.id },
        data: { status: 'SENT', finishedAt: now },
      });
  }
}

// ───────────────────────── Daily: birthdays and win-back ─────────────────────────

/**
 * Once a day per restaurant (in its own time zone): birthday wishes for today's birthdays and a
 * "we miss you" to guests who just became at risk. Each guest gets the birthday message once a
 * year and the win-back once per absence.
 */
export async function dailySweep(restaurantId: string, now = new Date()) {
  const s = await prisma.restaurantSettings.findUnique({ where: { restaurantId } });
  if (!s) return { birthdays: 0, winBack: 0 };
  const day = today(s.timezone, now);
  const claimed = await prisma.restaurantSettings.updateMany({
    where: { restaurantId, OR: [{ sweptOn: null }, { sweptOn: { not: day } }] },
    data: { sweptOn: day },
  });
  if (!claimed.count) return { birthdays: 0, winBack: 0 };

  let birthdays = 0;
  if (s.birthdayEnabled) {
    const born = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM guests
      WHERE restaurant_id = ${restaurantId} AND marketing_opt_out = false
        AND birthday IS NOT NULL AND to_char(birthday, 'MM-DD') = ${day.slice(5)}`;
    birthdays = await queue(
      prisma,
      born.map((g) => ({
        restaurantId,
        kind: 'BIRTHDAY' as const,
        runAt: now,
        dedupeKey: `bd:${g.id}:${day.slice(0, 4)}`,
        guestId: g.id,
      })),
    );
  }

  let winBack = 0;
  if (s.winBackEnabled) {
    // Away longer than the at-risk line, but not so long ago that a message would surprise.
    const lapsed = await prisma.$queryRaw<{ guest_id: string; last_visit: Date }[]>`
      SELECT s.guest_id, s.last_visit FROM (${guestStatsSql(restaurantId)}) s
      JOIN guests g ON g.id = s.guest_id AND g.marketing_opt_out = false
      WHERE s.last_visit < ${new Date(now.getTime() - AT_RISK_DAYS * 24 * HOUR)}
        AND s.last_visit > ${new Date(now.getTime() - 180 * 24 * HOUR)}
      LIMIT 500`;
    winBack = await queue(
      prisma,
      lapsed.map((g) => ({
        restaurantId,
        kind: 'WIN_BACK' as const,
        runAt: now,
        dedupeKey: `wb:${g.guest_id}:${g.last_visit.toISOString().slice(0, 10)}`,
        guestId: g.guest_id,
      })),
    );
  }
  return { birthdays, winBack };
}

// ───────────────────────── Running ─────────────────────────

interface JobRow {
  id: string;
  restaurant_id: string;
  kind: TemplateKind;
  attempts: number;
  dedupe_key: string;
  reservation_id: string | null;
  guest_id: string | null;
  order_id: string | null;
  campaign_id: string | null;
}

type Outcome = { status: 'DONE' | 'SKIPPED' | 'FAILED'; error?: string | null };

const fromLog = (log: { status: string; error: string | null } | null): Outcome =>
  !log
    ? { status: 'SKIPPED', error: 'Nothing to send' }
    : log.status === 'SKIPPED'
      ? { status: 'SKIPPED', error: log.error }
      : log.status === 'FAILED'
        ? { status: 'FAILED', error: log.error }
        : { status: 'DONE' };

async function runJob(job: JobRow, now: Date): Promise<Outcome> {
  const restaurantId = job.restaurant_id;
  const r = await restaurantValues(restaurantId);

  if (job.kind === 'REMINDER_24H' || job.kind === 'REMINDER_2H') {
    const b = await prisma.reservation.findFirst({ where: { id: job.reservation_id ?? '' } });
    if (!b) return { status: 'SKIPPED', error: 'The booking is gone' };
    if (!['PENDING', 'CONFIRMED'].includes(b.status))
      return { status: 'SKIPPED', error: `The booking is ${b.status.toLowerCase()}` };
    if (!job.dedupe_key.endsWith(`:${b.startsAt.getTime()}`))
      return { status: 'SKIPPED', error: 'The booking moved to another time' };
    const left = b.startsAt.getTime() - now.getTime();
    // A reminder that comes too late only confuses: the day-before one is dropped once the
    // 2-hour one is due, and the 2-hour one under 30 minutes before.
    if (left < (job.kind === 'REMINDER_24H' ? 3 * HOUR : 30 * MIN))
      return { status: 'SKIPPED', error: 'Too close to the booking' };
    if (!b.guestPhone) return { status: 'SKIPPED', error: 'The booking has no phone number' };
    return fromLog(
      await sendMessage({
        restaurantId,
        kind: job.kind,
        phone: b.guestPhone,
        values: bookingValues(b, r),
        guestId: b.guestId,
        reservationId: b.id,
      }),
    );
  }

  const g = await prisma.guest.findFirst({ where: { id: job.guest_id ?? '', restaurantId } });
  if (!g) return { status: 'SKIPPED', error: 'The guest is gone' };
  const values: Record<string, string> = {
    name: g.name?.split(' ')[0] || 'there',
    restaurant: r.name,
    points: String(g.points),
  };
  if (g.cardToken) values.link = `${publicUrl()}/c/${g.cardToken}`;

  if (job.kind === 'FEEDBACK') {
    const order = job.order_id
      ? await prisma.order.findFirst({ where: { id: job.order_id }, select: { id: true } })
      : null;
    if (!order) return { status: 'SKIPPED', error: 'The order is gone' };
    const fb = await prisma.feedback.upsert({
      where: { orderId: order.id },
      create: {
        restaurantId,
        orderId: order.id,
        guestId: g.id,
        token: randomBytes(15).toString('base64url'),
      },
      update: {},
    });
    values.link = `${publicUrl()}/f/${fb.token}`;
  }

  const campaign = job.campaign_id
    ? await prisma.campaign.findFirst({
        where: { id: job.campaign_id },
        select: { templateId: true, status: true },
      })
    : null;
  if (job.kind === 'CUSTOM' && campaign?.status !== 'SENDING')
    return { status: 'SKIPPED', error: 'The campaign was stopped' };

  const log = await sendMessage({
    restaurantId,
    kind: job.kind,
    templateId: campaign?.templateId,
    phone: g.phone,
    values,
    guestId: g.id,
    campaignId: job.campaign_id,
  });
  return fromLog(log);
}

async function finishCampaign(campaignId: string, outcome: Outcome, final: boolean) {
  if (!final) return;
  const field =
    outcome.status === 'DONE' ? 'sent' : outcome.status === 'FAILED' ? 'failed' : 'skipped';
  await prisma.campaign.update({ where: { id: campaignId }, data: { [field]: { increment: 1 } } });
  const left = await prisma.messageJob.count({
    where: { campaignId, status: { in: ['PENDING', 'RUNNING'] } },
  });
  if (left === 0)
    await prisma.campaign.updateMany({
      where: { id: campaignId, status: 'SENDING' },
      data: { status: 'SENT', finishedAt: new Date() },
    });
}

/**
 * Sends every message whose time has come. `now` can be set, so tests can jump ahead in time.
 * A job that fails at WhatsApp's end is tried again (3 times, 5 and 10 minutes apart).
 */
export async function runDueJobs(opts: { now?: Date; restaurantId?: string; limit?: number } = {}) {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 50;
  const only = opts.restaurantId ?? null;
  // A runner that died mid-job (a function timeout) leaves RUNNING jobs: after 10 minutes they
  // are picked up again.
  const jobs = await prisma.$queryRaw<JobRow[]>`
    UPDATE message_jobs SET status = 'RUNNING', attempts = attempts + 1, locked_at = ${now}
    WHERE id IN (
      SELECT id FROM message_jobs
      WHERE run_at <= ${now}
        AND (status = 'PENDING' OR (status = 'RUNNING' AND locked_at < ${new Date(now.getTime() - 10 * MIN)}))
        AND (${only}::text IS NULL OR restaurant_id = ${only})
      ORDER BY run_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, restaurant_id, kind, attempts, dedupe_key, reservation_id, guest_id, order_id,
              campaign_id`;

  const result = { sent: 0, skipped: 0, failed: 0, retried: 0 };
  for (const job of jobs) {
    let outcome: Outcome;
    try {
      outcome = await runJob(job, now);
    } catch (e) {
      outcome = { status: 'FAILED', error: e instanceof Error ? e.message : 'Unknown error' };
    }
    const retry = outcome.status === 'FAILED' && job.attempts < MAX_ATTEMPTS;
    await prisma.messageJob.update({
      where: { id: job.id },
      data: retry
        ? {
            status: 'PENDING',
            runAt: new Date(now.getTime() + 5 * MIN * job.attempts),
            lastError: outcome.error ?? null,
            lockedAt: null,
          }
        : { status: outcome.status, lastError: outcome.error ?? null, doneAt: now },
    });
    if (job.campaign_id) await finishCampaign(job.campaign_id, outcome, !retry);
    if (retry) result.retried++;
    else if (outcome.status === 'DONE') result.sent++;
    else if (outcome.status === 'SKIPPED') result.skipped++;
    else result.failed++;
  }
  return result;
}

/** One round of everything: campaigns that are due, the daily sweep, then the queue. */
export async function runMessages(opts: { now?: Date; restaurantId?: string } = {}) {
  const now = opts.now ?? new Date();
  await launchCampaigns(now, opts.restaurantId);
  const ids = opts.restaurantId
    ? [opts.restaurantId]
    : (await prisma.restaurantSettings.findMany({ select: { restaurantId: true } })).map(
        (s) => s.restaurantId,
      );
  for (const id of ids) await dailySweep(id, now);
  return runDueJobs({ now, restaurantId: opts.restaurantId });
}

/**
 * Called from the tills' live-update poll. Runs the restaurant's messages at most once a minute
 * across all tills and servers (the claim is one UPDATE), and only when something is due.
 */
export async function maybeRun(restaurantId: string) {
  const claimed = await prisma.$executeRaw`
    UPDATE settings SET jobs_checked_at = now()
    WHERE restaurant_id = ${restaurantId}
      AND (jobs_checked_at IS NULL OR jobs_checked_at < now() - interval '60 seconds')`;
  if (!claimed) return;
  await runMessages({ restaurantId });
}

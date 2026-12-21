import {
  ORDER_ROLES,
  adjustPointsSchema,
  enrolGuestSchema,
  guestPhone,
  loyaltySettingsSchema,
  normalizePhone,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client.js';
import { badRequest, notFound } from '../lib/errors.js';
import { announceGuest, linkGuest } from '../lib/guests.js';
import { addEntry, enrol, loyaltySettings, memberView } from '../lib/loyalty.js';
import { prisma } from '../lib/prisma.js';
import { publicUrl, sendMessage } from '../lib/whatsapp.js';
import { requireFeature } from '../lib/subscription.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Loyalty for staff (Days 31-32).
 *
 *   GET   /api/loyalty/settings             earn rate, point value, tiers (any staff)
 *   PATCH /api/loyalty/settings             owner only
 *   GET   /api/loyalty/summary              members, points out there, last 30 days
 *   GET   /api/loyalty/members?q=&page=     members, most points first
 *   GET   /api/loyalty/leaderboard?days=30  top guests by points earned
 *   POST  /api/loyalty/members              sign a guest up (from the till)
 *   GET   /api/loyalty/members/:guestId     one member with their points history
 *   POST  /api/loyalty/members/:guestId/adjust     add or take points, with a reason
 *   POST  /api/loyalty/members/:guestId/send-card  card link by WhatsApp
 */
export const loyaltyRouter = Router();
loyaltyRouter.use(requireAuth);
const staff = requireRole(...ORDER_ROLES);
const managers = requireRole('OWNER', 'MANAGER');
const param = (req: Request, name: string) => String(req.params[name]);
const PAGE = 50;

loyaltyRouter.get('/settings', async (req, res) => {
  res.json(await loyaltySettings(prisma, tenant(req).restaurantId));
});

// Everything below needs the plan to include loyalty. The till may always read the settings:
// they say "off" when it does not (see loyaltySettings).
loyaltyRouter.use(requireFeature('loyalty'));

loyaltyRouter.patch('/settings', requireRole('OWNER'), async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = loyaltySettingsSchema.parse(req.body);
  const now = await loyaltySettings(prisma, restaurantId);
  const t = { ...now, ...input };
  if (!(t.silverAt < t.goldAt && t.goldAt < t.platinumAt))
    throw badRequest('Silver must start below Gold, and Gold below Platinum', 'BAD_TIERS');
  await prisma.restaurantSettings.update({ where: { restaurantId }, data: input });
  res.json(await loyaltySettings(prisma, restaurantId));
});

loyaltyRouter.get('/summary', managers, async (req, res) => {
  const { restaurantId } = tenant(req);
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [members, balance, moves, joined] = await Promise.all([
    prisma.guest.count({ where: { restaurantId, loyaltyJoinedAt: { not: null } } }),
    prisma.guest.aggregate({ where: { restaurantId }, _sum: { points: true } }),
    prisma.loyaltyEntry.groupBy({
      by: ['kind'],
      where: { restaurantId, createdAt: { gte: since } },
      _sum: { points: true },
    }),
    prisma.guest.count({ where: { restaurantId, loyaltyJoinedAt: { gte: since } } }),
  ]);
  const sum = (k: string) => Math.abs(moves.find((m) => m.kind === k)?._sum.points ?? 0);
  const s = await loyaltySettings(prisma, restaurantId);
  res.json({
    members,
    joinedLast30: joined,
    pointsOutstanding: balance._sum.points ?? 0,
    /** What every member's points would take off bills if all were used. */
    outstandingPaisa: (balance._sum.points ?? 0) * s.pointValuePaisa,
    earnedLast30: sum('EARN'),
    redeemedLast30: sum('REDEEM'),
  });
});

const memberSelect = {
  id: true,
  name: true,
  phone: true,
  loyaltyJoinedAt: true,
  points: true,
  lifetimePoints: true,
  marketingOptOut: true,
} satisfies Prisma.GuestSelect;

loyaltyRouter.get('/members', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { q, page } = z
    .object({
      q: z.string().trim().max(80).default(''),
      page: z.coerce.number().int().min(1).max(10_000).default(1),
    })
    .parse(req.query);
  const digits = /^[+\d][\d\s-]*$/.test(q) ? normalizePhone(q) : null;
  const where: Prisma.GuestWhereInput = {
    restaurantId,
    loyaltyJoinedAt: { not: null },
    ...(q &&
      (digits ? { phone: { contains: digits } } : { name: { contains: q, mode: 'insensitive' } })),
  };
  const [rows, total, s] = await Promise.all([
    prisma.guest.findMany({
      where,
      select: memberSelect,
      orderBy: [{ points: 'desc' }, { loyaltyJoinedAt: 'desc' }],
      skip: (page - 1) * PAGE,
      take: PAGE,
    }),
    prisma.guest.count({ where }),
    loyaltySettings(prisma, restaurantId),
  ]);
  res.json({
    total,
    page,
    pageSize: PAGE,
    members: rows.map((g) => ({
      id: g.id,
      name: g.name,
      phone: g.phone,
      offers: !g.marketingOptOut,
      ...memberView(g, s)!,
    })),
  });
});

/** Top guests by points earned in the last N days (refunds taken off), with their tier. */
loyaltyRouter.get('/leaderboard', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { days } = z
    .object({ days: z.coerce.number().int().min(1).max(3650).default(30) })
    .parse(req.query);
  const since = new Date(Date.now() - days * 86_400_000);
  const top = await prisma.$queryRaw<{ guest_id: string; earned: number }[]>`
    SELECT guest_id, SUM(points)::int AS earned FROM loyalty_entries
    WHERE restaurant_id = ${restaurantId} AND created_at >= ${since}
      AND kind IN ('EARN', 'REVERSE')
    GROUP BY guest_id HAVING SUM(points) > 0
    ORDER BY earned DESC LIMIT 10`;
  const guests = await prisma.guest.findMany({
    where: { id: { in: top.map((t) => t.guest_id) }, restaurantId },
    select: memberSelect,
  });
  const s = await loyaltySettings(prisma, restaurantId);
  const byId = new Map(guests.map((g) => [g.id, g]));
  res.json({
    days,
    rows: top.flatMap((t, i) => {
      const g = byId.get(t.guest_id);
      return g
        ? [
            {
              rank: i + 1,
              id: g.id,
              name: g.name,
              phone: g.phone,
              earned: t.earned,
              ...memberView(g, s)!,
            },
          ]
        : [];
    }),
  });
});

/** Signs a guest up by phone, from the till or the back office. Already a member is fine. */
loyaltyRouter.post('/members', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = enrolGuestSchema.parse(req.body);
  if (!guestPhone(input.phone)) throw badRequest('Enter the full phone number', 'BAD_PHONE');
  const s = await loyaltySettings(prisma, restaurantId);
  if (!s.loyaltyEnabled) throw badRequest('Loyalty is switched off in Settings', 'LOYALTY_OFF');
  const { guestId, joined } = await prisma.$transaction(async (tx) => {
    const id = (await linkGuest(tx, restaurantId, {
      phone: input.phone,
      name: input.name,
      source: 'WALK_IN',
    }))!;
    return { guestId: id, joined: await enrol(tx, restaurantId, id) };
  });
  await announceGuest(restaurantId, guestId);
  const g = await prisma.guest.findUniqueOrThrow({ where: { id: guestId }, select: memberSelect });
  res
    .status(joined ? 201 : 200)
    .json({ id: g.id, name: g.name, phone: g.phone, joined, ...memberView(g, s)! });
});

loyaltyRouter.get('/members/:guestId', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const g = await prisma.guest.findFirst({
    where: { id: param(req, 'guestId'), restaurantId },
    select: {
      ...memberSelect,
      loyalty: {
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { by: { select: { name: true } } },
      },
    },
  });
  if (!g) throw notFound('Guest not found');
  const s = await loyaltySettings(prisma, restaurantId);
  res.json({
    id: g.id,
    name: g.name,
    phone: g.phone,
    offers: !g.marketingOptOut,
    member: memberView(g, s),
    history: g.loyalty.map((e) => ({
      id: e.id,
      kind: e.kind,
      points: e.points,
      balance: e.balance,
      note: e.note,
      by: e.by?.name ?? null,
      createdAt: e.createdAt,
    })),
  });
});

loyaltyRouter.post('/members/:guestId/adjust', managers, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const guestId = param(req, 'guestId');
  const input = adjustPointsSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    const g = await tx.guest.findFirst({
      where: { id: guestId, restaurantId, loyaltyJoinedAt: { not: null } },
      select: { id: true },
    });
    if (!g) throw notFound('This guest is not a member');
    await addEntry(tx, {
      restaurantId,
      guestId,
      kind: 'ADJUST',
      points: input.points,
      note: input.note,
      byId: userId,
    });
  });
  await announceGuest(restaurantId, guestId);
  res.json({ ok: true });
});

loyaltyRouter.post('/members/:guestId/send-card', staff, async (req, res) => {
  const { restaurantId } = tenant(req);
  const g = await prisma.guest.findFirst({
    where: { id: param(req, 'guestId'), restaurantId, loyaltyJoinedAt: { not: null } },
    include: { restaurant: { select: { name: true } } },
  });
  if (!g) throw notFound('This guest is not a member');
  const log = await sendMessage({
    restaurantId,
    kind: 'CARD_LINK',
    phone: g.phone,
    values: {
      name: g.name?.split(' ')[0] || 'there',
      restaurant: g.restaurant.name,
      points: String(g.points),
      link: `${publicUrl()}/c/${g.cardToken}`,
    },
    guestId: g.id,
  });
  res.json({
    status: log.status,
    error: log.error,
    /** For staff to share by hand (wa.me) when WhatsApp is not connected. */
    link: `${publicUrl()}/c/${g.cardToken}`,
  });
});

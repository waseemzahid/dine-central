import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  DISH_PHOTOS,
  dishPhotoUrl,
  feedbackSchema,
  guestPhone,
  joinLoyaltySchema,
  normalizePhone,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { badRequest, notFound } from '../lib/errors.js';
import { linkGuest } from '../lib/guests.js';
import { enrol, loyaltySettings, memberView } from '../lib/loyalty.js';
import {
  groupInclude,
  itemInclude,
  serializeGroup,
  serializeItem,
  comboInclude,
  serializeCombo,
} from '../lib/menu-shape.js';
import { prisma } from '../lib/prisma.js';
import { createQrOrder, qrOrderInclude, serializeQrOrder } from '../lib/qr-orders.js';
import { broadcast } from '../lib/realtime.js';
import { decrypt } from '../lib/secrets.js';
import { accessFor } from '../lib/subscription.js';
import { publicUrl, sendMessage } from '../lib/whatsapp.js';

/**
 * Pages guests open on their own phones, no sign-in (Days 31-35):
 *
 *   GET   /api/public/r/:slug                 the restaurant: name, logo, what is switched on
 *   GET   /api/public/r/:slug/menu?table=     the live QR menu (sold-out dishes left out)
 *   POST  /api/public/r/:slug/join            join the loyalty programme
 *   POST  /api/public/r/:slug/qr-orders       an order from a table's QR code, for staff to accept
 *   GET   /api/public/qr-orders/:token        follow that order
 *   GET   /api/public/cards/:token            a member's loyalty card
 *   PATCH /api/public/cards/:token            offers on WhatsApp: yes or no
 *   GET   /api/public/feedback/:token         the after-meal question
 *   POST  /api/public/feedback/:token
 *   GET   /api/public/whatsapp/:slug/webhook  Meta's webhook check
 *   POST  /api/public/whatsapp/:slug/webhook  delivery receipts and STOP replies
 *
 * Everything a guest can reach is found by a long random token or the restaurant's public slug;
 * nothing here returns another guest's details.
 */
export const guestPublicRouter = Router();

const tokenOk = (t: string) => /^[\w-]{16,40}$/.test(t);
const param = (req: Request, name: string) => String(req.params[name]);

/** Joining and ordering write to the database: a handful per minute from one address. */
const writeLimit = rateLimit({
  windowMs: 10 * 60_000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'TOO_MANY', message: 'Too many tries. Please wait a few minutes.' } },
});

async function restaurantBySlug(slug: string) {
  const r = await prisma.restaurant.findUnique({
    where: { slug },
    select: {
      id: true,
      name: true,
      slug: true,
      logoUrl: true,
      phone: true,
      address: true,
      city: true,
      settings: true,
    },
  });
  if (!r) throw notFound('Restaurant not found');
  return r;
}

guestPublicRouter.get('/r/:slug', async (req, res) => {
  const r = await restaurantBySlug(param(req, 'slug'));
  const s = r.settings;
  const access = await accessFor(r.id);
  res.set('Cache-Control', 'public, max-age=60').json({
    name: r.name,
    slug: r.slug,
    logoUrl: r.logoUrl,
    phone: r.phone,
    address: [r.address, r.city].filter(Boolean).join(', ') || null,
    currencySymbol: s?.currencySymbol ?? '£',
    loyalty: {
      enabled: (s?.loyaltyEnabled ?? true) && access.features.includes('loyalty'),
      earnPaisaPerPoint: s?.earnPaisaPerPoint ?? 10000,
      pointValuePaisa: s?.pointValuePaisa ?? 100,
      tiers: {
        silverAt: s?.silverAt ?? 500,
        goldAt: s?.goldAt ?? 2000,
        platinumAt: s?.platinumAt ?? 5000,
      },
    },
    qrMenuEnabled: s?.qrMenuEnabled ?? true,
    qrOrderingEnabled: (s?.qrOrderingEnabled ?? false) && access.canOrder,
    /** Whether guests may pick Arabic, Urdu or Hindi (Premium). */
    languages: access.features.includes('multiLanguage'),
  });
});

// ───────────────────────── QR menu (Day 35) ─────────────────────────

const PHOTO_BY_URL = new Map(DISH_PHOTOS.map((p) => [dishPhotoUrl(p.slug), p]));

/**
 * The menu as guests see it. Sold-out and removed dishes are simply not there, and prices are
 * the menu's own, so it follows the back office within one poll (the page asks every 5 s; an
 * unchanged menu answers 304 with no body).
 */
guestPublicRouter.get('/r/:slug/menu', async (req, res) => {
  const r = await restaurantBySlug(param(req, 'slug'));
  const s = r.settings;
  if (s && !s.qrMenuEnabled) throw notFound('This restaurant has no online menu', 'MENU_OFF');
  const tableToken = typeof req.query.table === 'string' ? req.query.table : null;
  const table =
    tableToken && tokenOk(tableToken)
      ? await prisma.diningTable.findFirst({
          where: { qrToken: tableToken, restaurantId: r.id, isActive: true },
          select: { label: true },
        })
      : null;

  const [categories, groups, combos] = await Promise.all([
    prisma.category.findMany({
      where: { restaurantId: r.id, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        items: {
          where: { isActive: true, isAvailable: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          include: itemInclude,
        },
      },
    }),
    prisma.modifierGroup.findMany({
      where: { restaurantId: r.id },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        ...groupInclude,
        modifiers: { where: { isAvailable: true }, orderBy: { sortOrder: 'asc' } },
      },
    }),
    prisma.combo.findMany({
      where: { restaurantId: r.id, isActive: true, isAvailable: true },
      orderBy: { name: 'asc' },
      include: comboInclude,
    }),
  ]);

  const items = categories.flatMap((c) => c.items);
  const used = new Set(items.flatMap((i) => i.modifierGroups.map((g) => g.modifierGroupId)));
  const photos = new Set(items.map((i) => i.imageUrl).filter((u): u is string => !!u));
  const body = {
    restaurant: {
      name: r.name,
      logoUrl: r.logoUrl,
      currencySymbol: s?.currencySymbol ?? '£',
      languages: (await accessFor(r.id)).features.includes('multiLanguage'),
    },
    prices: {
      taxLabel: s?.taxLabel ?? 'VAT',
      taxRateBp: s?.taxRateBp ?? 2000,
      pricesIncludeTax: s?.pricesIncludeTax ?? false,
      serviceChargeBp: s?.serviceChargeBp ?? 0,
    },
    table: table ? { label: table.label } : null,
    ordering: !!table && (s?.qrOrderingEnabled ?? false),
    categories: categories
      .filter((c) => c.items.length > 0)
      .map((c) => ({
        id: c.id,
        name: c.name,
        translations: c.translations,
        items: c.items.map((row) => {
          const i = serializeItem(row);
          return {
            id: i.id,
            name: i.name,
            description: i.description,
            translations: i.translations,
            pricePaisa: i.pricePaisa,
            imageUrl: i.imageUrl,
            taxInclusive: i.taxInclusive,
            tags: i.tags,
            variants: i.variants.map((v) => ({ id: v.id, name: v.name, pricePaisa: v.pricePaisa })),
            modifierGroupIds: i.modifierGroupIds,
          };
        }),
      })),
    modifierGroups: groups
      .filter((g) => used.has(g.id))
      .map(serializeGroup)
      .map((g) => ({
        id: g.id,
        name: g.name,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        modifiers: g.modifiers.map((m) => ({ id: m.id, name: m.name, pricePaisa: m.pricePaisa })),
      })),
    combos: combos
      .map(serializeCombo)
      .filter((c) => c.items.every((i) => i.ready))
      .map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        pricePaisa: c.pricePaisa,
        imageUrl: c.imageUrl,
        contents: c.items.map(
          (i) => `${i.quantity}× ${i.name}${i.variantName ? ` (${i.variantName})` : ''}`,
        ),
      })),
    /** Openly licensed photos from the app's library need their credit shown. */
    credits: [...photos]
      .map((u) => PHOTO_BY_URL.get(u))
      .filter((p) => !!p)
      .map((p) => ({
        label: p.label,
        by: p.by,
        source: p.source,
        licence: p.licence,
        licenceUrl: p.licenceUrl,
      })),
  };

  const json = JSON.stringify(body);
  const etag = `"${createHash('sha1').update(json).digest('base64url')}"`;
  res.set({ ETag: etag, 'Cache-Control': 'no-cache' });
  if (req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }
  res.type('application/json').send(json);
});

guestPublicRouter.post('/r/:slug/qr-orders', writeLimit, async (req, res) => {
  const r = await restaurantBySlug(param(req, 'slug'));
  if (!r.settings?.qrOrderingEnabled || !(await accessFor(r.id)).canOrder)
    throw badRequest(
      'Ordering from the table is switched off. Please ask a member of staff.',
      'QR_ORDERING_OFF',
    );
  const qr = await createQrOrder(r.id, req.body);
  const view = serializeQrOrder({
    ...qr,
    decidedBy: null,
    table: { id: qr.tableId, label: qr.table.label },
  });
  await broadcast(r.id, 'qr:new', view);
  res.status(201).json({ token: qr.token, status: qr.status, table: qr.table.label });
});

guestPublicRouter.get('/qr-orders/:token', async (req, res) => {
  const token = param(req, 'token');
  if (!tokenOk(token)) throw notFound('Order not found');
  const qr = await prisma.qrOrder.findUnique({ where: { token }, include: qrOrderInclude });
  if (!qr) throw notFound('Order not found');
  const v = serializeQrOrder(qr);
  res.set('Cache-Control', 'no-store').json({
    status: v.status,
    table: v.table.label,
    lines: v.lines,
    totalPaisa: v.totalPaisa,
    rejectReason: v.rejectReason,
    createdAt: v.createdAt,
  });
});

// ───────────────────────── Loyalty (Day 31) ─────────────────────────

/**
 * Joining from the restaurant's QR code. A new member gets their card link at once. A number
 * that is already a member does not: anyone could type it. Their card link goes to that number
 * on WhatsApp instead, so only its owner sees it.
 */
guestPublicRouter.post('/r/:slug/join', writeLimit, async (req, res) => {
  const r = await restaurantBySlug(param(req, 'slug'));
  const input = joinLoyaltySchema.parse(req.body);
  const phone = guestPhone(input.phone);
  if (!phone) throw badRequest('Enter your full phone number', 'BAD_PHONE');
  const s = await loyaltySettings(prisma, r.id);
  if (!s.loyaltyEnabled)
    throw badRequest('This restaurant has no loyalty programme right now', 'LOYALTY_OFF');

  const result = await prisma.$transaction(async (tx) => {
    const guestId = (await linkGuest(tx, r.id, { phone, name: input.name, source: 'ONLINE' }))!;
    const joined = await enrol(tx, r.id, guestId);
    if (joined) {
      const g = await tx.guest.findUniqueOrThrow({ where: { id: guestId } });
      await tx.guest.update({
        where: { id: guestId },
        data: {
          marketingOptOut: !input.offers,
          ...(input.birthday && !g.birthday && { birthday: new Date(input.birthday) }),
        },
      });
    }
    return { guestId, joined };
  });
  const g = await prisma.guest.findUniqueOrThrow({ where: { id: result.guestId } });
  if (result.joined) {
    await broadcast(r.id, 'guest:changed', { id: g.id });
    res.status(201).json({ status: 'JOINED', cardToken: g.cardToken });
    return;
  }
  const log = await sendMessage({
    restaurantId: r.id,
    kind: 'CARD_LINK',
    phone: g.phone,
    values: {
      name: g.name?.split(' ')[0] || 'there',
      restaurant: r.name,
      points: String(g.points),
      link: `${publicUrl()}/c/${g.cardToken}`,
    },
    guestId: g.id,
  });
  res.json({ status: 'ALREADY_MEMBER', sentOnWhatsApp: log.status === 'SENT' });
});

async function cardOf(token: string) {
  if (!tokenOk(token)) throw notFound('Card not found');
  const g = await prisma.guest.findUnique({
    where: { cardToken: token },
    include: {
      restaurant: { select: { name: true, slug: true, logoUrl: true, settings: true } },
      loyalty: { orderBy: { createdAt: 'desc' }, take: 10 },
    },
  });
  if (!g || !g.loyaltyJoinedAt) throw notFound('Card not found');
  return g;
}

guestPublicRouter.get('/cards/:token', async (req, res) => {
  const g = await cardOf(param(req, 'token'));
  const s = g.restaurant.settings;
  const thresholds = {
    silverAt: s?.silverAt ?? 500,
    goldAt: s?.goldAt ?? 2000,
    platinumAt: s?.platinumAt ?? 5000,
    pointValuePaisa: s?.pointValuePaisa ?? 100,
  };
  res.set('Cache-Control', 'no-store').json({
    restaurant: {
      name: g.restaurant.name,
      slug: g.restaurant.slug,
      logoUrl: g.restaurant.logoUrl,
      currencySymbol: s?.currencySymbol ?? '£',
      earnPaisaPerPoint: s?.earnPaisaPerPoint ?? 10000,
      tiers: thresholds,
    },
    // First name only: the card link can be forwarded.
    name: g.name?.split(' ')[0] ?? null,
    phoneEnd: g.phone.slice(-3),
    member: memberView(g, thresholds),
    offers: !g.marketingOptOut,
    history: g.loyalty.map((e) => ({
      kind: e.kind,
      points: e.points,
      note: e.note,
      at: e.createdAt,
    })),
  });
});

guestPublicRouter.patch('/cards/:token', async (req, res) => {
  const g = await cardOf(param(req, 'token'));
  const { offers } = z.object({ offers: z.boolean() }).strict().parse(req.body);
  await prisma.guest.update({ where: { id: g.id }, data: { marketingOptOut: !offers } });
  res.json({ offers });
});

// ───────────────────────── Feedback (Day 34) ─────────────────────────

async function feedbackOf(token: string) {
  if (!tokenOk(token)) throw notFound('Link not found');
  const fb = await prisma.feedback.findUnique({
    where: { token },
    include: { restaurant: { select: { name: true, logoUrl: true } } },
  });
  if (!fb) throw notFound('Link not found');
  return fb;
}

guestPublicRouter.get('/feedback/:token', async (req, res) => {
  const fb = await feedbackOf(param(req, 'token'));
  res.set('Cache-Control', 'no-store').json({
    restaurant: fb.restaurant,
    answered: !!fb.answeredAt,
    rating: fb.rating,
  });
});

guestPublicRouter.post('/feedback/:token', writeLimit, async (req, res) => {
  const fb = await feedbackOf(param(req, 'token'));
  const input = feedbackSchema.parse(req.body);
  await prisma.feedback.update({
    where: { id: fb.id },
    data: { rating: input.rating, comment: input.comment?.trim() || null, answeredAt: new Date() },
  });
  await broadcast(fb.restaurantId, 'feedback:new', { rating: input.rating });
  res.json({ ok: true });
});

// ───────────────────────── WhatsApp webhook (Days 33-34) ─────────────────────────

/** Meta checks the webhook once when it is set up, with the restaurant's verify token. */
guestPublicRouter.get('/whatsapp/:slug/webhook', async (req, res) => {
  const r = await prisma.restaurant.findUnique({
    where: { slug: param(req, 'slug') },
    select: { whatsapp: { select: { verifyToken: true } } },
  });
  const q = req.query as Record<string, string | undefined>;
  const want = r?.whatsapp?.verifyToken;
  if (q['hub.mode'] === 'subscribe' && want && q['hub.verify_token'] === want) {
    res.type('text/plain').send(String(q['hub.challenge'] ?? ''));
    return;
  }
  res.sendStatus(403);
});

const ORDER = { QUEUED: 0, SKIPPED: 0, FAILED: 0, SENT: 1, DELIVERED: 2, READ: 3 } as const;
const STOP = /^\s*(stop|unsubscribe|band karo|cancel)\s*$/i;
const START = /^\s*(start|subscribe)\s*$/i;

interface WebhookBody {
  entry?: {
    changes?: {
      value?: {
        statuses?: {
          id: string;
          status: string;
          errors?: { title?: string; message?: string }[];
        }[];
        messages?: { from: string; type: string; text?: { body?: string } }[];
      };
    }[];
  }[];
}

/**
 * Delivery receipts (sent, delivered, read, failed) update the message log; a guest replying
 * STOP gets no more offers, START turns them back on. Signed by Meta when an app secret is set.
 */
guestPublicRouter.post('/whatsapp/:slug/webhook', async (req, res) => {
  const r = await prisma.restaurant.findUnique({
    where: { slug: param(req, 'slug') },
    select: { id: true, whatsapp: { select: { appSecretEnc: true } } },
  });
  if (!r?.whatsapp) throw notFound();
  const secret = r.whatsapp.appSecretEnc ? decrypt(r.whatsapp.appSecretEnc) : null;
  if (secret) {
    const raw = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from('');
    const want = Buffer.from(`sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`);
    const got = Buffer.from(String(req.headers['x-hub-signature-256'] ?? ''));
    if (want.length !== got.length || !timingSafeEqual(want, got)) {
      res.sendStatus(401);
      return;
    }
  }
  const body = req.body as WebhookBody;
  for (const change of body.entry?.flatMap((e) => e.changes ?? []) ?? []) {
    for (const st of change.value?.statuses ?? []) {
      const status = st.status.toUpperCase() as keyof typeof ORDER;
      if (!(status in ORDER)) continue;
      const log = await prisma.messageLog.findFirst({
        where: { restaurantId: r.id, providerId: st.id },
      });
      if (!log) continue;
      const failed = status === 'FAILED';
      if (!failed && ORDER[status] <= ORDER[log.status as keyof typeof ORDER]) continue;
      const now = new Date();
      await prisma.messageLog.update({
        where: { id: log.id },
        data: {
          status,
          ...(status === 'DELIVERED' && { deliveredAt: now }),
          ...(status === 'READ' && { readAt: now, deliveredAt: log.deliveredAt ?? now }),
          ...(failed && {
            error:
              st.errors?.[0]?.message ?? st.errors?.[0]?.title ?? 'WhatsApp could not deliver it',
          }),
        },
      });
    }
    for (const m of change.value?.messages ?? []) {
      const text = m.text?.body ?? '';
      const optOut = STOP.test(text) ? true : START.test(text) ? false : null;
      if (optOut === null) continue;
      const phone = normalizePhone(`+${m.from}`);
      if (phone)
        await prisma.guest.updateMany({
          where: { restaurantId: r.id, phone },
          data: { marketingOptOut: optOut },
        });
    }
  }
  res.sendStatus(200);
});

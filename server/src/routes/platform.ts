import {
  accessOf,
  extendTrialSchema,
  onboardRestaurantSchema,
  planFeatures,
  planPriceSchema,
  platformLoginSchema,
  platformSettingsSchema,
  recordPaymentSchema,
  rejectPaymentSchema,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { env } from '../env.js';
import { conflict, notFound } from '../lib/errors.js';
import { platformLogin, requirePlatformAdmin } from '../lib/platform.js';
import { ensurePlans } from '../lib/plans.js';
import { prisma } from '../lib/prisma.js';
import { newSetupLink, openRestaurant } from '../lib/restaurants.js';
import { activate, paymentShape, platformSettings, recordPayment } from '../lib/subscription.js';

/**
 * DineLume's panel (Day 36): every restaurant, its plan, and the payments to check. It shows
 * how much a restaurant uses the app, never what it sells or who its guests are.
 *
 *   POST  /api/platform/login
 *   GET   /api/platform/overview                      restaurants, payments, plans, settings
 *   POST  /api/platform/restaurants                   open an account for a restaurant or cafe
 *   POST  /api/platform/restaurants/:id/owner-link    a new one-time link for the owner
 *   POST  /api/platform/restaurants/:id/payments      money received: switches the plan on
 *   POST  /api/platform/restaurants/:id/trial         more days to try
 *   POST  /api/platform/restaurants/:id/suspend | /resume
 *   POST  /api/platform/payments/:id/approve | /reject
 *   PATCH /api/platform/plans/:id                     monthly price
 *   PUT   /api/platform/settings                      how to pay, support number
 */
export const platformRouter = Router();
const param = (req: Request, name: string) => String(req.params[name]);
const DAY = 86_400_000;

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  skip: () => env.NODE_ENV === 'test',
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts, try again later' } },
});

platformRouter.post('/login', loginLimiter, (req, res) => {
  const { email, password } = platformLoginSchema.parse(req.body);
  res.json(platformLogin(email, password));
});

platformRouter.use(requirePlatformAdmin);

platformRouter.get('/overview', async (_req, res) => {
  await ensurePlans();
  const [restaurants, used, last, payments, plans, settings] = await Promise.all([
    prisma.restaurant.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        slug: true,
        businessType: true,
        city: true,
        phone: true,
        createdAt: true,
        onboardedAt: true,
        subscriptions: { orderBy: { createdAt: 'desc' }, take: 1, include: { plan: true } },
        users: {
          where: { role: 'OWNER' },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: {
            name: true,
            email: true,
            phone: true,
            lastLoginAt: true,
            passwordHash: true,
            setupTokenExpiresAt: true,
          },
        },
      },
    }),
    prisma.order.groupBy({
      by: ['restaurantId'],
      where: { createdAt: { gte: new Date(Date.now() - 7 * DAY) } },
      _count: { _all: true },
    }),
    prisma.order.groupBy({ by: ['restaurantId'], _max: { createdAt: true } }),
    prisma.subscriptionPayment.findMany({
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], // PENDING comes first
      take: 200,
      select: {
        ...paymentShape,
        decidedBy: true,
        restaurant: { select: { id: true, name: true, slug: true } },
      },
    }),
    prisma.plan.findMany({ orderBy: { pricePaisa: 'asc' } }),
    platformSettings(),
  ]);
  const week = new Map(used.map((u) => [u.restaurantId, u._count._all]));
  const seen = new Map(last.map((l) => [l.restaurantId, l._max.createdAt]));
  const rows = restaurants.map(({ subscriptions, users, ...r }) => {
    const sub = subscriptions[0] ?? null;
    return {
      ...r,
      owner: users[0]
        ? (({ passwordHash, ...o }) => ({ ...o, hasPassword: passwordHash !== null }))(users[0])
        : null,
      access: accessOf(sub),
      planId: sub?.planId ?? null,
      ordersThisWeek: week.get(r.id) ?? 0,
      lastOrderAt: seen.get(r.id) ?? null,
    };
  });
  const price = new Map(plans.map((p) => [p.id, p.pricePaisa]));
  const paying = rows.filter(
    (r) => (r.access.state === 'ACTIVE' || r.access.state === 'PAST_DUE') && r.access.endsAt,
  );
  res.set('Cache-Control', 'no-store').json({
    restaurants: rows,
    totals: {
      restaurants: rows.length,
      trial: rows.filter((r) => r.access.state === 'TRIAL').length,
      paying: paying.length,
      ended: rows.filter((r) => !r.access.canOrder).length,
      /** What the paying restaurants' plans cost per month. */
      monthlyPaisa: paying.reduce((a, r) => a + (price.get(r.planId ?? '') ?? 0), 0),
    },
    payments,
    plans: plans.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      pricePaisa: p.pricePaisa,
      features: planFeatures(p.features),
    })),
    settings,
  });
});

/**
 * DineLume opens the account: a free trial, and a one-time link the owner uses to choose
 * a password. Nobody but the owner ever knows it.
 */
platformRouter.post('/restaurants', async (req, res) => {
  const input = onboardRestaurantSchema.parse(req.body);
  const { restaurant, owner } = await openRestaurant({
    businessType: input.businessType,
    name: input.restaurantName,
    city: input.city,
    phone: input.phone,
    trialDays: input.trialDays,
    owner: { name: input.ownerName, email: input.ownerEmail, passwordHash: null },
  });
  const link = await newSetupLink(owner.id);
  res.status(201).json({
    restaurant: { id: restaurant.id, name: restaurant.name, slug: restaurant.slug },
    owner: { name: owner.name, email: owner.email },
    ...link,
  });
});

/** Lost the first link, or forgot the password: the old link stops working. */
platformRouter.post('/restaurants/:id/owner-link', async (req, res) => {
  const owner = await prisma.user.findFirst({
    where: { restaurantId: param(req, 'id'), role: 'OWNER', status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
  });
  if (!owner) throw notFound('This restaurant has no active owner');
  res
    .status(201)
    .json({ owner: { name: owner.name, email: owner.email }, ...(await newSetupLink(owner.id)) });
});

async function subscriptionOf(restaurantId: string) {
  const sub = await prisma.subscription.findFirst({
    where: { restaurantId },
    orderBy: { createdAt: 'desc' },
  });
  if (!sub) throw notFound('Restaurant not found');
  return sub;
}

platformRouter.post('/restaurants/:id/payments', async (req, res) => {
  const input = recordPaymentSchema.parse(req.body);
  await subscriptionOf(param(req, 'id'));
  if (!(await prisma.plan.findUnique({ where: { id: input.planId } })))
    throw notFound('That plan does not exist');
  res.status(201).json(await recordPayment(param(req, 'id'), input, req.platformAdmin!));
});

/** More days to try, from today or from the end of the running trial. */
platformRouter.post('/restaurants/:id/trial', async (req, res) => {
  const { days } = extendTrialSchema.parse(req.body);
  const sub = await subscriptionOf(param(req, 'id'));
  if (sub.status === 'ACTIVE' || sub.status === 'PAST_DUE')
    throw conflict('This restaurant is on a paid plan', 'ALREADY_PAID');
  const from = Math.max(Date.now(), sub.trialEndsAt?.getTime() ?? 0);
  await prisma.subscription.update({
    where: { id: sub.id },
    data: { status: 'TRIAL', trialEndsAt: new Date(from + days * DAY) },
  });
  res.status(204).end();
});

platformRouter.post('/restaurants/:id/suspend', async (req, res) => {
  const sub = await subscriptionOf(param(req, 'id'));
  await prisma.subscription.update({ where: { id: sub.id }, data: { status: 'CANCELLED' } });
  res.status(204).end();
});

/** Back to what it was. The dates were never touched, so paid time is still there. */
platformRouter.post('/restaurants/:id/resume', async (req, res) => {
  const sub = await subscriptionOf(param(req, 'id'));
  if (sub.status !== 'CANCELLED')
    throw conflict('This restaurant is not suspended', 'NOT_SUSPENDED');
  // A plan without an end date has neither date; a trial always has its own.
  const paid = sub.currentPeriodEnd !== null || sub.trialEndsAt === null;
  await prisma.subscription.update({
    where: { id: sub.id },
    data: { status: paid ? 'ACTIVE' : 'TRIAL' },
  });
  res.status(204).end();
});

platformRouter.post('/payments/:id/approve', async (req, res) => {
  const id = param(req, 'id');
  const payment = await prisma.$transaction(async (tx) => {
    // Claimed first: two clicks, or two people, count one payment once.
    const { count } = await tx.subscriptionPayment.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'APPROVED', decidedBy: req.platformAdmin, decidedAt: new Date() },
    });
    if (!count) throw conflict('This payment has already been decided', 'PAYMENT_DECIDED');
    const p = await tx.subscriptionPayment.findUniqueOrThrow({ where: { id } });
    const { start, end } = await activate(tx, p);
    return tx.subscriptionPayment.update({
      where: { id },
      data: { periodStart: start, periodEnd: end },
      select: paymentShape,
    });
  });
  res.json(payment);
});

platformRouter.post('/payments/:id/reject', async (req, res) => {
  const { note } = rejectPaymentSchema.parse(req.body);
  const { count } = await prisma.subscriptionPayment.updateMany({
    where: { id: param(req, 'id'), status: 'PENDING' },
    data: { status: 'REJECTED', note, decidedBy: req.platformAdmin, decidedAt: new Date() },
  });
  if (!count) throw conflict('This payment has already been decided', 'PAYMENT_DECIDED');
  res.status(204).end();
});

platformRouter.patch('/plans/:id', async (req, res) => {
  const { pricePaisa } = planPriceSchema.parse(req.body);
  const { count } = await prisma.plan.updateMany({
    where: { id: param(req, 'id') },
    data: { pricePaisa },
  });
  if (!count) throw notFound('That plan does not exist');
  res.status(204).end();
});

platformRouter.put('/settings', async (req, res) => {
  const input = platformSettingsSchema.parse(req.body);
  await prisma.platformSettings.upsert({
    where: { id: 1 },
    create: { id: 1, ...input },
    update: input,
  });
  res.json(await platformSettings());
});

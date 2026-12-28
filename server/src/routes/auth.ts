import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  PASSWORD_ROLES,
  loginSchema,
  pinLoginSchema,
  refreshSchema,
  signupSchema,
  choosePasswordSchema,
} from '@dine/shared';
import { env } from '../env.js';
import { gone, notFound, unauthorized } from '../lib/errors.js';
import { TRIAL_DAYS, ensurePlans } from '../lib/plans.js';
import { prisma, type User } from '../lib/prisma.js';
import { permissionsOf } from '../lib/permissions.js';
import { openRestaurant } from '../lib/restaurants.js';
import { assertMayOpen, mayOpen } from '../lib/locations.js';
import { hashPin, issueTokens, sha256 } from '../lib/tokens.js';
import { stripeOn } from '../lib/stripe.js';
import { accessFor } from '../lib/subscription.js';
import { requireAuth, tenant } from '../middleware/auth.js';

export const authRouter = Router();
const switchSchema = z.object({ restaurantId: z.uuid() }).strict();

// A 4-digit PIN has only 10,000 values, so failed attempts are throttled hard.
const pinLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  skip: () => env.NODE_ENV === 'test',
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong PINs, wait 5 minutes' } },
});

const passwordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  skip: () => env.NODE_ENV === 'test',
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts, try again later' } },
});

// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('dine-central-dummy-password', 10);

/** A session in the user's own restaurant, or (for a group owner) one of its other locations. */
async function sessionFor(user: User, restaurantId = user.restaurantId) {
  const [restaurant, tokens] = await Promise.all([
    prisma.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
      select: { id: true, name: true, slug: true },
    }),
    issueTokens({ ...user, restaurantId }),
    prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } }),
  ]);
  return {
    user: { id: user.id, name: user.name, role: user.role, email: user.email },
    restaurant,
    ...tokens,
  };
}

/**
 * Owner signup: creates the restaurant, its settings, the owner and the chosen plan, which waits
 * for payment. Nothing is free: the till takes orders once the owner pays, by card on Stripe
 * (£1 for the first month) or by a bank transfer that DineLume approves.
 */
authRouter.post('/signup', passwordLimiter, async (req, res) => {
  const input = signupSchema.parse(req.body);
  await ensurePlans();
  const plan =
    (await prisma.plan.findFirst({ where: { code: input.planCode ?? 'PRO', isActive: true } })) ??
    (await prisma.plan.findFirst({ where: { code: 'PRO', isActive: true } }));
  if (!plan) throw notFound('That plan is no longer offered');
  const card = await stripeOn();

  const { owner } = await openRestaurant({
    awaitCardOn: plan.id,
    businessType: input.businessType,
    name: input.restaurantName,
    phone: input.phone,
    trialDays: TRIAL_DAYS,
    owner: {
      name: input.ownerName,
      email: input.email,
      phone: input.phone,
      passwordHash: await bcrypt.hash(input.password, 12),
    },
  });
  res.status(201).json({ ...(await sessionFor(owner)), checkout: card });
});

/** Who a one-time password link from DineLume's panel belongs to, while it is usable. */
async function linkOwner(token: string) {
  const user = await prisma.user.findUnique({
    where: { setupTokenHash: sha256(token) },
    include: { restaurant: { select: { name: true, onboardedAt: true } } },
  });
  if (!user || user.status !== 'ACTIVE' || !user.setupTokenExpiresAt)
    throw notFound('This link has already been used or does not exist', 'LINK_INVALID');
  if (user.setupTokenExpiresAt < new Date())
    throw gone('This link has expired. Ask DineLume for a new one', 'LINK_EXPIRED');
  return user;
}

authRouter.get('/welcome/:token', passwordLimiter, async (req, res) => {
  const user = await linkOwner(String(req.params.token));
  res.set('Cache-Control', 'no-store').json({
    name: user.name,
    email: user.email,
    restaurant: user.restaurant.name,
    onboarded: user.restaurant.onboardedAt !== null,
    hasPassword: user.passwordHash !== null,
  });
});

/** The owner chooses a password through the link: it works once, and signs out old sessions. */
authRouter.post('/welcome', passwordLimiter, async (req, res) => {
  const input = choosePasswordSchema.parse(req.body);
  const user = await linkOwner(input.token);
  const passwordHash = await bcrypt.hash(input.password, 12);
  // Claimed with the hash itself, so two tabs cannot both use one link.
  const { count } = await prisma.user.updateMany({
    where: { id: user.id, setupTokenHash: sha256(input.token) },
    data: { passwordHash, setupTokenHash: null, setupTokenExpiresAt: null },
  });
  if (!count) throw notFound('This link has already been used or does not exist', 'LINK_INVALID');
  await prisma.refreshToken.updateMany({
    where: { userId: user.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  res.json(await sessionFor({ ...user, passwordHash }));
});

authRouter.post('/login', passwordLimiter, async (req, res) => {
  const input = loginSchema.parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const ok = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !user.passwordHash || !ok || user.status !== 'ACTIVE') {
    throw unauthorized('Wrong email or password', 'BAD_CREDENTIALS');
  }
  res.json(await sessionFor(user));
});

/** Staff PIN login on a shared till that already knows its restaurant. */
authRouter.post('/pin-login', pinLimiter, async (req, res) => {
  const input = pinLoginSchema.parse(req.body);
  const restaurant = await prisma.restaurant.findUnique({ where: { slug: input.restaurantSlug } });
  const user = restaurant
    ? await prisma.user.findUnique({
        where: {
          restaurantId_pinHash: {
            restaurantId: restaurant.id,
            pinHash: hashPin(restaurant.id, input.pin),
          },
        },
      })
    : null;
  // Owners and managers sign in with a password; their PIN only approves actions on a till,
  // so a 4-digit guess can never open the back office.
  if (!user || user.status !== 'ACTIVE' || PASSWORD_ROLES.includes(user.role))
    throw unauthorized('Wrong PIN', 'BAD_PIN');
  res.json(await sessionFor(user));
});

/** Rotates the refresh token. Reusing an old one revokes every session of that user. */
authRouter.post('/refresh', async (req, res) => {
  const { refreshToken } = refreshSchema.parse(req.body);
  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash: sha256(refreshToken) },
    include: { user: true },
  });
  if (!stored || stored.expiresAt < new Date() || stored.user.status !== 'ACTIVE') {
    throw unauthorized('Session expired, please sign in again', 'REFRESH_INVALID');
  }

  // Claim the token atomically so two parallel refreshes cannot both succeed.
  const claimed = await prisma.refreshToken.updateMany({
    where: { id: stored.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (claimed.count === 0) {
    await prisma.refreshToken.updateMany({
      where: { userId: stored.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw unauthorized('Session expired, please sign in again', 'REFRESH_REUSED');
  }

  // A group owner stays in the location they switched to, as long as it is still theirs.
  const where = (await mayOpen(stored.user, stored.restaurantId))
    ? stored.restaurantId
    : stored.user.restaurantId;
  res.json(await issueTokens({ ...stored.user, restaurantId: where }));
});

/** Multi-location: the group owner moves this session to another of their locations. */
authRouter.post('/switch', requireAuth, async (req, res) => {
  const { userId } = tenant(req);
  const { restaurantId } = switchSchema.parse(req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.status !== 'ACTIVE') throw unauthorized();
  await assertMayOpen(user, restaurantId);
  res.json(await sessionFor(user, restaurantId));
});

authRouter.post('/logout', async (req, res) => {
  const { refreshToken } = refreshSchema.parse(req.body);
  await prisma.refreshToken.updateMany({
    where: { tokenHash: sha256(refreshToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
  res.status(204).end();
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const { userId, restaurantId } = tenant(req);
  // The restaurant comes from the session, not the user: a group owner may be in another location.
  const [user, current] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { id: true, name: true, role: true, email: true },
    }),
    prisma.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
      select: { id: true, name: true, slug: true, onboardedAt: true, parentId: true },
    }),
  ]);
  // What this role may do right now (Day 26): the screens hide what it may not.
  // And what the plan opens (Day 36), with whether the setup wizard was finished (Day 37).
  const { onboardedAt, ...restaurant } = current;
  const [permissions, access] = await Promise.all([
    permissionsOf(restaurantId, user.role),
    accessFor(restaurantId),
  ]);
  res.json({ ...user, restaurant, permissions, access, onboarded: onboardedAt !== null });
});

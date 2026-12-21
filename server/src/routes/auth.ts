import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  PASSWORD_ROLES,
  loginSchema,
  pinLoginSchema,
  refreshSchema,
  signupSchema,
} from '@dine/shared';
import { env } from '../env.js';
import { conflict, unauthorized } from '../lib/errors.js';
import { ensurePlans, TRIAL_DAYS } from '../lib/plans.js';
import { prisma, type User } from '../lib/prisma.js';
import { permissionsOf } from '../lib/permissions.js';
import { randomSuffix, slugify } from '../lib/slug.js';
import { hashPin, issueTokens, sha256 } from '../lib/tokens.js';
import { accessFor } from '../lib/subscription.js';
import { requireAuth, tenant } from '../middleware/auth.js';

export const authRouter = Router();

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

async function sessionFor(user: User) {
  const [restaurant, tokens] = await Promise.all([
    prisma.restaurant.findUniqueOrThrow({
      where: { id: user.restaurantId },
      select: { id: true, name: true, slug: true },
    }),
    issueTokens(user),
    prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } }),
  ]);
  return {
    user: { id: user.id, name: user.name, role: user.role, email: user.email },
    restaurant,
    ...tokens,
  };
}

/** Owner signup: creates the restaurant, its settings, a trial subscription and the owner. */
authRouter.post('/signup', passwordLimiter, async (req, res) => {
  const input = signupSchema.parse(req.body);

  if (await prisma.user.findUnique({ where: { email: input.email } })) {
    throw conflict('An account with this email already exists', 'EMAIL_TAKEN');
  }

  await ensurePlans();
  const basic = await prisma.plan.findUniqueOrThrow({ where: { code: 'BASIC' } });
  const passwordHash = await bcrypt.hash(input.password, 12);

  let slug = slugify(input.restaurantName);
  if (await prisma.restaurant.findUnique({ where: { slug } })) slug = `${slug}-${randomSuffix()}`;

  const owner = await prisma.$transaction(async (tx) => {
    const restaurant = await tx.restaurant.create({
      data: {
        name: input.restaurantName,
        slug,
        phone: input.phone,
        email: input.email,
        settings: { create: {} },
        subscriptions: {
          create: {
            planId: basic.id,
            status: 'TRIAL',
            trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
          },
        },
      },
    });
    return tx.user.create({
      data: {
        restaurantId: restaurant.id,
        name: input.ownerName,
        role: 'OWNER',
        email: input.email,
        passwordHash,
        phone: input.phone,
      },
    });
  });

  res.status(201).json(await sessionFor(owner));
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

  res.json(await issueTokens(stored.user));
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
  const user = await prisma.user.findFirstOrThrow({
    where: { id: userId, restaurantId },
    select: {
      id: true,
      name: true,
      role: true,
      email: true,
      restaurant: { select: { id: true, name: true, slug: true, onboardedAt: true } },
    },
  });
  // What this role may do right now (Day 26): the screens hide what it may not.
  // And what the plan opens (Day 36), with whether the setup wizard was finished (Day 37).
  const { onboardedAt, ...restaurant } = user.restaurant;
  const [permissions, access] = await Promise.all([
    permissionsOf(restaurantId, user.role),
    accessFor(restaurantId),
  ]);
  res.json({ ...user, restaurant, permissions, access, onboarded: onboardedAt !== null });
});

import { randomBytes } from 'node:crypto';
import { SETUP_LINK_DAYS, type BusinessType } from '@dine/shared';
import { conflict } from './errors.js';
import { ensurePlans } from './plans.js';
import { prisma } from './prisma.js';
import { randomSuffix, slugify } from './slug.js';
import { sha256 } from './tokens.js';

const DAY = 86_400_000;

/**
 * A new restaurant or cafe: its settings, a free trial on Basic (or, with card payments on,
 * its chosen plan waiting for the card) and its owner. Used by the
 * owner's own signup (with a password) and by DineLume's panel (without one: the owner
 * chooses it through a one-time link).
 */
export async function openRestaurant(input: {
  businessType: BusinessType;
  name: string;
  city?: string;
  phone?: string;
  trialDays: number;
  /** With card payments on: no trial, the chosen plan waits for the card (£1 first month). */
  awaitCardOn?: string;
  owner: { name: string; email: string; phone?: string; passwordHash: string | null };
}) {
  if (await prisma.user.findUnique({ where: { email: input.owner.email } })) {
    throw conflict('An account with this email already exists', 'EMAIL_TAKEN');
  }
  await ensurePlans();
  const basic = await prisma.plan.findUniqueOrThrow({ where: { code: 'BASIC' } });
  const subscription = input.awaitCardOn
    ? { planId: input.awaitCardOn, status: 'INCOMPLETE' as const }
    : {
        planId: basic.id,
        status: 'TRIAL' as const,
        trialEndsAt: new Date(Date.now() + input.trialDays * DAY),
      };

  let slug = slugify(input.name);
  if (await prisma.restaurant.findUnique({ where: { slug } })) slug = `${slug}-${randomSuffix()}`;

  return prisma.$transaction(async (tx) => {
    const restaurant = await tx.restaurant.create({
      data: {
        name: input.name,
        businessType: input.businessType,
        slug,
        city: input.city || null,
        phone: input.phone || input.owner.phone || null,
        email: input.owner.email,
        settings: { create: {} },
        subscriptions: { create: subscription },
      },
    });
    const owner = await tx.user.create({
      data: {
        restaurantId: restaurant.id,
        name: input.owner.name,
        role: 'OWNER',
        email: input.owner.email,
        passwordHash: input.owner.passwordHash,
        phone: input.owner.phone || null,
      },
    });
    return { restaurant, owner };
  });
}

/**
 * A fresh one-time link for a user to choose a password. Only its hash is kept, and making a
 * new one cancels the last. A password already set keeps working until the link is used.
 */
export async function newSetupLink(userId: string) {
  const token = randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + SETUP_LINK_DAYS * DAY);
  await prisma.user.update({
    where: { id: userId },
    data: { setupTokenHash: sha256(token), setupTokenExpiresAt: expiresAt },
  });
  return { token, expiresAt };
}

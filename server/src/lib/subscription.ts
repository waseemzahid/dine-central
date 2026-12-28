import {
  accessOf,
  addMonths,
  featureLabel,
  paidFrom,
  type Access,
  type Feature,
  type SubPaymentMethod,
} from '@dine/shared';
import type { NextFunction, Request, Response } from 'express';
import { tenant } from '../middleware/auth.js';
import { HttpError, notFound } from './errors.js';
import { prisma, type Prisma } from './prisma.js';

type Tx = Prisma.TransactionClient;

/**
 * What a restaurant's plan opens (Day 36). Worked out from the dates on every request, so a
 * trial ends by itself and an approved payment counts from the next tap.
 */
const latest = (tx: Tx, restaurantId: string) =>
  tx.subscription.findFirst({
    where: { restaurantId },
    orderBy: { createdAt: 'desc' },
    include: { plan: { select: { code: true, name: true, features: true } } },
  });

/**
 * A second or third location runs on the first one's plan (multi-location, Premium). If that
 * plan no longer has locations, the extra ones stay readable but cannot start new orders.
 */
export async function accessFor(restaurantId: string, tx: Tx = prisma): Promise<Access> {
  const r = await tx.restaurant.findUnique({
    where: { id: restaurantId },
    select: { parentId: true },
  });
  if (!r?.parentId) return accessOf(await latest(tx, restaurantId));
  const a = accessOf(await latest(tx, r.parentId));
  return a.features.includes('multiLocation') ? a : { ...a, state: 'EXPIRED', canOrder: false };
}

const paymentRequired = (message: string, code: string) => new HttpError(402, message, code);

/**
 * Stops a new order when the trial or the plan is over. Only starting one: guests already at a
 * table can still order, be billed and pay, and everything stays readable.
 */
export async function assertCanOrder(tx: Tx, restaurantId: string) {
  const a = await accessFor(restaurantId, tx);
  if (a.canOrder) return;
  throw paymentRequired(
    a.state === 'SUSPENDED'
      ? 'This account is suspended, so new orders are paused. Please contact DineLume.'
      : a.state === 'AWAITING_CARD'
        ? 'New orders start once the owner adds a card under Plan in the back office (£1 for the first month).'
        : 'The DineLume plan has ended, so new orders are paused. The owner can renew it in the back office under Plan.',
    'SUBSCRIPTION_ENDED',
  );
}

/** Closes a module that is not in the restaurant's plan. Use after requireAuth. */
export function requireFeature(feature: Feature) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const a = await accessFor(tenant(req).restaurantId);
    if (!a.features.includes(feature))
      throw paymentRequired(
        `${featureLabel(feature)} is not in the ${a.plan?.name ?? 'current'} plan. The owner can change it under Plan.`,
        'FEATURE_LOCKED',
      );
    next();
  };
}

/**
 * Switches a paid plan on and returns the paid period. The subscription row is locked, so two
 * payments approved together add up instead of overwriting each other.
 */
export async function activate(
  tx: Tx,
  p: { restaurantId: string; planId: string; months: number },
) {
  await tx.$queryRaw`SELECT id FROM subscriptions WHERE restaurant_id = ${p.restaurantId} FOR UPDATE`;
  const sub = await latest(tx, p.restaurantId);
  if (!sub) throw notFound('This restaurant has no subscription');
  const start = paidFrom(sub);
  const end = addMonths(start, p.months);
  await tx.subscription.update({
    where: { id: sub.id },
    data: { status: 'ACTIVE', planId: p.planId, currentPeriodEnd: end },
  });
  return { start, end };
}

export const paymentShape = {
  id: true,
  months: true,
  amountPaisa: true,
  method: true,
  reference: true,
  status: true,
  note: true,
  decidedAt: true,
  periodStart: true,
  periodEnd: true,
  createdAt: true,
  plan: { select: { id: true, code: true, name: true } },
} as const;

/** A payment typed in by DineLume: already checked, so it counts at once. */
export async function recordPayment(
  restaurantId: string,
  input: {
    planId: string;
    months: number;
    method: SubPaymentMethod;
    amountPaisa: number;
    reference?: string | null;
  },
  by: string,
) {
  return prisma.$transaction(async (tx) => {
    const { start, end } = await activate(tx, { restaurantId, ...input });
    return tx.subscriptionPayment.create({
      data: {
        restaurantId,
        planId: input.planId,
        months: input.months,
        method: input.method,
        amountPaisa: input.amountPaisa,
        reference: input.reference || null,
        status: 'APPROVED',
        decidedBy: by,
        decidedAt: new Date(),
        periodStart: start,
        periodEnd: end,
      },
      select: paymentShape,
    });
  });
}

export async function platformSettings() {
  const s = await prisma.platformSettings.findUnique({ where: { id: 1 } });
  return {
    paymentInfo: s?.paymentInfo ?? '',
    supportPhone: s?.supportPhone ?? '',
    /** Owners may pay by bank transfer (paymentInfo says how). */
    bankTransfer: s?.bankTransfer ?? true,
  };
}

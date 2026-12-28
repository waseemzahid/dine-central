import { planFeatures, submitPaymentSchema } from '@dine/shared';
import { Router } from 'express';
import { conflict, notFound } from '../lib/errors.js';
import { rootOf } from '../lib/locations.js';
import { ensurePlans } from '../lib/plans.js';
import { prisma } from '../lib/prisma.js';
import { stripeOn } from '../lib/stripe.js';
import { accessFor, paymentShape, platformSettings } from '../lib/subscription.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * The restaurant's own plan (Day 36).
 *
 *   GET  /api/subscription            what the plan opens, the plans, how to pay, past payments
 *   POST /api/subscription/payments   "I have paid": waits until DineLume has checked it
 */
export const subscriptionRouter = Router();
subscriptionRouter.use(requireAuth, requireRole('OWNER', 'MANAGER'));

subscriptionRouter.get('/', async (req, res) => {
  // Every location of a group shows (and pays for) the first location's plan.
  const restaurantId = await rootOf(tenant(req).restaurantId);
  await ensurePlans();
  const [access, plans, payments, settings, sub] = await Promise.all([
    accessFor(restaurantId),
    prisma.plan.findMany({ where: { isActive: true }, orderBy: { pricePaisa: 'asc' } }),
    prisma.subscriptionPayment.findMany({
      where: { restaurantId },
      orderBy: { createdAt: 'desc' },
      take: 24,
      select: paymentShape,
    }),
    platformSettings(),
    prisma.subscription.findFirst({
      where: { restaurantId },
      orderBy: { createdAt: 'desc' },
      select: { stripeCustomerId: true, stripeSubscriptionId: true },
    }),
  ]);
  res.json({
    access,
    plans: plans.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      pricePaisa: p.pricePaisa,
      features: planFeatures(p.features),
    })),
    payments,
    ...settings,
    // With bank transfer switched off in the panel, owners are not shown how to pay by it.
    paymentInfo: settings.bankTransfer ? settings.paymentInfo : '',
    /** Card payments through Stripe: on for DineLume, and whether this restaurant has a card. */
    card: {
      enabled: await stripeOn(),
      added: !!sub?.stripeSubscriptionId,
      customer: !!sub?.stripeCustomerId,
    },
  });
});

subscriptionRouter.post('/payments', requireRole('OWNER'), async (req, res) => {
  const { userId } = tenant(req);
  const restaurantId = await rootOf(tenant(req).restaurantId);
  const input = submitPaymentSchema.parse(req.body);
  const plan = await prisma.plan.findFirst({ where: { id: input.planId, isActive: true } });
  if (!plan) throw notFound('That plan is no longer offered');
  const payment = await prisma.$transaction(async (tx) => {
    // The restaurant's row is locked, so a double tap cannot send the same payment twice.
    await tx.$queryRaw`SELECT id FROM restaurants WHERE id = ${restaurantId} FOR UPDATE`;
    const waiting = await tx.subscriptionPayment.count({
      where: { restaurantId, status: 'PENDING' },
    });
    if (waiting) throw conflict('Your last payment is still being checked', 'PAYMENT_WAITING');
    return tx.subscriptionPayment.create({
      data: {
        ...input,
        restaurantId,
        amountPaisa: plan.pricePaisa * input.months,
        submittedById: userId,
      },
      select: paymentShape,
    });
  });
  res.status(201).json(payment);
});

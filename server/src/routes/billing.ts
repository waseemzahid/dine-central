import { FIRST_MONTH_PENCE, addMonths, paidFrom } from '@dine/shared';
import { Router } from 'express';
import type Stripe from 'stripe';
import { z } from 'zod';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors.js';
import { rootOf } from '../lib/locations.js';
import { prisma } from '../lib/prisma.js';
import { priceFor, stripe, stripeKeys, stripeOn, webhooks } from '../lib/stripe.js';
import { publicUrl } from '../lib/whatsapp.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Card payments for the DineLume plan, through Stripe.
 *
 *   POST /api/billing/checkout   a Stripe page to add a card: £1 for the first month after
 *                                sign-up, then the plan's price every month
 *   POST /api/billing/portal     Stripe's own page to change the card, see invoices or cancel
 *   POST /api/billing/plan       move a card-paying restaurant to another plan
 *   POST /api/billing/webhook    Stripe tells us what was paid (signed, no sign-in)
 *
 * The paid-until date only moves forward when Stripe says an invoice was paid, so nothing is
 * opened on the strength of a page the browser came back from.
 */
export const billingRouter = Router();

const DAY = 86_400_000;
/** Stripe needs a trial to end at least two days ahead; anything sooner is charged at once. */
const MIN_TRIAL_MS = 2 * DAY + 3_600_000;

const latest = (restaurantId: string) =>
  prisma.subscription.findFirst({ where: { restaurantId }, orderBy: { createdAt: 'desc' } });

const off = () =>
  new HttpError(
    503,
    'Card payments are not set up yet. Please contact DineLume.',
    'CARD_PAYMENTS_OFF',
  );

// ── Webhook ───────────────────────────────────────────────────────────────────────────────

billingRouter.post('/webhook', async (req, res) => {
  const secret = (await stripeKeys()).webhookSecret;
  if (!secret) throw notFound();
  const raw = (req as typeof req & { rawBody?: Buffer }).rawBody;
  let event: Stripe.Event;
  try {
    event = webhooks().constructEvent(raw ?? '', req.header('stripe-signature') ?? '', secret);
  } catch {
    throw badRequest('The Stripe signature does not match', 'BAD_SIGNATURE');
  }
  await handle(event);
  res.json({ received: true });
});

const idOf = (x: string | { id: string } | null | undefined) =>
  typeof x === 'string' ? x : (x?.id ?? null);
const at = (unix: number) => new Date(unix * 1000);
const later = (a: Date | null, b: Date) => (a && a > b ? a : b);

/** The subscription row a Stripe object belongs to: by its Stripe id, else by our metadata. */
async function rowFor(stripeSubscriptionId: string | null, meta: Stripe.Metadata | null) {
  if (stripeSubscriptionId) {
    const row = await prisma.subscription.findUnique({ where: { stripeSubscriptionId } });
    if (row) return row;
  }
  return meta?.restaurantId ? latest(meta.restaurantId) : null;
}

async function handle(event: Stripe.Event) {
  switch (event.type) {
    case 'checkout.session.completed': {
      const s = event.data.object;
      if (s.mode !== 'subscription') return;
      const row = await rowFor(null, s.metadata);
      if (!row) return;
      const plan = s.metadata?.planId
        ? await prisma.plan.findUnique({ where: { id: s.metadata.planId } })
        : null;
      await prisma.subscription.update({
        where: { id: row.id },
        data: {
          stripeCustomerId: idOf(s.customer),
          stripeSubscriptionId: idOf(s.subscription),
          ...(plan ? { planId: plan.id } : {}),
        },
      });
      return;
    }
    case 'invoice.paid': {
      const inv = event.data.object;
      const details = inv.parent?.subscription_details;
      const row = await rowFor(idOf(details?.subscription), details?.metadata ?? null);
      if (!row) return;
      // The period the invoice pays for: the first month for the £1, then each month after.
      const periods = inv.lines.data.map((l) => l.period);
      const start = at(Math.min(...periods.map((p) => p.start)));
      const end = at(Math.max(...periods.map((p) => p.end)));
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM subscriptions WHERE id = ${row.id} FOR UPDATE`;
        const fresh = await tx.subscription.findUniqueOrThrow({ where: { id: row.id } });
        await tx.subscription.update({
          where: { id: row.id },
          data: {
            status: 'ACTIVE',
            trialEndsAt: null,
            currentPeriodEnd: later(fresh.currentPeriodEnd, end),
            stripeCustomerId: fresh.stripeCustomerId ?? idOf(inv.customer),
            stripeSubscriptionId: fresh.stripeSubscriptionId ?? idOf(details?.subscription),
          },
        });
        if (inv.amount_paid <= 0) return;
        const seen = await tx.subscriptionPayment.findUnique({
          where: { stripeInvoiceId: inv.id },
        });
        if (seen) return; // Stripe sends an event again when it is not sure we got it
        await tx.subscriptionPayment.create({
          data: {
            restaurantId: fresh.restaurantId,
            planId: fresh.planId,
            months: 1,
            amountPaisa: inv.amount_paid,
            method: 'CARD',
            reference: inv.number ?? null,
            status: 'APPROVED',
            decidedBy: 'Stripe',
            decidedAt: new Date(),
            periodStart: start,
            periodEnd: end,
            stripeInvoiceId: inv.id,
          },
        });
      });
      return;
    }
    case 'customer.subscription.updated': {
      const sub = event.data.object;
      const row = await rowFor(sub.id, sub.metadata);
      const planId = sub.metadata?.planId;
      if (!row || !planId || planId === row.planId) return;
      if (await prisma.plan.findUnique({ where: { id: planId } }))
        await prisma.subscription.update({ where: { id: row.id }, data: { planId } });
      return;
    }
    case 'customer.subscription.deleted': {
      // Cancelled: the time already paid for still runs to its end, then orders stop.
      const sub = event.data.object;
      await prisma.subscription.updateMany({
        where: { stripeSubscriptionId: sub.id },
        data: { stripeSubscriptionId: null },
      });
      return;
    }
    default:
      return;
  }
}

// ── The owner's own actions ───────────────────────────────────────────────────────────────

billingRouter.use(requireAuth, requireRole('OWNER'));

const checkoutSchema = z.object({
  planId: z.uuid().optional(),
  /** Where Stripe sends the owner back: the setup wizard right after sign-up, else Plan. */
  returnTo: z.enum(['setup', 'plan']).default('plan'),
});

billingRouter.post('/checkout', async (req, res) => {
  if (!(await stripeOn())) throw off();
  const input = checkoutSchema.parse(req.body ?? {});
  const restaurantId = await rootOf(tenant(req).restaurantId);
  const sub = await latest(restaurantId);
  if (!sub) throw notFound('This restaurant has no subscription');
  if (sub.stripeSubscriptionId)
    throw conflict('Card payments are already set up for this restaurant', 'CARD_ALREADY_ADDED');
  const plan = await prisma.plan.findFirst({
    where: { id: input.planId ?? sub.planId, isActive: true },
  });
  if (!plan) throw notFound('That plan is no longer offered');

  const s = await stripe();
  let customer = sub.stripeCustomerId;
  if (!customer) {
    const [r, owner] = await Promise.all([
      prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId } }),
      prisma.user.findFirst({
        where: { restaurantId, role: 'OWNER' },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    customer = (
      await s.customers.create({
        name: r.name,
        email: owner?.email ?? r.email ?? undefined,
        metadata: { restaurantId },
      })
    ).id;
    await prisma.subscription.update({
      where: { id: sub.id },
      data: { stripeCustomerId: customer },
    });
  }

  // A new sign-up pays £1 now for its first month. A restaurant already on a trial or a paid
  // period is charged from when that runs out, so it never pays twice for the same days.
  const first = sub.status === 'INCOMPLETE';
  const now = new Date();
  const startsBilling = first ? addMonths(now, 1) : paidFrom(sub, now);
  const trial = startsBilling.getTime() - now.getTime() >= MIN_TRIAL_MS;
  const metadata = { restaurantId, planId: plan.id };
  const back = `${publicUrl()}/manage/${input.returnTo}`;

  const session = await s.checkout.sessions.create({
    mode: 'subscription',
    customer,
    client_reference_id: restaurantId,
    line_items: [
      { price: await priceFor(plan), quantity: 1 },
      ...(first
        ? [
            {
              price_data: {
                currency: 'gbp',
                unit_amount: FIRST_MONTH_PENCE,
                product_data: { name: `DineLume ${plan.name}: first month` },
              },
              quantity: 1,
            },
          ]
        : []),
    ],
    subscription_data: {
      metadata,
      ...(trial ? { trial_end: Math.floor(startsBilling.getTime() / 1000) } : {}),
    },
    metadata,
    payment_method_collection: 'always',
    success_url: `${back}?card=added`,
    cancel_url: `${back}?card=cancelled`,
  });
  if (!session.url) throw new Error('Stripe gave no checkout address');
  res.json({ url: session.url });
});

billingRouter.post('/portal', async (req, res) => {
  if (!(await stripeOn())) throw off();
  const sub = await latest(await rootOf(tenant(req).restaurantId));
  if (!sub?.stripeCustomerId) throw notFound('No card has been added yet', 'NO_CARD');
  const portal = await (
    await stripe()
  ).billingPortal.sessions.create({
    customer: sub.stripeCustomerId,
    return_url: `${publicUrl()}/manage/plan`,
  });
  res.json({ url: portal.url });
});

/**
 * Moving up is charged now for the days left in the month, moving down is credited on the next
 * bill (Stripe's proration). In the £1 first month nothing changes until the first bill.
 */
billingRouter.post('/plan', async (req, res) => {
  if (!(await stripeOn())) throw off();
  const { planId } = z.object({ planId: z.uuid() }).parse(req.body);
  const restaurantId = await rootOf(tenant(req).restaurantId);
  const sub = await latest(restaurantId);
  if (!sub?.stripeSubscriptionId) throw notFound('No card has been added yet', 'NO_CARD');
  const plan = await prisma.plan.findFirst({ where: { id: planId, isActive: true } });
  if (!plan) throw notFound('That plan is no longer offered');
  const s = await stripe();
  const current = await s.subscriptions.retrieve(sub.stripeSubscriptionId);
  const item = current.items.data[0];
  if (!item) throw conflict('This Stripe subscription has no plan on it');
  await s.subscriptions.update(sub.stripeSubscriptionId, {
    items: [{ id: item.id, price: await priceFor(plan) }],
    proration_behavior: 'always_invoice',
    metadata: { restaurantId, planId: plan.id },
  });
  await prisma.subscription.update({ where: { id: sub.id }, data: { planId: plan.id } });
  res.json({ ok: true });
});

import Stripe from 'stripe';
import { prisma } from './prisma.js';
import { decrypt } from './secrets.js';

/**
 * Card payments for DineLume plans through Stripe.
 *
 * The keys are typed into DineLume's own panel (Payment methods) and kept encrypted in
 * platform_settings. STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in the environment are the
 * fallback, so a deploy can also set them. Read each time (briefly cached), so a key saved in
 * the panel works at once and tests can turn card payments on and off.
 */
export interface StripeKeys {
  secretKey: string | null;
  webhookSecret: string | null;
  /** Where the secret key came from: the panel, the environment, or nowhere. */
  from: 'panel' | 'env' | null;
}

const CACHE_MS = 10_000;
let cached: { at: number; keys: StripeKeys } | null = null;

/** Forget the cached keys: after the panel saves new ones. */
export function forgetStripeKeys() {
  cached = null;
}

export async function stripeKeys(): Promise<StripeKeys> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.keys;
  const row = await prisma.platformSettings.findUnique({
    where: { id: 1 },
    select: { stripeSecretKey: true, stripeWebhookSecret: true },
  });
  const panelKey = row?.stripeSecretKey ? decrypt(row.stripeSecretKey) : null;
  const panelHook = row?.stripeWebhookSecret ? decrypt(row.stripeWebhookSecret) : null;
  const envKey = process.env.STRIPE_SECRET_KEY || null;
  const keys: StripeKeys = {
    secretKey: panelKey ?? envKey,
    webhookSecret: panelHook ?? (process.env.STRIPE_WEBHOOK_SECRET || null),
    from: panelKey ? 'panel' : envKey ? 'env' : null,
  };
  // Tests change process.env between requests, so only the panel's keys are cached.
  if (panelKey) cached = { at: Date.now(), keys };
  return keys;
}

/** Card payments are on when DineLume has a Stripe secret key. */
export const stripeOn = async () => !!(await stripeKeys()).secretKey;

const clients = new Map<string, Stripe>();
let testClient: Stripe | null = null;

/** A Stripe client for a key (the panel checks a new key with it before saving). */
export function clientFor(key: string): Stripe {
  if (testClient) return testClient;
  let c = clients.get(key);
  if (!c) {
    c = new Stripe(key, { appInfo: { name: 'DineLume' } });
    clients.set(key, c);
  }
  return c;
}

export async function stripe(): Promise<Stripe> {
  if (testClient) return testClient;
  const { secretKey } = await stripeKeys();
  if (!secretKey) throw new Error('No Stripe secret key is set');
  return clientFor(secretKey);
}

/** Tests only: answer Stripe calls from a stand-in instead of api.stripe.com. */
export function setStripeForTests(fake: unknown) {
  testClient = fake as Stripe | null;
}

/** Checking the signature of Stripe's webhook calls needs no API key. */
const verifier = new Stripe('sk_test_signature_check_only');
export const webhooks = () => verifier.webhooks;

/** "test" or "live", from the key itself; shown in the panel. */
export const keyMode = (key: string) => (key.startsWith('sk_live_') ? 'live' : 'test');

/**
 * The monthly Stripe price for a plan. Found by a key made of the plan and its amount, so a
 * price changed in DineLume's panel gets a new Stripe price and the old one is left alone.
 */
export async function priceFor(plan: { code: string; name: string; pricePaisa: number }) {
  const s = await stripe();
  const lookup = `dinelume_${plan.code.toLowerCase()}_${plan.pricePaisa}_gbp_month`;
  const found = await s.prices.list({ lookup_keys: [lookup], active: true, limit: 1 });
  if (found.data[0]) return found.data[0].id;
  const price = await s.prices.create({
    currency: 'gbp',
    unit_amount: plan.pricePaisa,
    recurring: { interval: 'month' },
    lookup_key: lookup,
    product_data: { name: `DineLume ${plan.name}` },
  });
  return price.id;
}

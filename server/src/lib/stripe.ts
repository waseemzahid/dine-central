import Stripe from 'stripe';

/**
 * Card payments for DineLume plans through Stripe. Switched on by STRIPE_SECRET_KEY (see
 * env.ts); read from the environment each time, so tests can turn it on and off.
 */
export const stripeOn = () => !!process.env.STRIPE_SECRET_KEY;

let client: Stripe | null = null;
let testClient: Stripe | null = null;

export function stripe(): Stripe {
  if (testClient) return testClient;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY is not set');
  client ??= new Stripe(key, { appInfo: { name: 'DineLume' } });
  return client;
}

/** Tests only: answer Stripe calls from a stand-in instead of api.stripe.com. */
export function setStripeForTests(fake: unknown) {
  testClient = fake as Stripe | null;
}

/** Checking the signature of Stripe's webhook calls needs no API key. */
const verifier = new Stripe('sk_test_signature_check_only');
export const webhooks = () => verifier.webhooks;

/**
 * The monthly Stripe price for a plan. Found by a key made of the plan and its amount, so a
 * price changed in DineLume's panel gets a new Stripe price and the old one is left alone.
 */
export async function priceFor(plan: { code: string; name: string; pricePaisa: number }) {
  const s = stripe();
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

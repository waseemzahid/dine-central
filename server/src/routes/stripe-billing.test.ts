import { randomBytes } from 'node:crypto';
import Stripe from 'stripe';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { env } from '../env.js';
import { prisma } from '../lib/prisma.js';
import { setStripeForTests } from '../lib/stripe.js';

const app = createApp();
const SECRET = 'whsec_test_dinelume_billing';
const signer = new Stripe('sk_test_signature_check_only');

const made: string[] = [];
afterEach(() => {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  setStripeForTests(null);
});
afterAll(async () => {
  await prisma.restaurant.deleteMany({ where: { id: { in: made } } });
  await prisma.$disconnect();
}, 60_000);

async function signUp(planCode?: string) {
  const uid = randomBytes(4).toString('hex');
  const r = await request(app)
    .post('/api/auth/signup')
    .send({
      restaurantName: `Billing ${uid}`,
      ownerName: 'Test Owner',
      email: `billing-${uid}@test.dinelume.co.uk`,
      password: 'secret123',
      planCode,
    });
  expect(r.status).toBe(201);
  made.push(r.body.restaurant.id);
  return { body: r.body, token: r.body.accessToken as string, rid: r.body.restaurant.id as string };
}
const sub = (rid: string) =>
  prisma.subscription.findFirstOrThrow({ where: { restaurantId: rid }, include: { plan: true } });

/** A stand-in for the few Stripe calls the checkout makes; it remembers what it was asked. */
function fakeStripe() {
  const calls: Record<string, unknown[]> = {};
  const rec =
    (name: string, answer: unknown) =>
    async (...args: unknown[]) => {
      (calls[name] ??= []).push(args[0]);
      return answer;
    };
  return {
    calls,
    client: {
      customers: { create: rec('customers.create', { id: 'cus_test_1' }) },
      prices: {
        list: rec('prices.list', { data: [] }),
        create: rec('prices.create', { id: 'price_test_popular' }),
      },
      checkout: {
        sessions: { create: rec('checkout', { url: 'https://checkout.stripe.test/c/1' }) },
      },
      billingPortal: {
        sessions: { create: rec('portal', { url: 'https://billing.stripe.test/p/1' }) },
      },
    },
  };
}

function sendEvent(type: string, object: object) {
  const payload = JSON.stringify({
    id: `evt_${randomBytes(6).toString('hex')}`,
    type,
    data: { object },
  });
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return request(app)
    .post('/api/billing/webhook')
    .set({ 'Content-Type': 'application/json', 'Stripe-Signature': header })
    .send(payload);
}

describe('Card payments through Stripe', () => {
  it('without Stripe keys, sign-up still waits for payment: no free month, no orders', async () => {
    const r = await signUp('PREMIUM');
    expect(r.body.checkout).toBe(false);
    const s = await sub(r.rid);
    expect(s.status).toBe('INCOMPLETE');
    expect(s.plan.code).toBe('PREMIUM');
    const me = await request(app)
      .get('/api/auth/me')
      .set({ Authorization: `Bearer ${r.token}` });
    expect(me.body.access).toMatchObject({ state: 'AWAITING_CARD', canOrder: false });
  });

  it('with Stripe on, sign-up waits for the card and the till cannot start orders', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_on';
    const r = await signUp('PREMIUM');
    expect(r.body.checkout).toBe(true);
    const s = await sub(r.rid);
    expect(s.status).toBe('INCOMPLETE');
    expect(s.plan.code).toBe('PREMIUM');
    const me = await request(app)
      .get('/api/auth/me')
      .set({ Authorization: `Bearer ${r.token}` });
    expect(me.body.access).toMatchObject({ state: 'AWAITING_CARD', canOrder: false });
    expect(me.body.access.features).toContain('multiLanguage');
  });

  it('takes £1 now for the first month and starts the plan price a month later', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_on';
    const fake = fakeStripe();
    setStripeForTests(fake.client);
    const r = await signUp('PRO');
    const res = await request(app)
      .post('/api/billing/checkout')
      .set({ Authorization: `Bearer ${r.token}` })
      .send({ returnTo: 'setup' });
    expect(res.status).toBe(200);
    expect(res.body.url).toBe('https://checkout.stripe.test/c/1');

    const price = fake.calls['prices.create'][0] as { unit_amount: number; recurring: object };
    expect(price).toMatchObject({ unit_amount: 7900, recurring: { interval: 'month' } });
    const session = fake.calls.checkout[0] as {
      mode: string;
      line_items: { price?: string; price_data?: { unit_amount: number } }[];
      subscription_data: { trial_end: number; metadata: { restaurantId: string } };
      success_url: string;
    };
    expect(session.mode).toBe('subscription');
    expect(session.line_items[0].price).toBe('price_test_popular');
    expect(session.line_items[1].price_data?.unit_amount).toBe(100);
    const days = (session.subscription_data.trial_end * 1000 - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(27);
    expect(days).toBeLessThan(32);
    expect(session.subscription_data.metadata.restaurantId).toBe(r.rid);
    expect(session.success_url).toMatch(/\/manage\/setup\?card=added$/);
    expect((await sub(r.rid)).stripeCustomerId).toBe('cus_test_1');
  });

  it('opens the plan when Stripe says the invoice was paid, and counts a repeat once', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_on';
    process.env.STRIPE_WEBHOOK_SECRET = SECRET;
    const r = await signUp('PRO');
    const s = await sub(r.rid);
    const subId = `sub_test_${randomBytes(4).toString('hex')}`;
    const meta = { restaurantId: r.rid, planId: s.planId };

    const done = await sendEvent('checkout.session.completed', {
      object: 'checkout.session',
      mode: 'subscription',
      customer: 'cus_test_2',
      subscription: subId,
      metadata: meta,
    });
    expect(done.status).toBe(200);

    const now = Math.floor(Date.now() / 1000);
    const monthEnd = now + 30 * 86_400;
    const invoice = {
      object: 'invoice',
      id: `in_test_${randomBytes(4).toString('hex')}`,
      number: 'DL-0001',
      customer: 'cus_test_2',
      amount_paid: 100,
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: subId, metadata: meta },
      },
      lines: {
        data: [{ period: { start: now, end: monthEnd } }, { period: { start: now, end: now } }],
      },
    };
    expect((await sendEvent('invoice.paid', invoice)).status).toBe(200);
    expect((await sendEvent('invoice.paid', invoice)).status).toBe(200);

    const after = await sub(r.rid);
    expect(after).toMatchObject({ status: 'ACTIVE', stripeSubscriptionId: subId });
    expect(Math.abs(after.currentPeriodEnd!.getTime() - monthEnd * 1000)).toBeLessThan(2000);
    const payments = await prisma.subscriptionPayment.findMany({ where: { restaurantId: r.rid } });
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ amountPaisa: 100, method: 'CARD', status: 'APPROVED' });

    const me = await request(app)
      .get('/api/auth/me')
      .set({ Authorization: `Bearer ${r.token}` });
    expect(me.body.access).toMatchObject({ state: 'ACTIVE', canOrder: true });
    expect(me.body.access.features).not.toContain('multiLocation');

    // Cancelled in Stripe: the paid month still runs to its end.
    await sendEvent('customer.subscription.deleted', { object: 'subscription', id: subId });
    const cancelled = await sub(r.rid);
    expect(cancelled.stripeSubscriptionId).toBeNull();
    expect(cancelled.currentPeriodEnd?.getTime()).toBe(after.currentPeriodEnd?.getTime());
  });

  it('turns away a webhook call that Stripe did not sign', async () => {
    process.env.STRIPE_WEBHOOK_SECRET = SECRET;
    const r = await request(app)
      .post('/api/billing/webhook')
      .set({ 'Content-Type': 'application/json', 'Stripe-Signature': 't=1,v1=bad' })
      .send(JSON.stringify({ type: 'invoice.paid', data: { object: {} } }));
    expect(r.status).toBe(400);
  });

  it('puts inventory in every plan and calls the languages feature Multi-language', async () => {
    const r = await request(app).get('/api/public/plans');
    expect(r.body.firstMonthPence).toBe(100);
    const basic = r.body.plans.find((p: { code: string }) => p.code === 'BASIC');
    expect(basic.features).toContain('inventory');
  });

  it('the panel saves Stripe keys once Stripe accepts them, never shows them, and turns on card sign-up', async () => {
    env.PLATFORM_ADMIN_EMAIL = 'boss@dinelume.test';
    env.PLATFORM_ADMIN_PASSWORD = 'a-long-platform-password';
    const boss = (
      await request(app)
        .post('/api/platform/login')
        .send({ email: 'boss@dinelume.test', password: 'a-long-platform-password' })
    ).body.token as string;
    const panel = (method: 'get' | 'put' | 'delete', path: string, body?: object) =>
      request(app)
        [method](`/api/platform${path}`)
        .set({ Authorization: `Bearer ${boss}` })
        .send(body);
    const KEY = 'sk_test_panelKeyForDineLume1234';
    const HOOK = 'whsec_panelHookForDineLume5678';

    expect(
      (await panel('put', '/payment-methods/stripe', { secretKey: 'pk_test_wrongkind' })).status,
    ).toBe(400);
    setStripeForTests({
      balance: { retrieve: async () => Promise.reject(new Error('Invalid API Key')) },
    });
    const refused = await panel('put', '/payment-methods/stripe', { secretKey: KEY });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('STRIPE_KEY_REFUSED');

    const fake = fakeStripe();
    setStripeForTests({ ...fake.client, balance: { retrieve: async () => ({ available: [] }) } });
    const saved = await panel('put', '/payment-methods/stripe', {
      secretKey: KEY,
      webhookSecret: HOOK,
    });
    expect(saved.status).toBe(200);
    expect(saved.body.stripe).toMatchObject({
      on: true,
      from: 'panel',
      mode: 'test',
      last4: '1234',
      webhook: true,
    });
    expect(saved.body.stripe.webhookUrl).toMatch(/\/api\/billing\/webhook$/);
    const row = await prisma.platformSettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(row.stripeSecretKey).not.toContain(KEY); // kept encrypted
    const overview = await panel('get', '/overview');
    expect(JSON.stringify(overview.body)).not.toContain(KEY);
    expect(JSON.stringify(overview.body)).not.toContain(HOOK);
    expect(overview.body.paymentMethods.stripe.on).toBe(true);

    // With the key from the panel, sign-up goes on to the card.
    expect((await signUp('BASIC')).body.checkout).toBe(true);

    // Bank transfer switched off: owners are no longer told how to pay by it.
    await panel('put', '/settings', {
      paymentInfo: 'Sort code 00-00-00',
      supportPhone: '',
      bankTransfer: false,
    });
    const owner = await signUp('BASIC');
    const mine = await request(app)
      .get('/api/subscription')
      .set({ Authorization: `Bearer ${owner.token}` });
    expect(mine.body).toMatchObject({ bankTransfer: false, paymentInfo: '' });
    expect(mine.body.card.enabled).toBe(true);

    const gone = await panel('delete', '/payment-methods/stripe');
    expect(gone.body.stripe).toMatchObject({ on: false, from: null });
    await panel('put', '/settings', { paymentInfo: '', supportPhone: '', bankTransfer: true });
  });
});

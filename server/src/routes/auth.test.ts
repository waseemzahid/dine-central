import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();
const uid = () => randomBytes(4).toString('hex');

async function signup(name = `Test Kitchen ${uid()}`) {
  const email = `owner-${uid()}@test.dinecentral.pk`;
  const res = await request(app)
    .post('/api/auth/signup')
    .send({ restaurantName: name, ownerName: 'Test Owner', email, password: 'secret123' });
  expect(res.status).toBe(201);
  return { ...res.body, email };
}

describe('auth (Day 3)', () => {
  let owner: Awaited<ReturnType<typeof signup>>;

  beforeAll(async () => {
    owner = await signup();
    // Add a cashier with PIN 4321 through the staff API, as an owner would.
    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Test Cashier', role: 'CASHIER', pin: '4321' });
    expect(res.status).toBe(201);
  });

  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { name: { startsWith: 'Test Kitchen' } } });
    await prisma.$disconnect();
  });

  it('health check returns OK', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('OK');
  });

  it('signup creates a restaurant with settings, and the plan waits for payment', async () => {
    expect(owner.user.role).toBe('OWNER');
    const restaurant = await prisma.restaurant.findUniqueOrThrow({
      where: { id: owner.restaurant.id },
      include: { settings: true, subscriptions: true },
    });
    expect(restaurant.settings).toMatchObject({
      currency: 'GBP',
      currencySymbol: '£',
      taxLabel: 'VAT',
      taxRateBp: 2000,
      pricesIncludeTax: true,
      timezone: 'Europe/London',
    });
    // No free month: nothing opens until the owner pays (card, or a transfer DineLume approves).
    expect(restaurant.subscriptions[0].status).toBe('INCOMPLETE');
  });

  it('rejects a duplicate email', async () => {
    const res = await request(app).post('/api/auth/signup').send({
      restaurantName: 'Test Kitchen dup',
      ownerName: 'Duplicate Owner',
      email: owner.email,
      password: 'secret123',
    });
    expect(res.status).toBe(409);
  });

  it('logs in with email and password, and rejects a wrong password', async () => {
    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: owner.email, password: 'secret123' });
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();

    const bad = await request(app)
      .post('/api/auth/login')
      .send({ email: owner.email, password: 'wrong-pass' });
    expect(bad.status).toBe(401);
  });

  it('logs a cashier in with a 4-digit PIN', async () => {
    const res = await request(app)
      .post('/api/auth/pin-login')
      .send({ restaurantSlug: owner.restaurant.slug, pin: '4321' });
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('CASHIER');

    const wrong = await request(app)
      .post('/api/auth/pin-login')
      .send({ restaurantSlug: owner.restaurant.slug, pin: '0000' });
    expect(wrong.status).toBe(401);
  });

  it('refuses a second staff member with the same PIN', async () => {
    const res = await request(app)
      .post('/api/staff')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ name: 'Another', role: 'WAITER', pin: '4321' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PIN_TAKEN');
  });

  it('DONE WHEN: a cashier token is refused on an owner-only route', async () => {
    const cashier = await request(app)
      .post('/api/auth/pin-login')
      .send({ restaurantSlug: owner.restaurant.slug, pin: '4321' });

    const asCashier = await request(app)
      .patch('/api/settings')
      .set('Authorization', `Bearer ${cashier.body.accessToken}`)
      .send({ serviceChargeBp: 500 });
    expect(asCashier.status).toBe(403);

    const asOwner = await request(app)
      .patch('/api/settings')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send({ serviceChargeBp: 500 });
    expect(asOwner.status).toBe(200);
    expect(asOwner.body.serviceChargeBp).toBe(500);
  });

  it('rejects requests without a token', async () => {
    expect((await request(app).get('/api/staff')).status).toBe(401);
    expect(
      (await request(app).get('/api/staff').set('Authorization', 'Bearer not-a-token')).status,
    ).toBe(401);
  });

  it('rotates refresh tokens and revokes all sessions when an old one is reused', async () => {
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: owner.email, password: 'secret123' });
    const first = login.body.refreshToken;

    const rotated = await request(app).post('/api/auth/refresh').send({ refreshToken: first });
    expect(rotated.status).toBe(200);
    expect(rotated.body.refreshToken).not.toBe(first);

    const reuse = await request(app).post('/api/auth/refresh').send({ refreshToken: first });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('REFRESH_REUSED');

    // The token issued by the rotation is now revoked too.
    const after = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: rotated.body.refreshToken });
    expect(after.status).toBe(401);
  });

  it('keeps tenants apart: one owner cannot list another restaurant’s staff', async () => {
    const other = await signup();
    const res = await request(app)
      .get('/api/staff')
      .set('Authorization', `Bearer ${other.accessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.map((s: { name: string }) => s.name)).toEqual(['Test Owner']);
  });
});

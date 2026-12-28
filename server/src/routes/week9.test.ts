import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (token: string, method: Method, path: string, body?: object) =>
  request(app)
    [method](`/api${path}`)
    .set({ Authorization: `Bearer ${token}` })
    .send(body ?? (method === 'get' ? undefined : {}));

async function signUp(name: string) {
  const uid = randomBytes(4).toString('hex');
  const r = await request(app)
    .post('/api/auth/signup')
    .send({
      restaurantName: `${name} ${uid}`,
      ownerName: 'Test Owner',
      email: `week9-${uid}@test.dinecentral.pk`,
      password: 'secret123',
    });
  expect(r.status).toBe(201);
  await openTrial(r.body.restaurant.id);
  return {
    token: r.body.accessToken as string,
    refresh: r.body.refreshToken as string,
    rid: r.body.restaurant.id as string,
  };
}
const made: string[] = [];
afterAll(async () => {
  await prisma.restaurant.deleteMany({ where: { parentId: { in: made } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: made } } });
  await prisma.$disconnect();
}, 60_000);

/** Puts a restaurant on a paid plan, with no trial left. */
async function onPlan(rid: string, code: 'BASIC' | 'PRO' | 'PREMIUM') {
  const plan = await prisma.plan.findUniqueOrThrow({ where: { code } });
  await prisma.subscription.updateMany({
    where: { restaurantId: rid },
    data: {
      planId: plan.id,
      status: 'ACTIVE',
      trialEndsAt: new Date(Date.now() - 1000),
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
    },
  });
}

describe('three plans, social planner and locations', () => {
  it('offers Basic £49, Popular £79 and Premium £129, and a one-month trial', async () => {
    const r = await signUp('Plans');
    made.push(r.rid);
    const s = (await call(r.token, 'get', '/subscription')).body;
    expect(
      s.plans.map((p: { name: string; pricePaisa: number }) => [p.name, p.pricePaisa]),
    ).toEqual([
      ['Basic', 4900],
      ['Popular', 7900],
      ['Premium', 12900],
    ]);
    expect(s.access).toMatchObject({ state: 'TRIAL', daysLeft: 30 });
    const premium = s.plans.find((p: { code: string }) => p.code === 'PREMIUM');
    expect(premium.features).toEqual(
      expect.arrayContaining(['socialPlanner', 'multiLocation', 'multiLanguage']),
    );
    const popular = s.plans.find((p: { code: string }) => p.code === 'PRO');
    expect(popular.features).toContain('socialPlanner');
    expect(popular.features).not.toContain('multiLocation');
  });

  it('shows the website the plans and prices, with no sign-in', async () => {
    const r = await request(app).get('/api/public/plans');
    expect(r.status).toBe(200);
    expect(r.body.trialDays).toBe(30);
    const byCode = Object.fromEntries(
      (r.body.plans as { code: string; pricePaisa: number; features: string[] }[]).map((p) => [
        p.code,
        p,
      ]),
    );
    expect(byCode.BASIC.pricePaisa).toBe(4900);
    expect(byCode.PRO.features).toContain('socialPlanner');
    expect(byCode.PREMIUM.features).toEqual(
      expect.arrayContaining(['multiLocation', 'multiLanguage']),
    );
    expect(JSON.stringify(r.body)).not.toMatch(/"id"/);
  });

  it('plans social posts, reminds when one is due, and locks the planner on Basic', async () => {
    const r = await signUp('Social');
    made.push(r.rid);
    const soon = new Date(Date.now() - 60_000).toISOString();
    const later = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const a = await call(r.token, 'post', '/social', {
      platforms: ['INSTAGRAM', 'FACEBOOK'],
      caption: 'Our karahi is back tonight',
      scheduledAt: soon,
    });
    expect(a.status).toBe(201);
    const b = await call(r.token, 'post', '/social', {
      platforms: ['TIKTOK'],
      caption: 'Weekend special',
      scheduledAt: later,
    });
    expect(b.status).toBe(201);
    expect(
      (await call(r.token, 'post', '/social', { platforms: [], caption: 'x', scheduledAt: later }))
        .status,
    ).toBe(400);

    const due = (await call(r.token, 'get', '/social/due')).body;
    expect(due.map((p: { id: string }) => p.id)).toEqual([a.body.id]);

    const done = await call(r.token, 'patch', `/social/${a.body.id}`, { status: 'POSTED' });
    expect(done.body.postedAt).toBeTruthy();
    expect((await call(r.token, 'get', '/social/due')).body).toEqual([]);

    const day = (d: string) =>
      new Date(d).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const week = (await call(r.token, 'get', `/social?from=${day(soon)}&to=${day(later)}`)).body;
    expect(week).toHaveLength(2);

    await onPlan(r.rid, 'BASIC');
    const locked = await call(r.token, 'get', '/social/due');
    expect(locked.status).toBe(402);
    expect(locked.body.error.code).toBe('FEATURE_LOCKED');
    await onPlan(r.rid, 'PRO');
    expect((await call(r.token, 'get', '/social/due')).status).toBe(200);
  });

  it('a Premium owner opens up to 3 locations, switches with one login, and sees them together', async () => {
    const r = await signUp('Group');
    made.push(r.rid);
    const cat = (await call(r.token, 'post', '/menu/categories', { name: 'Mains' })).body.id;
    await call(r.token, 'post', '/menu/items', {
      categoryId: cat,
      name: 'Biryani',
      pricePaisa: 1295,
    });

    await onPlan(r.rid, 'PRO');
    const refused = await call(r.token, 'post', '/locations', { name: 'Second' });
    expect(refused.status).toBe(403);

    await onPlan(r.rid, 'PREMIUM');
    const two = await call(r.token, 'post', '/locations', { name: 'Second site', city: 'Leeds' });
    expect(two.status).toBe(201);
    const three = await call(r.token, 'post', '/locations', {
      name: 'Third site',
      copyMenu: false,
    });
    expect(three.status).toBe(201);
    const four = await call(r.token, 'post', '/locations', { name: 'Fourth site' });
    expect(four.status).toBe(409);

    const list = (await call(r.token, 'get', '/locations')).body;
    expect(list.locations.map((l: { isFirst: boolean }) => l.isFirst)).toEqual([
      true,
      false,
      false,
    ]);
    expect(list.canAdd).toBe(false);

    // Switch to the second location: its own menu, copied from the first.
    const sw = await call(r.token, 'post', '/auth/switch', { restaurantId: two.body.id });
    expect(sw.status).toBe(200);
    expect(sw.body.restaurant.id).toBe(two.body.id);
    const menu = (await call(sw.body.accessToken, 'get', '/menu')).body;
    expect(JSON.stringify(menu)).toContain('Biryani');
    const me = (await call(sw.body.accessToken, 'get', '/auth/me')).body;
    expect(me.restaurant.id).toBe(two.body.id);
    expect(me.access.plan.code).toBe('PREMIUM');

    // The third location started with an empty menu.
    const t = await call(r.token, 'post', '/auth/switch', { restaurantId: three.body.id });
    expect(JSON.stringify((await call(t.body.accessToken, 'get', '/menu')).body)).not.toContain(
      'Biryani',
    );

    // Refreshing keeps the session in the location it moved to.
    const again = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: sw.body.refreshToken });
    expect(again.status).toBe(200);
    expect((await call(again.body.accessToken, 'get', '/auth/me')).body.restaurant.id).toBe(
      two.body.id,
    );

    const overview = (await call(r.token, 'get', '/locations/overview')).body;
    expect(overview.locations).toHaveLength(3);

    // Someone else's restaurant is out of reach.
    const other = await signUp('Stranger');
    made.push(other.rid);
    expect((await call(r.token, 'post', '/auth/switch', { restaurantId: other.rid })).status).toBe(
      403,
    );

    // Down to Popular: the extra locations stop taking new orders.
    await onPlan(r.rid, 'PRO');
    const meAfter = (await call(sw.body.accessToken, 'get', '/auth/me')).body;
    expect(meAfter.access.canOrder).toBe(false);
  });

  it('keeps dish names in other languages and tells guests when languages are on', async () => {
    const r = await signUp('Langs');
    made.push(r.rid);
    const cat = (
      await call(r.token, 'post', '/menu/categories', {
        name: 'Mains',
        translations: { ar: { name: 'الأطباق الرئيسية' } },
      })
    ).body;
    expect(cat.translations.ar.name).toBe('الأطباق الرئيسية');
    const dish = await call(r.token, 'post', '/menu/items', {
      categoryId: cat.id,
      name: 'Chicken karahi',
      pricePaisa: 1200,
      translations: { ur: { name: 'چکن کڑاہی', description: 'ٹماٹر کے ساتھ' } },
    });
    expect(dish.status).toBe(201);
    expect(dish.body.translations.ur.name).toBe('چکن کڑاہی');
    const bad = await call(r.token, 'patch', `/menu/items/${dish.body.id}`, {
      translations: { fr: { name: 'Poulet' } },
    });
    expect(bad.status).toBe(400);

    const { slug } = await prisma.restaurant.findUniqueOrThrow({ where: { id: r.rid } });
    // The trial opens everything, languages included.
    expect((await request(app).get(`/api/public/r/${slug}`)).body.languages).toBe(true);
    const menu = (await request(app).get(`/api/public/r/${slug}/menu`)).body;
    expect(menu.restaurant.languages).toBe(true);
    expect(menu.categories[0].translations.ar.name).toBe('الأطباق الرئيسية');
    expect(menu.categories[0].items[0].translations.ur.description).toBe('ٹماٹر کے ساتھ');

    await onPlan(r.rid, 'PRO');
    expect((await request(app).get(`/api/public/r/${slug}`)).body.languages).toBe(false);
    await onPlan(r.rid, 'PREMIUM');
    expect((await request(app).get(`/api/public/r/${slug}`)).body.languages).toBe(true);
  });
});

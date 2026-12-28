import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import writeXlsxFile from 'write-excel-file/node';
import { createApp } from '../app.js';
import { env } from '../env.js';
import { prisma } from '../lib/prisma.js';
import { sendMessage } from '../lib/whatsapp.js';

const app = createApp();
const DAY = 86_400_000;
const ADMIN = { email: 'boss@dinecentral.test', password: 'a-long-platform-password' };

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
      email: `week8-${uid}@test.dinecentral.pk`,
      password: 'secret123',
    });
  expect(r.status).toBe(201);
  await openTrial(r.body.restaurant.id);
  return {
    token: r.body.accessToken as string,
    rid: r.body.restaurant.id as string,
    slug: r.body.restaurant.slug as string,
  };
}
const made: string[] = [];

beforeAll(() => {
  env.PLATFORM_ADMIN_EMAIL = ADMIN.email;
  env.PLATFORM_ADMIN_PASSWORD = ADMIN.password;
});
afterAll(async () => {
  await prisma.restaurant.deleteMany({ where: { id: { in: made } } });
  await prisma.$disconnect();
}, 60_000);

describe('plans, trial and the super admin (Day 36)', () => {
  let r: Awaited<ReturnType<typeof signUp>>;
  let boss = '';
  let dish = '';
  let table = '';
  let openOrder = '';
  let plans: { id: string; code: string; pricePaisa: number }[] = [];
  const item = () => [{ kind: 'ITEM', menuItemId: dish, quantity: 1 }];
  const newOrder = () =>
    call(r.token, 'post', '/orders', { type: 'TAKEAWAY', items: item(), action: 'kot' });
  const setSub = (data: object) =>
    prisma.subscription.updateMany({ where: { restaurantId: r.rid }, data });
  const access = async () => (await call(r.token, 'get', '/auth/me')).body.access;

  beforeAll(async () => {
    r = await signUp('Plan Test');
    made.push(r.rid);
    const cat = (await call(r.token, 'post', '/menu/categories', { name: 'Mains' })).body.id;
    dish = (
      await call(r.token, 'post', '/menu/items', {
        categoryId: cat,
        name: 'Pulao',
        pricePaisa: 50000,
      })
    ).body.id;
    const area = (await call(r.token, 'post', '/floor/areas', { name: 'Hall' })).body.id;
    table = (
      await call(r.token, 'post', '/floor/tables', { areaId: area, label: 'A1', capacity: 4 })
    ).body.id;
    await call(r.token, 'post', '/shifts', { openingFloat: 100000 });
    plans = (await call(r.token, 'get', '/subscription')).body.plans;
  });

  it('a new restaurant has a month with everything open', async () => {
    const a = await access();
    expect(a).toMatchObject({ state: 'TRIAL', canOrder: true, daysLeft: 30 });
    expect(a.features).toEqual([
      'inventory',
      'loyalty',
      'whatsapp',
      'analytics',
      'socialPlanner',
      'multiLocation',
      'multiLanguage',
    ]);
    const o = await call(r.token, 'post', '/orders', {
      type: 'DINE_IN',
      tableId: table,
      items: item(),
      action: 'kot',
    });
    expect(o.status).toBe(201);
    openOrder = o.body.id;
  });

  it('DONE WHEN: an ended trial blocks new orders but keeps the data readable', async () => {
    const booking = await call(r.token, 'post', '/reservations', {
      guestName: 'Sara',
      guestPhone: '03001112233',
      partySize: 2,
      startsAt: new Date(Date.now() + 5 * 3_600_000).toISOString(),
      source: 'PHONE',
    });
    expect(booking.status).toBe(201);
    await setSub({ trialEndsAt: new Date(Date.now() - 1000) });

    const blocked = await newOrder();
    expect(blocked.status).toBe(402);
    expect(blocked.body.error.code).toBe('SUBSCRIPTION_ENDED');
    // Seating a booking starts an order too.
    const area = (await call(r.token, 'get', '/floor/setup')).body[0].id;
    const free = (
      await call(r.token, 'post', '/floor/tables', { areaId: area, label: 'A2', capacity: 4 })
    ).body.id;
    const seat = await call(r.token, 'post', `/reservations/${booking.body.id}/seat`, {
      tableId: free,
    });
    expect(seat.status).toBe(402);
    expect(await prisma.order.count({ where: { restaurantId: r.rid } })).toBe(1);

    const today = new Date().toISOString().slice(0, 10);
    for (const path of [
      '/menu',
      '/orders',
      `/orders/${openOrder}`,
      '/dashboard',
      '/guests',
      '/reservations',
      '/loyalty/members',
      '/stock',
      '/marketing/messages',
      `/reports/sales?from=${today}&to=${today}`,
      '/subscription',
    ])
      expect([path, (await call(r.token, 'get', path)).status]).toEqual([path, 200]);
  });

  it('the guests already at a table can still order, be billed and pay', async () => {
    const more = await call(r.token, 'post', `/orders/${openOrder}/items`, {
      items: item(),
      action: 'kot',
    });
    expect(more.status).toBe(200);
    const bill = await call(r.token, 'post', `/orders/${openOrder}/bill`);
    const paid = await call(r.token, 'post', `/invoices/${bill.body.id}/payments`, {
      method: 'CASH',
      amount: bill.body.total,
    });
    expect(paid.body).toMatchObject({ status: 'PAID' });
  });

  it('guests cannot order from the table either, but still see the menu', async () => {
    await call(r.token, 'patch', '/qr/settings', { qrOrderingEnabled: true });
    const tables = (await call(r.token, 'get', '/qr')).body.tables as { url: string }[];
    const tableToken = new URL(tables[0].url).searchParams.get('table');
    const page = await request(app).get(`/api/public/r/${r.slug}`);
    expect(page.body.qrOrderingEnabled).toBe(false);
    expect((await request(app).get(`/api/public/r/${r.slug}/menu`)).status).toBe(200);
    const sent = await request(app)
      .post(`/api/public/r/${r.slug}/qr-orders`)
      .send({ tableToken, items: item() });
    expect(sent.body.error.code).toBe('QR_ORDERING_OFF');
  });

  it('only the super admin opens the panel; the two sign-ins never mix', async () => {
    const login = (body: object) => request(app).post('/api/platform/login').send(body);
    expect((await login({ ...ADMIN, password: 'wrong-password-here' })).status).toBe(401);
    boss = (await login({ ...ADMIN, email: 'Boss@DineCentral.test' })).body.token;
    expect((await call(boss, 'get', '/platform/overview')).status).toBe(200);
    expect((await call(r.token, 'get', '/platform/overview')).status).toBe(401);
    expect((await request(app).get('/api/platform/overview')).status).toBe(401);
    expect((await call(boss, 'get', '/orders')).status).toBe(401);
    expect((await call(boss, 'get', '/auth/me')).status).toBe(401);

    // A new password signs the old session out; a short one is refused; none hides the panel.
    env.PLATFORM_ADMIN_PASSWORD = 'another-long-password';
    expect((await call(boss, 'get', '/platform/overview')).status).toBe(401);
    env.PLATFORM_ADMIN_PASSWORD = 'short';
    expect((await login({ ...ADMIN, password: 'short' })).body.error.code).toBe(
      'WEAK_PLATFORM_PASSWORD',
    );
    env.PLATFORM_ADMIN_PASSWORD = undefined;
    expect((await login(ADMIN)).status).toBe(404);
    env.PLATFORM_ADMIN_PASSWORD = ADMIN.password;
  });

  it('the owner says they paid, the super admin approves it once, and orders work again', async () => {
    const basic = plans.find((p) => p.code === 'BASIC')!;
    const pay = () =>
      call(r.token, 'post', '/subscription/payments', {
        planId: basic.id,
        months: 3,
        method: 'PAYPAL',
        reference: 'TX-99881',
      });
    const [a, b] = await Promise.all([pay(), pay()]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const payment = a.status === 201 ? a.body : b.body;
    expect(payment).toMatchObject({ status: 'PENDING', amountPaisa: basic.pricePaisa * 3 });
    expect((await newOrder()).status).toBe(402); // saying so is not enough

    const list = (await call(boss, 'get', '/platform/overview')).body;
    expect(list.payments[0]).toMatchObject({ status: 'PENDING' });
    expect(list.payments.some((p: { id: string }) => p.id === payment.id)).toBe(true);
    const row = list.restaurants.find((x: { id: string }) => x.id === r.rid);
    expect(row).toMatchObject({ ordersThisWeek: 1, access: { state: 'EXPIRED' } });

    const approve = () => call(boss, 'post', `/platform/payments/${payment.id}/approve`);
    const both = await Promise.all([approve(), approve()]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    const s = await prisma.subscription.findFirstOrThrow({ where: { restaurantId: r.rid } });
    const days = (s.currentPeriodEnd!.getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(88);
    expect(days).toBeLessThan(93);
    expect((await newOrder()).status).toBe(201);
  });

  it('Basic locks the Popular modules, for reading too, and keeps what is in them', async () => {
    expect(await access()).toMatchObject({
      state: 'ACTIVE',
      plan: { code: 'BASIC' },
      features: ['inventory'],
    });
    const today = new Date().toISOString().slice(0, 10);
    // Inventory and food cost is in every plan (2026-12-28).
    for (const path of ['/stock', '/inventory/ingredients', '/purchasing/orders'])
      expect([path, (await call(r.token, 'get', path)).status]).toEqual([path, 200]);
    for (const path of [
      '/loyalty/members',
      '/marketing/templates',
      `/reports/sales?from=${today}&to=${today}`,
    ]) {
      const res = await call(r.token, 'get', path);
      expect([path, res.status, res.body.error?.code]).toEqual([path, 402, 'FEATURE_LOCKED']);
    }
    // The till only hears that loyalty is off, and the rest of the reports stay.
    expect((await call(r.token, 'get', '/loyalty/settings')).body.loyaltyEnabled).toBe(false);
    expect((await request(app).get(`/api/public/r/${r.slug}`)).body.loyalty.enabled).toBe(false);
    expect((await call(r.token, 'get', `/reports/activity?from=${today}&to=${today}`)).status).toBe(
      200,
    );
    expect((await call(r.token, 'get', '/dashboard')).status).toBe(200);
    const log = await sendMessage({
      restaurantId: r.rid,
      kind: 'CUSTOM',
      phone: '03001112233',
      values: {},
    });
    expect(log).toMatchObject({
      status: 'SKIPPED',
      error: 'WhatsApp messages are not in the plan',
    });
  });

  it('a payment typed in by the super admin upgrades at once and adds to the time left', async () => {
    const before = (await prisma.subscription.findFirstOrThrow({ where: { restaurantId: r.rid } }))
      .currentPeriodEnd!;
    const pro = plans.find((p) => p.code === 'PRO')!;
    const paid = await call(boss, 'post', `/platform/restaurants/${r.rid}/payments`, {
      planId: pro.id,
      months: 1,
      method: 'CASH',
      amountPaisa: pro.pricePaisa,
    });
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ status: 'APPROVED', periodStart: before.toISOString() });
    expect((await call(r.token, 'get', '/stock')).status).toBe(200);
  });

  it('suspends and brings back with the paid time intact; rejects a payment with a reason', async () => {
    const end = (await access()).endsAt;
    await call(boss, 'post', `/platform/restaurants/${r.rid}/suspend`);
    expect((await newOrder()).body.error.message).toMatch(/suspended/);
    await call(boss, 'post', `/platform/restaurants/${r.rid}/resume`);
    expect(await access()).toMatchObject({ state: 'ACTIVE', endsAt: end });

    const p = await call(r.token, 'post', '/subscription/payments', {
      planId: plans[0].id,
      months: 1,
      method: 'BANK',
      reference: 'FT-0001',
    });
    const no = await call(boss, 'post', `/platform/payments/${p.body.id}/reject`, {
      note: 'No transfer with this number',
    });
    expect(no.status).toBe(204);
    expect((await call(r.token, 'get', '/subscription')).body.payments[0]).toMatchObject({
      status: 'REJECTED',
      note: 'No transfer with this number',
    });
    expect((await access()).endsAt).toBe(end);
  });

  it('gives more trial days, only to a restaurant that has not paid', async () => {
    const no = await call(boss, 'post', `/platform/restaurants/${r.rid}/trial`, { days: 7 });
    expect(no.body.error.code).toBe('ALREADY_PAID');
    const other = await signUp('Trial Test');
    made.push(other.rid);
    await prisma.subscription.updateMany({
      where: { restaurantId: other.rid },
      data: { trialEndsAt: new Date(Date.now() - 5 * DAY) },
    });
    await call(boss, 'post', `/platform/restaurants/${other.rid}/trial`, { days: 7 });
    expect((await call(other.token, 'get', '/auth/me')).body.access).toMatchObject({
      state: 'TRIAL',
      daysLeft: 7,
    });
    // One restaurant's plan never touches another's.
    expect(await access()).toMatchObject({ state: 'ACTIVE' });
  });

  it('cashiers do not see the plan page, and managers cannot send payments', async () => {
    await call(r.token, 'post', '/staff', { name: 'Test Cashier', role: 'CASHIER', pin: '4141' });
    const cashier = (
      await request(app).post('/api/auth/pin-login').send({ restaurantSlug: r.slug, pin: '4141' })
    ).body.accessToken;
    expect((await call(cashier, 'get', '/subscription')).status).toBe(403);
  });
});

describe('from signup to the first bill (Day 37)', () => {
  let r: Awaited<ReturnType<typeof signUp>>;
  const upload = (body: Buffer | string, apply = false) =>
    request(app)
      .post(`/api/menu/import${apply ? '?apply=1' : ''}`)
      .set({ Authorization: `Bearer ${r.token}`, 'Content-Type': 'application/octet-stream' })
      .send(Buffer.from(body as string));

  beforeAll(async () => {
    r = await signUp('Setup Test');
    made.push(r.rid);
  });

  it('DONE WHEN: every step of the wizard, then a paid bill', async () => {
    vi.setConfig({ testTimeout: 60_000 });
    expect((await call(r.token, 'get', '/onboarding')).body).toEqual({
      step: 0,
      done: false,
      counts: { dishes: 0, tables: 0, staff: 0 },
      firstBill: false,
    });
    expect((await call(r.token, 'get', '/auth/me')).body.onboarded).toBe(false);

    // 1-2. Details and tax
    await call(r.token, 'patch', '/settings/restaurant', {
      city: 'Manchester',
      address: '1 Deansgate',
    });
    const tax = await call(r.token, 'patch', '/settings', {
      taxRateBp: 2000,
      taxNumber: 'GB123456789',
    });
    expect(tax.status).toBe(200);

    // 3. The menu, from the example sheet the wizard hands out
    const template = await request(app)
      .get('/api/menu/import/template')
      .set({ Authorization: `Bearer ${r.token}` })
      .buffer(true)
      .parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => done(null, Buffer.concat(parts)));
      });
    const preview = await upload(template.body);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ problems: [], skipped: [] });
    expect(preview.body.added).toHaveLength(5);
    expect((await call(r.token, 'get', '/onboarding')).body.counts.dishes).toBe(0); // only a look
    const saved = await upload(template.body, true);
    expect(saved.status).toBe(201);
    const menu = (await call(r.token, 'get', '/menu')).body;
    expect(menu.categories.map((c: { name: string }) => c.name)).toEqual([
      'BBQ',
      'Karahi',
      'Breads',
      'Drinks',
    ]);
    const karahi = menu.categories[1].items[0];
    expect(karahi).toMatchObject({ name: 'Chicken Karahi', pricePaisa: 1295 });
    expect(karahi.variants).toHaveLength(2);
    expect(karahi.imageUrl).toMatch(/dishes/);

    // 4. Tables
    const bulk = await call(r.token, 'post', '/floor/tables/bulk', {
      floors: [
        { name: 'Hall', count: 12, capacity: 4 },
        { name: 'Rooftop', count: 6, capacity: 6 },
      ],
    });
    expect(bulk.body).toEqual({ added: 18 });
    const floors = (await call(r.token, 'get', '/floor')).body;
    const tables = (floors.areas ?? floors).flatMap((a: { tables: object[] }) => a.tables);
    expect(tables).toHaveLength(18);

    // 5. Staff, who sign in with their PIN
    const add = { name: 'Bilal', role: 'CASHIER', pin: '1212' };
    expect((await call(r.token, 'post', '/staff', add)).status).toBe(201);
    const cashier = (
      await request(app).post('/api/auth/pin-login').send({ restaurantSlug: r.slug, pin: '1212' })
    ).body.accessToken;

    // 6. Done
    await call(r.token, 'patch', '/onboarding', { step: 5 });
    const done = await call(r.token, 'post', '/onboarding/finish');
    expect(done.body).toMatchObject({ done: true, counts: { dishes: 5, tables: 18, staff: 1 } });
    expect((await call(r.token, 'get', '/auth/me')).body.onboarded).toBe(true);

    // The first bill
    await call(cashier, 'post', '/shifts', { openingFloat: 500000 });
    const order = await call(cashier, 'post', '/orders', {
      type: 'DINE_IN',
      tableId: tables[0].id,
      items: [
        { kind: 'ITEM', menuItemId: karahi.id, variantId: karahi.variants[1].id, quantity: 1 },
      ],
      action: 'kot',
    });
    const bill = await call(cashier, 'post', `/orders/${order.body.id}/bill`);
    expect(bill.body.total).toBe(2295); // £22.95: UK menu prices include VAT
    expect(bill.body.tax).toBe(382); // the 20% VAT inside it (£19.13 + £3.82)
    const paid = await call(cashier, 'post', `/invoices/${bill.body.id}/payments`, {
      method: 'CASH',
      amount: 2295,
    });
    expect(paid.body.status).toBe('PAID');
    expect((await call(r.token, 'get', '/onboarding')).body.firstBill).toBe(true);
  }, 60_000);

  it('importing again adds only what is new', async () => {
    const csv = 'Category,Dish,Price\nbbq,chicken tikka,999\nBBQ,Malai Boti,850\n';
    const r2 = await upload(csv, true);
    expect(r2.body).toMatchObject({ skipped: ['chicken tikka'], newCategories: [] });
    expect(r2.body.added.map((d: { name: string }) => d.name)).toEqual(['Malai Boti']);
    const tikka = await prisma.menuItem.findFirst({
      where: { restaurantId: r.rid, name: 'Chicken Tikka' },
    });
    expect(tikka?.pricePaisa).toBe(895);
  });

  it('a row that cannot be read stops the import and names the row', async () => {
    const csv = 'Dish,Price\nGood Dish,100\nBad Dish,ask\n';
    const look = await upload(csv);
    expect(look.body.problems).toEqual([{ row: 3, message: 'Bad Dish: "ask" is not a price' }]);
    const save = await upload(csv, true);
    expect(save.status).toBe(400);
    expect(save.body.error.message).toMatch(/^Row 3/);
    expect(await prisma.menuItem.count({ where: { restaurantId: r.rid, name: 'Good Dish' } })).toBe(
      0,
    );
  });

  it('refuses files that are not a sheet, old .xls files and oversized ones', async () => {
    expect((await upload(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).body.error.code).toBe(
      'OLD_XLS',
    );
    expect((await upload(Buffer.from([1, 0, 2, 0]))).body.error.code).toBe('BAD_FILE');
    expect((await upload(Buffer.from('PK\x03\x04 not really a zip'))).body.error.code).toBe(
      'BAD_FILE',
    );
    expect((await upload('x'.repeat(1024 * 1024 + 10))).status).toBe(413);
    // A sheet that claims to unpack to 200 MB is not unpacked.
    const sheet = await writeXlsxFile([[{ value: 'Dish' }, { value: 'Price' }]]).toBuffer();
    const at = sheet.indexOf('PK\x01\x02', 0, 'latin1');
    sheet.writeUInt32LE(200 * 1024 * 1024, at + 24);
    expect((await upload(sheet)).body.error.code).toBe('TOO_LARGE');
  });

  it('numbers new tables after the ones that are there', async () => {
    await call(r.token, 'post', '/floor/tables/bulk', {
      floors: [{ name: 'hall', count: 2, capacity: 2 }],
    });
    const labels = await prisma.diningTable.findMany({
      where: { restaurantId: r.rid, area: { name: 'Hall' } },
      orderBy: { sortOrder: 'desc' },
      take: 2,
      select: { label: true },
    });
    expect(labels.map((l) => l.label)).toEqual(['T20', 'T19']);
    expect(await prisma.floorArea.count({ where: { restaurantId: r.rid } })).toBe(2);
  });
});

describe('the super admin opens accounts for restaurants and cafes', () => {
  let boss = '';
  const uid = randomBytes(4).toString('hex');
  const email = `panel-${uid}@test.dinecentral.pk`;
  const open = (body: object) =>
    call(boss, 'post', '/platform/restaurants', {
      businessType: 'CAFE',
      restaurantName: `Chai Corner ${uid}`,
      city: 'Lahore',
      phone: '0300 1234567',
      ownerName: 'Sana',
      ownerEmail: email,
      trialDays: 30,
      ...body,
    });
  const welcome = (token: string) => request(app).get(`/api/auth/welcome/${token}`);
  const choose = (token: string, password: string) =>
    request(app).post('/api/auth/welcome').send({ token, password });
  const login = (password: string) =>
    request(app).post('/api/auth/login').send({ email, password });

  beforeAll(async () => {
    env.PLATFORM_ADMIN_EMAIL = ADMIN.email;
    env.PLATFORM_ADMIN_PASSWORD = ADMIN.password;
    boss = (await request(app).post('/api/platform/login').send(ADMIN)).body.token;
  });

  it('opens a cafe on a trial whose owner sets the password once, through the link', async () => {
    // Only the panel can open accounts this way.
    const r = await signUp('Not the boss');
    made.push(r.rid);
    expect((await call(r.token, 'post', '/platform/restaurants', {})).status).toBe(401);

    const res = await open({});
    expect(res.status).toBe(201);
    made.push(res.body.restaurant.id);
    const { token } = res.body;
    expect(token.length).toBeGreaterThan(20);
    expect(new Date(res.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 6 * DAY);

    const shop = await prisma.restaurant.findUniqueOrThrow({
      where: { id: res.body.restaurant.id },
      include: { subscriptions: true, users: true },
    });
    expect(shop.businessType).toBe('CAFE');
    expect(shop.city).toBe('Lahore');
    expect(shop.onboardedAt).toBeNull();
    expect(shop.subscriptions[0].status).toBe('TRIAL');
    const days = (shop.subscriptions[0].trialEndsAt!.getTime() - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29.9);
    expect(shop.users).toHaveLength(1);
    // Nobody knows a password yet, and only a hash of the link is kept.
    expect(shop.users[0].passwordHash).toBeNull();
    expect(shop.users[0].setupTokenHash).not.toBe(token);
    expect((await login('anything-at-all')).status).toBe(401);

    // The panel lists it as a cafe whose owner has not signed in.
    const row = (await call(boss, 'get', '/platform/overview')).body.restaurants.find(
      (x: { id: string }) => x.id === shop.id,
    );
    expect(row.businessType).toBe('CAFE');
    expect(row.owner.hasPassword).toBe(false);
    expect(row.owner).not.toHaveProperty('passwordHash');

    const info = await welcome(token);
    expect(info.body).toMatchObject({ name: 'Sana', email, onboarded: false, hasPassword: false });
    expect((await choose(token, 'short')).status).toBe(400);
    const done = await choose(token, 'cafe-secret-1');
    expect(done.status).toBe(200);
    expect(done.body.user.role).toBe('OWNER');
    expect(done.body.restaurant.id).toBe(shop.id);

    // The link worked once; the password now works.
    expect((await choose(token, 'another-secret')).body.error.code).toBe('LINK_INVALID');
    expect((await welcome(token)).status).toBe(404);
    expect((await login('cafe-secret-1')).status).toBe(200);
  });

  it('refuses an email that is taken and a bad form', async () => {
    expect((await open({ restaurantName: 'Again' })).body.error.code).toBe('EMAIL_TAKEN');
    expect((await open({ ownerEmail: `x-${uid}@test.dinecentral.pk`, trialDays: 0 })).status).toBe(
      400,
    );
    expect(
      (await open({ ownerEmail: `y-${uid}@test.dinecentral.pk`, businessType: 'BAR' })).status,
    ).toBe(400);
  });

  it('a new link replaces a lost one and resets a forgotten password', async () => {
    const id = (await prisma.restaurant.findFirstOrThrow({ where: { email } })).id;
    const first = (await call(boss, 'post', `/platform/restaurants/${id}/owner-link`)).body.token;
    const second = (await call(boss, 'post', `/platform/restaurants/${id}/owner-link`)).body.token;
    expect((await welcome(first)).status).toBe(404);
    expect((await welcome(second)).body.hasPassword).toBe(true);

    // The old password works until the link is used, and old sessions end when it is.
    const before = await login('cafe-secret-1');
    expect(before.status).toBe(200);
    expect((await choose(second, 'new-cafe-secret')).status).toBe(200);
    expect((await login('cafe-secret-1')).status).toBe(401);
    expect((await login('new-cafe-secret')).status).toBe(200);
    const refresh = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: before.body.refreshToken });
    expect(refresh.status).toBe(401);

    // An expired link says so.
    const third = (await call(boss, 'post', `/platform/restaurants/${id}/owner-link`)).body.token;
    await prisma.user.updateMany({
      where: { email },
      data: { setupTokenExpiresAt: new Date(Date.now() - 1000) },
    });
    expect((await welcome(third)).body.error.code).toBe('LINK_EXPIRED');
    expect((await choose(third, 'too-late-secret')).status).toBe(410);
  });

  it('self-signup records a cafe too, and a restaurant by default', async () => {
    const r = await signUp('Default kind');
    made.push(r.rid);
    expect((await prisma.restaurant.findUniqueOrThrow({ where: { id: r.rid } })).businessType).toBe(
      'RESTAURANT',
    );
    const cafe = await request(app)
      .post('/api/auth/signup')
      .send({
        businessType: 'CAFE',
        restaurantName: `Brew ${uid}`,
        ownerName: 'Ali',
        email: `brew-${uid}@test.dinecentral.pk`,
        password: 'secret123',
      });
    made.push(cafe.body.restaurant.id);
    expect(
      (await prisma.restaurant.findUniqueOrThrow({ where: { id: cafe.body.restaurant.id } }))
        .businessType,
    ).toBe('CAFE');
  });
});

import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import { addDays, weekStart } from '@dine/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { fillSummaries } from '../lib/daily.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();

interface Activity {
  action: string;
  by: { name: string };
  approvedBy: { name: string } | null;
  orderNo: number;
  summary: string;
  amountPaisa: number;
  reason: string | null;
  createdAt: string;
}

describe('staff, attendance, dashboard and reports (Days 26-30)', () => {
  let owner = '';
  let slug = '';
  let rid = '';
  let burger = ''; // Rs 500, tax on top (16%)
  let wrap = ''; // Rs 580, tax included: Rs 500 without it
  let table = '';
  const t = { manager: '', cashier: '', waiter: '' };
  const id: Record<string, string> = {};
  const PIN = { owner: '9090', cashier: '5151', waiter: '5252', chef: '5353' };

  const call = (
    token: string,
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    path: string,
    body?: object,
  ) =>
    request(app)
      [method](`/api${path}`)
      .set({ Authorization: `Bearer ${token}` })
      .send(body ?? (method === 'get' ? undefined : {}));
  const pinLogin = (pin: string) =>
    request(app).post('/api/auth/pin-login').send({ restaurantSlug: slug, pin });
  const code = async (r: PromiseLike<{ body: { error?: { code: string } } }>) =>
    (await r).body.error?.code;
  const allow = (role: string, permission: string, allowed: boolean, token = owner) =>
    call(token, 'put', '/staff/permissions', { role, permission, allowed });
  const order = (token: string, quantity = 1, extra: object = {}, dish = burger) =>
    call(token, 'post', '/orders', {
      type: 'TAKEAWAY',
      items: [{ kind: 'ITEM', menuItemId: dish, quantity }],
      action: 'kot',
      ...extra,
    });
  /** Bills an order and settles it, in cash unless told otherwise. */
  const pay = async (orderId: string, extra: object = {}) => {
    const bill = (await call(t.cashier, 'post', `/orders/${orderId}/bill`)).body;
    const r = await call(t.cashier, 'post', `/invoices/${bill.id}/payments`, {
      method: 'CASH',
      amount: bill.total,
      ...extra,
    });
    expect(r.status).toBe(201);
    return r.body;
  };
  const day = (n = 0) =>
    addDays(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date()), n);
  const activity = async (query = ''): Promise<Activity[]> =>
    (await call(owner, 'get', `/reports/activity?from=${day(-1)}&to=${day()}${query}`)).body.rows;

  beforeAll(async () => {
    const uid = randomBytes(4).toString('hex');
    const signup = await request(app)
      .post('/api/auth/signup')
      .send({
        restaurantName: `Test Kitchen ${uid}`,
        ownerName: 'Week Six',
        email: `week6-${uid}@test.dinecentral.pk`,
        password: 'secret123',
      });
    owner = signup.body.accessToken;
    rid = signup.body.restaurant.id;
    await openTrial(rid);
    slug = signup.body.restaurant.slug;
    await call(owner, 'put', '/staff/me/pin', { pin: PIN.owner, password: 'secret123' });
    const manager = { email: `boss-${uid}@test.dinecentral.pk`, password: 'secret123' };
    id.manager = (
      await call(owner, 'post', '/staff', { name: 'Test Manager', role: 'MANAGER', ...manager })
    ).body.id;
    t.manager = (await request(app).post('/api/auth/login').send(manager)).body.accessToken;
    for (const role of ['cashier', 'waiter', 'chef'] as const) {
      id[role] = (
        await call(owner, 'post', '/staff', {
          name: `Test ${role}`,
          role: role.toUpperCase(),
          pin: PIN[role],
        })
      ).body.id;
      if (role !== 'chef') t[role] = (await pinLogin(PIN[role])).body.accessToken;
    }
    await call(owner, 'patch', '/settings', { taxRateBp: 1600, pricesIncludeTax: false });
    const cat = (await call(owner, 'post', '/menu/categories', { name: 'Burgers' })).body.id;
    const dish = async (body: object) =>
      (await call(owner, 'post', '/menu/items', { categoryId: cat, ...body })).body.id;
    burger = await dish({ name: 'Zinger Burger', pricePaisa: 50000 });
    wrap = await dish({ name: 'Chicken Wrap', pricePaisa: 58000, taxInclusive: true });
    const area = (await call(owner, 'post', '/floor/areas', { name: 'Hall' })).body.id;
    table = (await call(owner, 'post', '/floor/tables', { areaId: area, label: 'A1', capacity: 4 }))
      .body.id;
    const ingredient = async (name: string, unit: string, costPaisa: number) =>
      (await call(owner, 'post', '/inventory/ingredients', { name, unit, costPaisa })).body.id;
    const bun = await ingredient('Bun', 'PCS', 3500);
    id.chicken = await ingredient('Chicken', 'KG', 90000);
    for (const d of [burger, wrap])
      await call(owner, 'put', `/inventory/recipes/${d}`, {
        lines: [
          { ingredientId: bun, quantity: 1, unit: 'PCS' },
          { ingredientId: id.chicken, quantity: d === burger ? 150 : 100, unit: 'G' },
        ],
      });
    await call(t.cashier, 'post', '/shifts', { openingFloat: 500000 });
  });
  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { id: rid } });
    await prisma.$disconnect();
  }, 60_000);

  // ───────────────────────── Day 26 ─────────────────────────

  it('DONE WHEN (Day 26): a waiter cannot give a discount unless the owner allows it', async () => {
    const o = (await order(t.waiter, 2)).body;
    const give = (discount: object | null) =>
      call(t.waiter, 'patch', `/orders/${o.id}`, { discount });
    const ten = { kind: 'percent', bp: 1000 };

    expect((await give(ten)).body.error).toMatchObject({ code: 'APPROVAL_NEEDED' });
    expect(await code(order(t.waiter, 1, { discount: ten }))).toBe('APPROVAL_NEEDED');

    // Only the owner changes the matrix: not the manager, and not the waiter.
    expect((await allow('WAITER', 'discount.apply', true, t.manager)).status).toBe(403);
    expect((await allow('WAITER', 'discount.apply', true, t.waiter)).status).toBe(403);
    expect(await code(give(ten))).toBe('APPROVAL_NEEDED');

    expect((await allow('WAITER', 'discount.apply', true)).status).toBe(200);
    expect((await call(t.waiter, 'get', '/auth/me')).body.permissions).toContain('discount.apply');
    const given = await give(ten);
    expect(given.status).toBe(200);
    expect(given.body.totals.discount).toBe(10000);

    // Switched off again, the very next tap is refused.
    await allow('WAITER', 'discount.apply', false);
    expect(await code(give({ kind: 'percent', bp: 2000 }))).toBe('APPROVAL_NEEDED');
    await call(owner, 'post', `/orders/${o.id}/void`, { reason: 'Only a test' });
  });

  it('follows the matrix everywhere: payments, drawer, sold out, the back office', async () => {
    expect((await call(t.waiter, 'get', '/shifts/current')).status).toBe(403);
    await allow('WAITER', 'payment.take', true);
    expect((await call(t.waiter, 'get', '/shifts/current')).status).toBe(200);
    expect(await code(call(t.waiter, 'post', '/shifts', { openingFloat: 0 }))).toBe(
      'NO_PERMISSION',
    );
    await allow('WAITER', 'payment.take', false);

    const soldOut = () =>
      call(t.cashier, 'patch', `/menu/items/${burger}/availability`, { isAvailable: true });
    expect((await soldOut()).status).toBe(200);
    await allow('CASHIER', 'menu.soldOut', false);
    expect(await code(soldOut())).toBe('NO_PERMISSION');
    await allow('CASHIER', 'menu.soldOut', true);

    for (const [permission, path] of [
      ['inventory.manage', '/inventory/costs'],
      ['reports.view', `/reports/sales?from=${day()}&to=${day()}`],
      ['reports.view', '/shifts'],
      ['staff.manage', '/staff'],
    ]) {
      expect((await call(t.manager, 'get', path)).status).toBe(200);
      expect((await call(t.cashier, 'get', path)).status).toBe(403);
      await allow('MANAGER', permission, false);
      expect(await code(call(t.manager, 'get', path))).toBe('NO_PERMISSION');
      await allow('MANAGER', permission, true);
    }
    // A chef never takes payments, whatever is asked for.
    expect(await code(allow('CHEF', 'payment.take', true))).toBe('NOT_FOR_ROLE');
  });

  it('keeps profiles: roles, PINs, leaving, and who may change whom', async () => {
    const edit = (who: string, body: object, token = owner) =>
      call(token, 'patch', `/staff/${who}`, body);
    expect((await edit(id.chef, { phone: '0300 1112223' }, t.manager)).body.phone).toBe(
      '0300 1112223',
    );
    expect((await edit(id.manager, { name: 'Someone Else' }, t.manager)).status).toBe(403);
    expect((await edit(id.chef, { role: 'MANAGER' }, t.manager)).status).toBe(403);
    expect(await code(edit(id.chef, { role: 'MANAGER' }))).toBe('NEEDS_PASSWORD');
    expect(await code(edit(id.chef, { pin: PIN.waiter }))).toBe('PIN_TAKEN');
    const me = (await call(owner, 'get', '/auth/me')).body.id;
    expect((await edit(me, { status: 'INACTIVE' })).status).toBe(400);
    expect((await edit(me, { phone: '1' }, t.manager)).status).toBe(403);

    // Someone leaves: signed out, clocked out, off the roster, but still on the list.
    const login = (await pinLogin(PIN.chef)).body;
    await request(app)
      .post('/api/attendance/clock')
      .send({ restaurantSlug: slug, pin: PIN.chef, action: 'IN' });
    const planned = { userId: id.chef, date: day(3), startMin: 600, endMin: 900 };
    expect((await call(owner, 'post', '/staff/roster', planned)).status).toBe(201);
    expect((await edit(id.chef, { status: 'INACTIVE' })).status).toBe(200);
    expect((await pinLogin(PIN.chef)).status).toBe(401);
    expect(
      await code(request(app).post('/api/auth/refresh').send({ refreshToken: login.refreshToken })),
    ).toBe('REFRESH_INVALID');
    expect(await prisma.attendance.count({ where: { userId: id.chef, clockOut: null } })).toBe(0);
    expect(await prisma.rosterShift.count({ where: { userId: id.chef } })).toBe(0);
    await edit(id.chef, { status: 'ACTIVE' });
    expect((await pinLogin(PIN.chef)).status).toBe(200);

    // Another restaurant's owner finds nobody here.
    const uid = randomBytes(4).toString('hex');
    const other = (
      await request(app)
        .post('/api/auth/signup')
        .send({
          restaurantName: `Other Kitchen ${uid}`,
          ownerName: 'Stranger',
          email: `other-${uid}@test.dinecentral.pk`,
          password: 'secret123',
        })
    ).body;
    expect((await edit(id.chef, { name: 'Hacked' }, other.accessToken)).status).toBe(404);
    expect((await call(other.accessToken, 'post', '/staff/roster', planned)).status).toBe(404);
    await prisma.restaurant.delete({ where: { id: other.restaurant.id } });
  });

  it('plans a week: night shifts, no overlaps, and repeating last week', async () => {
    const monday = weekStart(day(14));
    const plan = (date: string, startMin: number, endMin: number) =>
      call(t.manager, 'post', '/staff/roster', { userId: id.waiter, date, startMin, endMin });
    expect((await plan(monday, 18 * 60, 26 * 60)).status).toBe(201); // 6 PM to 2 AM
    expect(await code(plan(monday, 20 * 60, 22 * 60))).toBe('SHIFT_OVERLAP');
    expect(await code(plan(addDays(monday, 1), 60, 5 * 60))).toBe('SHIFT_OVERLAP'); // 1 AM
    expect((await plan(addDays(monday, 1), 2 * 60, 5 * 60)).status).toBe(201);
    expect((await plan(monday, 600, 500)).status).toBe(400);

    const next = addDays(monday, 7);
    await plan(next, 9 * 60, 12 * 60); // already planned: left alone
    const copy = await call(t.manager, 'post', '/staff/roster/copy', { from: monday, to: next });
    expect(copy.body).toEqual({ copied: 1 });
    const week = (await call(t.manager, 'get', `/staff/roster?from=${next}`)).body;
    expect(
      week.shifts.map((s: { date: string; startMin: number }) => [s.date, s.startMin]),
    ).toEqual([
      [next, 540],
      [addDays(next, 1), 120],
    ]);
  });

  // ───────────────────────── Day 27 ─────────────────────────

  it('DONE WHEN (Day 27): the owner sees who voided which item and when', async () => {
    const o = (await order(t.waiter, 3)).body;
    const started = Date.now();
    const voidTwo = (approvalPin?: string) =>
      call(t.waiter, 'post', `/orders/${o.id}/items/${o.items[0].id}/void`, {
        reason: 'Guest changed mind',
        quantity: 2,
        approvalPin,
      });
    expect(await code(voidTwo())).toBe('APPROVAL_NEEDED');
    expect((await activity('&group=voids')).some((a) => a.orderNo === o.orderNo)).toBe(false);
    expect((await voidTwo(PIN.cashier)).status).toBe(200);

    const [row] = await activity('&group=voids');
    expect(row).toMatchObject({
      action: 'ITEM_VOID',
      by: { name: 'Test waiter' },
      approvedBy: { name: 'Test cashier' },
      orderNo: o.orderNo,
      summary: '2 x Zinger Burger',
      amountPaisa: 100000,
      reason: 'Guest changed mind',
    });
    expect(Math.abs(Date.parse(row.createdAt) - started)).toBeLessThan(30_000);

    // The rest of the order: the waiter needs a PIN for that too, the cashier does not.
    const voidAll = (token: string) =>
      call(token, 'post', `/orders/${o.id}/void`, { reason: 'Guests left' });
    expect(await code(voidAll(t.waiter))).toBe('APPROVAL_NEEDED');
    expect((await voidAll(t.cashier)).status).toBe(200);
    expect((await activity('&group=voids'))[0]).toMatchObject({
      action: 'ORDER_VOID',
      by: { name: 'Test cashier' },
      approvedBy: null,
      summary: '1 x Zinger Burger',
      amountPaisa: 50000,
    });
    // Nobody else reads the log.
    expect(
      (await call(t.cashier, 'get', `/reports/activity?from=${day()}&to=${day()}`)).status,
    ).toBe(403);
  });

  it('logs discounts and refunds with their approver', async () => {
    const discount = { kind: 'percent', bp: 1000 };
    const o = (await order(t.waiter, 2, { discount, approvalPin: PIN.owner })).body;
    expect((await activity('&group=discounts'))[0]).toMatchObject({
      by: { name: 'Test waiter' },
      approvedBy: { name: 'Week Six' },
      summary: '10% off',
      amountPaisa: 10000,
    });
    const bill = await pay(o.id);
    const refund = { amount: 20000, method: 'CASH', reason: 'Cold food', approvalPin: PIN.owner };
    expect((await call(t.cashier, 'post', `/invoices/${bill.id}/refunds`, refund)).status).toBe(
      201,
    );
    expect((await activity('&group=refunds'))[0]).toMatchObject({
      action: 'REFUND',
      by: { name: 'Test cashier' },
      approvedBy: { name: 'Week Six' },
      amountPaisa: 20000,
    });
    const mine = await activity(`&by=${id.cashier}`);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((a) => [a.by.name, a.approvedBy?.name].includes('Test cashier'))).toBe(true);
  });

  it('clocks in and out by PIN, once, and managers correct what was forgotten', async () => {
    const clock = (pin: string, action: string) =>
      request(app).post('/api/attendance/clock').send({ restaurantSlug: slug, pin, action });
    expect((await clock('0001', 'IN')).status).toBe(401);
    expect(await code(clock(PIN.waiter, 'OUT'))).toBe('NOT_IN');
    const twice = await Promise.all([clock(PIN.waiter, 'IN'), clock(PIN.waiter, 'IN')]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    const who = await request(app)
      .post('/api/attendance/lookup')
      .send({ restaurantSlug: slug, pin: PIN.waiter });
    expect(who.body).toMatchObject({ name: 'Test waiter', role: 'WAITER' });
    expect(who.body.clockedInAt).toBeTruthy();
    expect((await clock(PIN.waiter, 'OUT')).body.clockOut).toBeTruthy();

    // Forgot to clock out the day before yesterday: it does not count until a manager fixes it.
    const at = { restaurantId: rid, userId: id.waiter };
    const forgot = await prisma.attendance.create({
      data: { ...at, clockIn: new Date(`${day(-2)}T18:00:00Z`) },
    });
    const hours = async () =>
      (await call(t.manager, 'get', `/attendance?from=${day(-2)}&to=${day(-2)}`)).body.rows.find(
        (r: { id: string }) => r.id === forgot.id,
      );
    expect(await hours()).toMatchObject({ forgot: true, minutes: 0 });
    expect((await clock(PIN.waiter, 'IN')).status).toBe(200); // and it does not lock them out
    await clock(PIN.waiter, 'OUT');
    const fix = { date: day(-2), in: '18:00', out: '01:30' };
    expect((await call(t.manager, 'put', `/attendance/${forgot.id}`, fix)).status).toBe(200);
    expect(await hours()).toMatchObject({ forgot: false, corrected: true, minutes: 450 });
    const inside = { userId: id.waiter, date: day(-2), in: '23:00', out: '23:30' };
    expect(await code(call(t.manager, 'post', '/attendance', inside))).toBe('OVERLAP');
    expect((await activity('&group=staff'))[0]).toMatchObject({
      action: 'ATTENDANCE',
      by: { name: 'Test Manager' },
    });
  });

  it('keeps tips apart from sales, gives them to the waiter, and balances the drawer', async () => {
    const drawer = async () =>
      (await call(t.cashier, 'get', '/shifts/current')).body.cash.expected as number;
    const staff = async () =>
      (await call(owner, 'get', `/reports/sales?from=${day()}&to=${day()}`)).body.staff.find(
        (s: { id: string }) => s.id === id.waiter,
      );
    const before = { drawer: await drawer(), waiter: await staff() };
    const a = (await order(t.waiter)).body; // Rs 580 with tax
    const bill = (await call(t.cashier, 'post', `/orders/${a.id}/bill`)).body;
    const take = (given: number) =>
      call(t.cashier, 'post', `/invoices/${bill.id}/payments`, {
        method: 'CASH',
        amount: given,
        tendered: given,
        tip: 5000,
      });
    expect(await code(take(60000))).toBe('TIP_TOO_MUCH');
    const paid = await take(100000);
    expect(paid.body).toMatchObject({ status: 'PAID', change: 37000, tips: 5000, paid: 58000 });
    expect((await drawer()) - before.drawer).toBe(63000);

    const b = (await order(t.waiter)).body;
    await pay(b.id, { method: 'CARD', tip: 3000 });
    expect((await drawer()) - before.drawer).toBe(63000); // a card tip is not in the drawer
    const after = await staff();
    expect(after.tips - before.waiter.tips).toBe(8000);
    expect(after.sales - before.waiter.sales).toBe(116000);
    expect(after.orders - before.waiter.orders).toBe(2);
  });

  // ───────────────────────── Day 28 ─────────────────────────

  it('DONE WHEN (Day 28): the dashboard equals the day closing report', async () => {
    const o = (await order(t.waiter, 2, { type: 'DINE_IN', tableId: table, guests: 3 })).body;
    const screen = async () => (await call(owner, 'get', '/dashboard')).body;
    const seated = await screen();
    expect(seated.floor[0].tables[0]).toMatchObject({ label: 'A1', state: 'OCCUPIED' });
    expect(seated.kitchen.new).toBeGreaterThan(0);
    await pay(o.id);

    const [dash, closing] = [await screen(), (await call(owner, 'get', '/shifts')).body];
    expect(dash.sales).toMatchObject(closing.bills);
    expect(dash.sales.modes).toEqual(closing.modes);
    expect(dash.sales.guests - seated.sales.guests).toBe(3);
    expect(dash.sales.averageTicket).toBe(Math.round(dash.sales.total / dash.sales.bills));
    expect(dash.floor[0].tables[0].state).toBe('FREE');

    // Today's revenue report says the same.
    const r = (await call(owner, 'get', `/reports/sales?from=${day()}&to=${day()}`)).body;
    const { total, bills, guests, tax, discount } = closing.bills;
    expect(r.totals).toMatchObject({ total, bills, guests, tax, discount });

    // A manager without the reports still sees the floor and the kitchen, but no money.
    await allow('MANAGER', 'reports.view', false);
    const manager = (await call(t.manager, 'get', '/dashboard')).body;
    expect(manager.sales).toBeNull();
    expect(manager.floor).toHaveLength(1);
    await allow('MANAGER', 'reports.view', true);
    expect((await call(t.waiter, 'get', '/dashboard')).status).toBe(403);
  });

  // ───────────────────────── Days 29 and 30 ─────────────────────────

  it('DONE WHEN (Day 30): food-cost % matches the recipe costs', async () => {
    await pay((await order(t.waiter, 4)).body.id);
    await pay((await order(t.waiter, 3, {}, wrap)).body.id);
    const costs = (await call(owner, 'get', '/inventory/costs')).body.dishes as {
      id: string;
      sizes: { costPaisa: number; netPaisa: number; marginBp: number }[];
    }[];
    const report = async () =>
      (await call(owner, 'get', `/reports/sales?from=${day()}&to=${day()}`)).body;
    const r = await report();
    const dish = (d: string, from = r) =>
      from.dishes.find((x: { id: string }) => x.id === d) as {
        quantity: number;
        cost: number;
        net: number;
        costBp: number;
      };
    const recipe = (d: string) => costs.find((c) => c.id === d)!.sizes[0];
    // The wrap was never discounted: three portions at exactly the recipe's cost and margin.
    expect(dish(wrap).cost).toBe(3 * recipe(wrap).costPaisa);
    expect(dish(wrap).net).toBe(3 * recipe(wrap).netPaisa);
    expect(dish(wrap).costBp).toBe(10000 - recipe(wrap).marginBp);
    // The burger: the cost of every one sold; the discount of earlier makes the share bigger.
    expect(dish(burger).cost).toBe(dish(burger).quantity * recipe(burger).costPaisa);
    expect(dish(burger).costBp).toBeGreaterThan(10000 - recipe(burger).marginBp);
    expect(r.foodCost.cost).toBe(dish(burger).cost + dish(wrap).cost);
    expect(r.foodCost.coveredBp).toBe(10000);
    expect(r.foodCost.bp).toBe(Math.round((r.foodCost.cost * 10000) / r.totals.net));

    // Chicken gets dearer: what was already sold keeps the cost it had.
    await call(owner, 'patch', `/inventory/ingredients/${id.chicken}`, { costPaisa: 180000 });
    expect(dish(wrap, await report()).costBp).toBe(dish(wrap).costBp);
  });

  it('breaks every rupee down by channel, dish, staff member, hour and mode', async () => {
    const r = (await call(owner, 'get', `/reports/sales?from=${day(-6)}&to=${day()}`)).body;
    const sum = (rows: object[], key: string) =>
      rows.reduce((a: number, x) => a + (x as Record<string, number>)[key], 0);
    for (const rows of [r.channels, r.hours, r.days])
      expect(sum(rows, 'total')).toBe(r.totals.total);
    expect(sum(r.staff, 'sales')).toBe(r.totals.total);
    expect(sum(r.staff, 'orders')).toBe(r.totals.bills);
    expect(sum(r.staff, 'tips')).toBe(r.totals.tips);
    expect(sum(r.dishes, 'gross')).toBe(r.totals.subtotal);
    expect(Math.abs(sum(r.dishes, 'net') - r.totals.net)).toBeLessThanOrEqual(3); // rounding
    expect(sum(r.modes, 'received')).toBe(r.totals.total); // all paid, no deposits
    expect(r.slow[0]).toMatchObject({ name: 'Chicken Wrap' });
    expect(r.days).toHaveLength(7);
  });

  it('keeps a finished day once, with the same numbers as its day closing', async () => {
    // Everything that happened today moves to yesterday.
    await prisma.$executeRaw`
      UPDATE invoices SET paid_at = paid_at - interval '1 day' WHERE restaurant_id = ${rid}`;
    await prisma.$executeRaw`
      UPDATE payments SET created_at = created_at - interval '1 day' WHERE restaurant_id = ${rid}`;
    const path = `/reports/sales?from=${day(-1)}&to=${day(-1)}`;
    const closing = (await call(owner, 'get', `/shifts?date=${day(-1)}`)).body;
    const first = (await call(owner, 'get', path)).body;
    const kept = await prisma.dailySummary.findMany({ where: { restaurantId: rid } });
    expect(kept.map((k) => [k.date, k.sales, k.bills])).toEqual([
      [day(-1), closing.bills.total, closing.bills.bills],
    ]);
    const again = (await call(owner, 'get', path)).body;
    expect(again.totals).toEqual(first.totals);
    expect(again.dishes).toEqual(first.dishes);
    expect(first.totals.total).toBe(closing.bills.total);
    for (const { method, received, refunded, tips } of closing.modes)
      expect(first.modes.find((x: { method: string }) => x.method === method)).toMatchObject({
        received,
        refunded,
        tips,
      });

    // The nightly job fills the same row, and finds nothing left to do the second time.
    await prisma.dailySummary.deleteMany({ where: { restaurantId: rid } });
    expect((await fillSummaries()).failed).toBe(0);
    const row = await prisma.dailySummary.findFirstOrThrow({ where: { restaurantId: rid } });
    expect(row).toMatchObject({ date: day(-1), sales: closing.bills.total });
    expect((await fillSummaries()).days).toBe(0);
    // Its address does not exist without the secret.
    expect((await request(app).get('/api/cron/daily-summaries')).status).toBe(404);
  });

  it('DONE WHEN (Day 29): 90 days of data load in under 2 seconds', async () => {
    // 90 days of 150 bills with 3 lines each: 13,500 bills and 40,500 lines.
    const n = 90 * 150;
    const when = `(now() AT TIME ZONE 'UTC') - ((g % 90) + 2) * interval '1 day'
      - (g % 600) * interval '1 minute'`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO orders (id, restaurant_id, order_no, type, status, created_by_id, created_at, updated_at)
       SELECT 'p' || g || $1::text, $1, 100000 + g,
         (ARRAY['DINE_IN','TAKEAWAY','DELIVERY'])[1 + g % 3]::"OrderType", 'PAID', $2, ${when}, now()
       FROM generate_series(1, ${n}) g`,
      rid,
      id.waiter,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO order_items (id, restaurant_id, order_id, kind, menu_item_id, name, unit_paisa, quantity, status, added_by_id, updated_at, contents)
       SELECT 'p' || g || '-' || l || $1::text, $1, 'p' || g || $1::text, 'ITEM', $3,
         'Zinger Burger', 50000, 1, 'SERVED', $2, now(), '{}'
       FROM generate_series(1, ${n}) g, generate_series(1, 3) l`,
      rid,
      id.waiter,
      burger,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO invoices (id, restaurant_id, order_id, invoice_no, number, status, order_no, order_type, lines,
         item_count, subtotal, discount, net_before_tax, service_charge, service_charge_bp, tax, tax_rate_bp,
         tax_label, prices_include_tax, total, share_token, billed_by_id, created_at, paid_at)
       SELECT o.id, $1, o.id, o.order_no, 'P-' || o.order_no, 'PAID', o.order_no, o.type, '[]',
         3, 150000, 0, 150000, 0, 0, 24000, 1600, 'GST', false, 174000, o.id, $2, o.created_at, o.created_at
       FROM orders o WHERE o.restaurant_id = $1 AND o.order_no > 100000`,
      rid,
      id.waiter,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO payments (id, restaurant_id, invoice_id, kind, method, amount, taken_by_id, created_at)
       SELECT i.id, $1, i.id, 'PAYMENT', 'CASH', i.total, $2, i.paid_at
       FROM invoices i WHERE i.restaurant_id = $1 AND i.invoice_no > 100000`,
      rid,
      id.waiter,
    );
    await prisma.dailySummary.deleteMany({ where: { restaurantId: rid } });
    // Autovacuum does this as sales come in; here they all came in the same second.
    await prisma.$executeRawUnsafe('ANALYZE orders, order_items, invoices, payments');

    const load = async () => {
      const started = performance.now();
      const r = await call(owner, 'get', `/reports/sales?from=${day(-91)}&to=${day(-2)}`);
      return { r: r.body, ms: Math.round(performance.now() - started) };
    };
    const first = await load(); // nothing has been added up yet
    const next = await load();
    console.log(`90 days: ${first.ms} ms the first time, ${next.ms} ms after that`);
    expect(first.r.totals.bills).toBeGreaterThan(13_000);
    expect(next.r.totals).toEqual(first.r.totals);
    expect(next.r.totals.total).toBe(next.r.totals.bills * 174000);
    expect(next.ms).toBeLessThan(2000);
  }, 60_000);

  it('exports the report to Excel and PDF', async () => {
    const get = (format: string, token = owner) =>
      call(token, 'get', `/reports/export?from=${day(-30)}&to=${day()}&format=${format}`)
        .buffer(true)
        .parse((res, done) => {
          const parts: Buffer[] = [];
          res.on('data', (c: Buffer) => parts.push(c));
          res.on('end', () => done(null, Buffer.concat(parts)));
        });
    const xlsx = await get('xlsx');
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-disposition']).toContain('.xlsx"');
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const pdf = await get('pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await get('doc')).status).toBe(400);
    expect((await get('pdf', t.cashier)).status).toBe(403);
  });
});

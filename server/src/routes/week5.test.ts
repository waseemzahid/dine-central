import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();

describe('guests, delivery, riders and food cost (Days 20–23)', () => {
  let owner = '';
  let slug = '';
  let rid = '';
  let cat = '';
  let table = '';
  const t = { cashier: '', waiter: '', rider: '', rider2: '' };
  const riders: Record<string, string> = {};
  let burger = ''; // Rs 500, tax on top (16%): Rs 580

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
  const line = (quantity = 1) => ({ kind: 'ITEM', menuItemId: burger, quantity });
  const order = (extra: object) =>
    call(t.cashier, 'post', '/orders', { items: [line()], action: 'kot', ...extra });
  const delivery = (phone: string, extra: object = {}) =>
    order({
      type: 'DELIVERY',
      customerName: 'Hina',
      customerPhone: phone,
      customerAddress: '12 Mall Road, Lahore',
      ...extra,
    });
  const board = async () => (await call(t.cashier, 'get', '/delivery/board')).body;
  const card = async (id: string) =>
    (await board()).orders.find((o: { id: string }) => o.id === id);
  const cook = (kotId: string, status: string) =>
    call(owner, 'patch', `/kots/${kotId}`, { status });

  beforeAll(async () => {
    const uid = randomBytes(4).toString('hex');
    const signup = await request(app)
      .post('/api/auth/signup')
      .send({
        restaurantName: `Test Kitchen ${uid}`,
        ownerName: 'Week Five',
        email: `week5-${uid}@test.dinecentral.pk`,
        password: 'secret123',
      });
    owner = signup.body.accessToken;
    rid = signup.body.restaurant.id;
    await openTrial(rid);
    slug = signup.body.restaurant.slug;
    await call(owner, 'put', '/staff/me/pin', { pin: '9191', password: 'secret123' });
    for (const [key, role, pin] of [
      ['cashier', 'CASHIER', '6161'],
      ['waiter', 'WAITER', '6262'],
      ['rider', 'RIDER', '6363'],
      ['rider2', 'RIDER', '6464'],
    ] as const) {
      const u = await call(owner, 'post', '/staff', { name: `Test ${key}`, role, pin });
      riders[key] = u.body.id;
      t[key] = (
        await request(app).post('/api/auth/pin-login').send({ restaurantSlug: slug, pin })
      ).body.accessToken;
    }
    await call(owner, 'patch', '/settings', {
      taxRateBp: 1600,
      pricesIncludeTax: false,
      deliveryChargePaisa: 15000,
    });
    cat = (await call(owner, 'post', '/menu/categories', { name: 'Burgers' })).body.id;
    burger = (
      await call(owner, 'post', '/menu/items', {
        categoryId: cat,
        name: 'Zinger Burger',
        pricePaisa: 50000,
      })
    ).body.id;
    const area = (await call(owner, 'post', '/floor/areas', { name: 'Hall' })).body.id;
    table = (await call(owner, 'post', '/floor/tables', { areaId: area, label: 'A1', capacity: 4 }))
      .body.id;
  });
  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { id: rid } });
    await prisma.$disconnect();
  });

  // ───────────────────────── Day 20 ─────────────────────────

  it('DONE WHEN (Day 20): an allergy shows on the order and the KOT whenever that guest orders', async () => {
    // The first order on a number makes the profile by itself.
    const first = await order({
      type: 'TAKEAWAY',
      customerName: 'Ayesha Khan',
      customerPhone: '07700 900123',
    });
    const guestId = first.body.guest.id as string;
    expect(first.body.guest.allergies).toBeNull();

    // The waiter notes the allergy. The ticket already in the kitchen shows it at once.
    const cursor = (await call(t.waiter, 'get', '/events')).body.cursor;
    await call(t.waiter, 'patch', `/guests/${guestId}`, { allergies: 'Peanuts' });
    const kot = await call(owner, 'get', `/kots/${first.body.kotId}`);
    expect(kot.body.allergies).toBe('Peanuts');
    const told = (await call(t.waiter, 'get', `/events?after=${cursor}`)).body.events;
    expect(
      told.some(
        (e: { event: string; payload: { allergies?: string } }) =>
          e.event === 'kot:changed' && e.payload.allergies === 'Peanuts',
      ),
    ).toBe(true);

    // Next time: another spelling of the number, at a table, then through a booking.
    const dineIn = await order({
      type: 'DINE_IN',
      tableId: table,
      customerPhone: '+44 7700 900-123',
    });
    expect(dineIn.body.guest).toMatchObject({ id: guestId, allergies: 'Peanuts' });
    expect((await call(owner, 'get', `/kots/${dineIn.body.kotId}`)).body.allergies).toBe('Peanuts');
    await call(t.cashier, 'post', `/orders/${dineIn.body.id}/void`, { reason: 'Guests left' });

    const booking = await call(t.waiter, 'post', '/reservations', {
      guestName: 'Mrs Khan',
      guestPhone: '447700900123',
      partySize: 2,
      startsAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      tableId: table,
    });
    expect(booking.body.guest).toMatchObject({ id: guestId, allergies: 'Peanuts' });
    const seat = await call(t.waiter, 'post', `/reservations/${booking.body.id}/seat`);
    expect(seat.body.error).toBeUndefined();
    expect(seat.body.order.guest.allergies).toBe('Peanuts');
    const sent = await call(t.waiter, 'post', `/orders/${seat.body.order.id}/items`, {
      items: [line()],
      action: 'kot',
    });
    expect((await call(owner, 'get', `/kots/${sent.body.kotId}`)).body.allergies).toBe('Peanuts');

    // One person, one profile; a different name on the same number does not rename her.
    const book = (await call(owner, 'get', '/guests?q=07700-900123')).body;
    expect(book.total).toBe(1);
    expect(book.guests[0].name).toBe('Ayesha Khan');
  });

  it('a phone added after the food was sent still warns the kitchen', async () => {
    const o = await order({ type: 'TAKEAWAY' });
    expect(o.body.guest).toBeNull();
    const cursor = (await call(t.waiter, 'get', '/events')).body.cursor;
    await call(t.cashier, 'patch', `/orders/${o.body.id}`, { customerPhone: '07700900123' });
    const events = (await call(t.waiter, 'get', `/events?after=${cursor}`)).body.events;
    expect(events.find((e: { event: string }) => e.event === 'kot:changed').payload.allergies).toBe(
      'Peanuts',
    );
  });

  it('two tills using a new number at the same moment share one profile', async () => {
    const both = await Promise.all(
      [1, 2, 3, 4].map(() => order({ type: 'TAKEAWAY', customerPhone: '03119998877' })),
    );
    expect(new Set(both.map((r) => r.body.guest.id)).size).toBe(1);
  });

  it('keeps history, spending and tags up to date', async () => {
    const phone = '03451112222';
    let guestId = '';
    for (let i = 0; i < 3; i++) {
      const o = await order({ type: 'TAKEAWAY', customerPhone: phone, customerName: 'Bilal' });
      guestId = o.body.guest.id;
      // Paid straight into the database: payments are tested elsewhere.
      await prisma.order.update({ where: { id: o.body.id }, data: { status: 'PAID' } });
    }
    const tags = async () => (await call(owner, 'get', `/guests/${guestId}`)).body.tags;
    const listed = async (tag: string) =>
      (await call(owner, 'get', `/guests?tag=${tag}`)).body.guests.map((g: { id: string }) => g.id);
    expect(await tags()).toEqual(['REGULAR']);
    expect(await listed('REGULAR')).toContain(guestId);

    // Nothing for 46 days: at risk, without anyone doing anything.
    await prisma.order.updateMany({
      where: { guestId },
      data: { createdAt: new Date(Date.now() - 46 * 86_400_000) },
    });
    expect(await tags()).toEqual(['AT_RISK']);
    expect(await listed('AT_RISK')).toEqual([guestId]);
    expect(await listed('REGULAR')).not.toContain(guestId);
    expect(await listed('NEW')).not.toContain(guestId);

    // VIP is the owner's call.
    expect((await call(t.waiter, 'patch', `/guests/${guestId}`, { isVip: true })).status).toBe(403);
    await call(owner, 'patch', `/guests/${guestId}`, {
      isVip: true,
      birthday: '1990-02-28',
      seatingPreference: 'Window',
    });
    const full = (await call(owner, 'get', `/guests/${guestId}`)).body;
    expect(full).toMatchObject({
      tags: ['VIP', 'AT_RISK'],
      birthday: '1990-02-28',
      visits: 3,
      favourites: [{ name: 'Zinger Burger', quantity: 3 }],
    });
    expect(full.orders).toHaveLength(3);
    expect(full.orders[0]).toMatchObject({ items: ['1× Zinger Burger'], total: 58000 });
  });

  // ───────────────────────── Day 21 ─────────────────────────

  it('DONE WHEN (Day 21): a phone order lands on the board and in the kitchen together', async () => {
    const due = new Date(Date.now() + 45 * 60_000).toISOString();
    const o = await delivery('0321 5550001', { dueAt: due });
    expect(o.status).toBe(201);
    const [onBoard, kitchen] = await Promise.all([card(o.body.id), call(owner, 'get', '/kots')]);
    expect(onBoard).toMatchObject({
      stage: 'NEW',
      type: 'DELIVERY',
      customerPhone: '03215550001',
      customerAddress: '12 Mall Road, Lahore',
      dueAt: due,
      total: 58000 + 15000, // Rs 580 with tax, and the usual delivery charge on top
      balance: 73000,
    });
    const kot = kitchen.body.find((k: { orderId: string }) => k.orderId === o.body.id);
    expect(kot).toMatchObject({ status: 'NEW', type: 'DELIVERY', dueAt: due });

    // The kitchen's own taps move it along the board.
    await cook(kot.id, 'PREPARING');
    expect((await card(o.body.id)).stage).toBe('PREPARING');
    await cook(kot.id, 'READY');
    expect((await card(o.body.id)).stage).toBe('READY');

    // The address is in the guest's address book for next time.
    const found = (await call(t.cashier, 'get', '/guests/lookup?q=03215550001')).body.guest;
    expect(found.addresses.map((a: { address: string }) => a.address)).toEqual([
      '12 Mall Road, Lahore',
    ]);
    await delivery('03215550001', { customerAddress: '12 mall road, lahore' }); // same place
    await delivery('03215550001', { customerAddress: 'Office, 5 Jail Road' });
    const again = (await call(t.cashier, 'get', '/guests/lookup?q=03215550001')).body.guest;
    expect(again.addresses).toHaveLength(2);
    expect(again.addresses[0].address).toBe('Office, 5 Jail Road'); // latest first
    const typing = (await call(t.cashier, 'get', '/guests/lookup?q=0321555')).body;
    expect(typing.suggestions[0].id).toBe(found.id);
  });

  it('a delivery needs a phone and an address before the kitchen starts', async () => {
    const no = await order({ type: 'DELIVERY', customerPhone: '03215550002' });
    expect(no.body.error.code).toBe('DELIVERY_DETAILS');
    const free = await delivery('03215550002', { deliveryChargePaisa: 0 });
    expect(free.body.totals).toMatchObject({ deliveryCharge: 0, total: 58000 });
    expect((await card((await order({ type: 'TAKEAWAY' })).body.id)).total).toBe(58000);
  });

  it('a ready takeaway paid in cash is handed over; paid by phone it waits', async () => {
    await call(t.cashier, 'post', '/shifts', { openingFloat: 100000 });
    const pay = async (method: string) => {
      const o = await order({ type: 'TAKEAWAY' });
      await cook(o.body.kotId, 'READY');
      const bill = await call(t.cashier, 'post', `/orders/${o.body.id}/bill`);
      await call(t.cashier, 'post', `/invoices/${bill.body.id}/payments`, {
        method,
        amount: bill.body.total,
      });
      return o.body.id as string;
    };
    expect((await card(await pay('CASH'))).stage).toBe('DELIVERED');
    const waiting = await pay('APPLE_PAY');
    expect((await card(waiting)).stage).toBe('READY');
    const gone = await call(t.waiter, 'post', `/delivery/orders/${waiting}/deliver`, {});
    expect(gone.body.stage).toBe('DELIVERED');
    expect((await call(t.waiter, 'post', `/delivery/orders/${waiting}/back`)).body.stage).toBe(
      'READY',
    );
    const unpaid = await order({ type: 'TAKEAWAY' });
    const early = await call(t.waiter, 'post', `/delivery/orders/${unpaid.body.id}/deliver`, {
      collectedCash: true, // nobody carries a takeaway's cash
    });
    expect(early.body.error.code).toBe('NOT_PAID');
  });

  // ───────────────────────── Day 22 ─────────────────────────

  it('DONE WHEN (Day 22): day close shows cash still held by each rider', async () => {
    const shift = async () => (await call(t.cashier, 'get', '/shifts/current')).body;
    const before = (await shift()).cash.expected as number;

    const send = async (rider: string) => {
      const o = await delivery('03215550003');
      const id = o.body.id as string;
      const noRider = await call(t.waiter, 'post', `/delivery/orders/${id}/dispatch`, {});
      expect(noRider.body.error.code).toBe('PICK_RIDER');
      const out = await call(t.waiter, 'post', `/delivery/orders/${id}/dispatch`, {
        riderId: riders[rider],
      });
      expect(out.body).toMatchObject({ stage: 'ON_THE_WAY', balance: 73000 });
      expect(out.body.dispatchedAt).not.toBeNull();
      expect(out.body.bill.number).toMatch(/^INV-/); // billed as it left
      return id;
    };
    const a = await send('rider');
    const b = await send('rider');
    const c = await send('rider2');

    // The rider's own phone shows their two orders, and only they can finish them.
    const mine = (await call(t.rider, 'get', '/delivery/mine')).body;
    expect(mine.orders.map((o: { id: string }) => o.id)).toEqual([a, b]);
    expect(
      (await call(t.rider2, 'post', `/delivery/orders/${a}/deliver`, { collectedCash: true }))
        .status,
    ).toBe(404);
    const done = await call(t.rider, 'post', `/delivery/orders/${a}/deliver`, {
      collectedCash: true,
    });
    expect(done.body).toMatchObject({ stage: 'DELIVERED', balance: 0 });
    expect(done.body.deliveredAt).not.toBeNull();
    expect((await call(t.rider, 'get', `/orders/${a}`)).body.status).toBe('PAID');
    await call(t.rider, 'post', `/delivery/orders/${b}/deliver`, { collectedCash: true });
    await call(t.waiter, 'post', `/delivery/orders/${c}/deliver`, { collectedCash: true });
    const twice = await call(t.rider, 'post', `/delivery/orders/${a}/deliver`, {
      collectedCash: true,
    });
    expect(twice.body.error.code).toBe('DELIVERED');

    // Not in the drawer, but named at day close.
    const now = await shift();
    expect(now.cash.expected).toBe(before);
    expect(now.riders).toEqual([
      { riderId: riders.rider, name: 'Test rider', held: 146000, orders: 2 },
      { riderId: riders.rider2, name: 'Test rider2', held: 73000, orders: 1 },
    ]);

    // One rider hands in everything. The other is still out when the drawer closes.
    const wrong = await call(t.cashier, 'post', `/delivery/riders/${riders.rider}/settle`, {
      expected: 73000,
      counted: 73000,
    });
    expect(wrong.body.error.code).toBe('HELD_CHANGED');
    await call(t.cashier, 'post', `/delivery/riders/${riders.rider}/settle`, {
      expected: 146000,
      counted: 146000,
    });
    const settled = await shift();
    expect(settled.cash.expected).toBe(before + 146000);
    const closed = await call(t.cashier, 'post', `/shifts/${settled.id}/close`, {
      countedCash: before + 146000,
    });
    expect(closed.body.cash.variance).toBe(0);
    const still = [{ riderId: riders.rider2, name: 'Test rider2', held: 73000, orders: 1 }];
    expect(closed.body.riders).toEqual(still);

    // Settled next morning, Rs 30 short: a manager approves, and yesterday's report stands.
    await call(t.cashier, 'post', '/shifts', { openingFloat: 0 });
    const short = { expected: 73000, counted: 70000 };
    const path = `/delivery/riders/${riders.rider2}/settle`;
    expect((await call(t.cashier, 'post', path, short)).body.error.code).toBe('APPROVAL_NEEDED');
    expect((await call(t.cashier, 'post', path, { ...short, approvalPin: '9191' })).status).toBe(
      200,
    );
    const next = await shift();
    expect(next.cash).toMatchObject({ sales: 73000, payOuts: 3000, expected: 70000 });
    expect(next.movements[0].reason).toBe('Rider Test rider2: cash short');
    expect(next.riders).toEqual([]);
    expect((await call(owner, 'get', `/shifts/${settled.id}`)).body.riders).toEqual(still);
  });

  it('a delivery paid online needs no cash, and a wrong tap can be undone', async () => {
    const o = await delivery('03215550004');
    const id = o.body.id as string;
    await call(t.waiter, 'post', `/delivery/orders/${id}/rider`, { riderId: riders.rider });
    const out = await call(t.waiter, 'post', `/delivery/orders/${id}/dispatch`, {});
    expect((await call(owner, 'get', `/kots/${o.body.kotId}`)).body.status).toBe('SERVED');
    const undo = await call(t.waiter, 'post', `/delivery/orders/${id}/back`);
    expect(undo.body).toMatchObject({ stage: 'READY', dispatchedAt: null });
    await call(t.waiter, 'post', `/delivery/orders/${id}/dispatch`, {});
    const early = await call(t.rider, 'post', `/delivery/orders/${id}/deliver`, {});
    expect(early.body.error.code).toBe('NOT_PAID');
    await call(t.cashier, 'post', `/invoices/${out.body.invoiceId}/payments`, {
      method: 'GOOGLE_PAY',
      amount: 73000,
    });
    const done = await call(t.rider, 'post', `/delivery/orders/${id}/deliver`, {});
    expect(done.body.stage).toBe('DELIVERED');
    const inv = (await call(t.cashier, 'get', `/invoices/${out.body.invoiceId}`)).body;
    expect(inv).toMatchObject({ deliveryCharge: 15000, tax: 8000, total: 73000 });
    const riderRow = (await board()).riders.find((r: { id: string }) => r.id === riders.rider);
    expect(riderRow).toMatchObject({ held: 0, out: 0 });
  });

  // ───────────────────────── Day 23 ─────────────────────────

  it('DONE WHEN (Day 23): every dish shows its food cost and margin %, per size too', async () => {
    const add = async (name: string, unit: string, rupees: number) =>
      (
        await call(owner, 'post', '/inventory/ingredients', {
          name,
          unit,
          costPaisa: rupees * 100,
        })
      ).body.id as string;
    const fillet = await add('Chicken fillet', 'PCS', 180);
    const bun = await add('Bun', 'PCS', 35);
    const mayo = await add('Mayo', 'KG', 800);
    const pizza = (
      await call(owner, 'post', '/menu/items', {
        categoryId: cat,
        name: 'Pizza',
        pricePaisa: 0,
        taxInclusive: true,
        variants: [
          { name: 'Small', pricePaisa: 58000 },
          { name: 'Large', pricePaisa: 116000, isDefault: true },
        ],
      })
    ).body;
    const large = pizza.variants.find((v: { name: string }) => v.name === 'Large').id;

    const zinger = await call(owner, 'put', `/inventory/recipes/${burger}`, {
      lines: [
        { ingredientId: fillet, quantity: 1, unit: 'PCS' },
        { ingredientId: bun, quantity: 1, unit: 'PCS' },
        { ingredientId: mayo, quantity: 30, unit: 'G' },
      ],
    });
    expect(zinger.body.sizes[0]).toMatchObject({ costPaisa: 23900 }); // 180 + 35 + 24
    expect(zinger.body.sizes[0].lines[2]).toMatchObject({ quantity: 30, unit: 'G' });
    await call(owner, 'put', `/inventory/recipes/${pizza.id}`, {
      variantId: large,
      lines: [{ ingredientId: mayo, quantity: 0.25, unit: 'KG' }],
    });

    const costs = async () => (await call(owner, 'get', '/inventory/costs')).body.dishes;
    const size = async (dish: string, name: string | null) =>
      (await costs())
        .find((d: { name: string }) => d.name === dish)
        .sizes.find((s: { name: string | null }) => s.name === name);
    expect(await size('Zinger Burger', null)).toMatchObject({ costPaisa: 23900, marginBp: 5220 });
    // Rs 1,160 with tax inside is Rs 1,000 for the restaurant: Rs 200 of food leaves 80%.
    expect(await size('Pizza', 'Large')).toMatchObject({
      netPaisa: 100000,
      costPaisa: 20000,
      marginBp: 8000,
    });
    expect(await size('Pizza', 'Small')).toMatchObject({ costPaisa: null, marginBp: null });

    // Mayo gets dearer: every margin follows.
    await call(owner, 'patch', `/inventory/ingredients/${mayo}`, { costPaisa: 160000 });
    expect((await size('Zinger Burger', null)).costPaisa).toBe(26300);

    // Mistakes are explained.
    const code = async (r: Promise<{ body: { error: { code: string } } }>) =>
      (await r).body.error.code;
    expect(
      await code(
        call(owner, 'put', `/inventory/recipes/${burger}`, {
          lines: [{ ingredientId: bun, quantity: 50, unit: 'G' }],
        }),
      ),
    ).toBe('BAD_UNIT');
    expect(await code(call(owner, 'put', `/inventory/recipes/${pizza.id}`, { lines: [] }))).toBe(
      'BAD_SIZE',
    );
    expect(await code(call(owner, 'delete', `/inventory/ingredients/${bun}`))).toBe('IN_USE');
    expect(
      await code(call(owner, 'patch', `/inventory/ingredients/${mayo}`, { unit: 'PCS' })),
    ).toBe('UNIT_IN_USE');
    expect(
      await code(
        call(owner, 'post', '/inventory/ingredients', { name: 'MAYO', unit: 'KG', costPaisa: 1 }),
      ),
    ).toBe('NAME_TAKEN');
    expect((await call(t.cashier, 'get', '/inventory/costs')).status).toBe(403);
  });

  it('keeps every restaurant to its own guests, orders and recipes', async () => {
    const uid = randomBytes(4).toString('hex');
    const other = (
      await request(app)
        .post('/api/auth/signup')
        .send({
          restaurantName: `Test Kitchen ${uid}`,
          ownerName: 'Nosy Neighbour',
          email: `other-${uid}@test.dinecentral.pk`,
          password: 'secret123',
        })
    ).body;
    const guest = await prisma.guest.findFirstOrThrow({ where: { restaurantId: rid } });
    const mine = await prisma.order.findFirstOrThrow({
      where: { restaurantId: rid, type: 'DELIVERY' },
    });
    const x = other.accessToken;
    expect((await call(x, 'get', '/guests')).body.total).toBe(0);
    expect((await call(x, 'get', `/guests/${guest.id}`)).status).toBe(404);
    expect((await call(x, 'patch', `/guests/${guest.id}`, { name: 'Hacked' })).status).toBe(404);
    expect((await call(x, 'get', '/delivery/board')).body).toEqual({ orders: [], riders: [] });
    expect((await call(x, 'post', `/delivery/orders/${mine.id}/deliver`, {})).status).toBe(404);
    expect((await call(x, 'get', `/inventory/recipes/${burger}`)).status).toBe(404);
    expect(
      (
        await call(x, 'post', `/delivery/riders/${riders.rider}/settle`, {
          expected: 0,
          counted: 0,
        })
      ).status,
    ).toBe(404);
    await prisma.restaurant.delete({ where: { id: other.restaurant.id } });
  });
});

import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';
import { SOCKET_PATH, attachRealtime, closeRealtime } from '../lib/realtime.js';

// A real HTTP server (not just the app) so the Socket.IO tests can connect to it.
const http: Server = createServer(createApp());
attachRealtime(http);
const uid = () => randomBytes(4).toString('hex');
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

type Line = { id: string; name: string; status: string; quantity: number; kotNo: number | null };
type OrderBody = {
  id: string;
  orderNo: number;
  status: string;
  joined?: boolean;
  kotId?: string | null;
  items: Line[];
  totals: { subtotal: number; total: number; tax: number; serviceCharge: number };
};

async function signup() {
  const res = await request(http)
    .post('/api/auth/signup')
    .send({
      restaurantName: `Test Kitchen ${uid()}`,
      ownerName: 'Orders Owner',
      email: `orders-${uid()}@test.dinecentral.pk`,
      password: 'secret123',
    });
  expect(res.status).toBe(201);
  await openTrial(res.body.restaurant.id);
  return res.body as { accessToken: string; restaurant: { id: string; slug: string } };
}

describe('orders, KOTs and the kitchen (Days 8–10)', () => {
  let owner: Awaited<ReturnType<typeof signup>>;
  const tokens: Record<'waiter1' | 'waiter2' | 'cashier' | 'chef', string> = {
    waiter1: '',
    waiter2: '',
    cashier: '',
    chef: '',
  };
  const tables: string[] = [];
  let karahi: { id: string; half: string; full: string };
  let naan: string;
  let tea: string;
  let spice: { hot: string; mild: string };
  let soldOut: string;
  let base = '';

  const post = (token: string, path: string, body: object = {}) =>
    request(http).post(path).set(as(token)).send(body);
  const get = (token: string, path: string) => request(http).get(path).set(as(token));
  const karahiLine = (qty = 1) => ({
    kind: 'ITEM',
    menuItemId: karahi.id,
    variantId: karahi.full,
    modifierIds: [spice.hot],
    quantity: qty,
  });
  const naanLine = (qty = 1, note?: string) => ({
    kind: 'ITEM',
    menuItemId: naan,
    quantity: qty,
    note,
  });

  beforeAll(async () => {
    await new Promise<void>((r) => http.listen(0, r));
    base = `http://localhost:${(http.address() as AddressInfo).port}`;
    owner = await signup();
    const o = owner.accessToken;
    const staff = [
      ['waiter1', 'WAITER', '8001'],
      ['waiter2', 'WAITER', '8002'],
      ['cashier', 'CASHIER', '8003'],
      ['chef', 'CHEF', '8004'],
    ] as const;
    for (const [name, role, pin] of staff) {
      await post(o, '/api/staff', { name: `Test ${name}`, role, pin });
      const login = await request(http)
        .post('/api/auth/pin-login')
        .send({ restaurantSlug: owner.restaurant.slug, pin });
      tokens[name] = login.body.accessToken;
    }

    // Tax 16%, service 5%, prices exclusive: easy to check by hand.
    await request(http)
      .patch('/api/settings')
      .set(as(o))
      .send({ taxRateBp: 1600, serviceChargeBp: 500, pricesIncludeTax: false });

    const cat = (await post(o, '/api/menu/categories', { name: 'Mains' })).body.id;
    const group = await post(o, '/api/menu/modifier-groups', {
      name: 'Spice level',
      minSelect: 1,
      maxSelect: 1,
      modifiers: [
        { name: 'Mild', pricePaisa: 0 },
        { name: 'Hot', pricePaisa: 0 },
      ],
    });
    const mods = group.body.modifiers as { id: string; name: string }[];
    spice = {
      hot: mods.find((m) => m.name === 'Hot')!.id,
      mild: mods.find((m) => m.name === 'Mild')!.id,
    };
    const k = await post(o, '/api/menu/items', {
      categoryId: cat,
      name: 'Chicken Karahi',
      pricePaisa: 0,
      variants: [
        { name: 'Half', pricePaisa: 150000 },
        { name: 'Full', pricePaisa: 280000, isDefault: true },
      ],
      modifierGroupIds: [group.body.id],
    });
    const vs = k.body.variants as { id: string; name: string }[];
    karahi = {
      id: k.body.id,
      half: vs.find((v) => v.name === 'Half')!.id,
      full: vs.find((v) => v.name === 'Full')!.id,
    };
    naan = (
      await post(o, '/api/menu/items', { categoryId: cat, name: 'Garlic Naan', pricePaisa: 12000 })
    ).body.id;
    tea = (
      await post(o, '/api/menu/items', { categoryId: cat, name: 'Doodh Patti', pricePaisa: 15000 })
    ).body.id;
    soldOut = (
      await post(o, '/api/menu/items', {
        categoryId: cat,
        name: 'Nihari',
        pricePaisa: 90000,
        isAvailable: false,
      })
    ).body.id;

    const area = await prisma.floorArea.create({
      data: { restaurantId: owner.restaurant.id, name: 'Hall' },
    });
    for (const label of ['T1', 'T2', 'T3', 'T4', 'T5']) {
      const t = await prisma.diningTable.create({
        data: { restaurantId: owner.restaurant.id, areaId: area.id, label },
      });
      tables.push(t.id);
    }
  });

  afterAll(async () => {
    await closeRealtime();
    await new Promise((r) => http.close(r));
    await prisma.restaurant.deleteMany({ where: { name: { startsWith: 'Test Kitchen' } } });
    await prisma.$disconnect();
  });

  // ───────────────────────── Day 8 ─────────────────────────

  it("DONE WHEN (Day 8): two waiters can add to the same table's order without overwriting", async () => {
    // Both waiters start an order on free table T1 at the same moment.
    const [a, b] = await Promise.all([
      post(tokens.waiter1, '/api/orders', {
        type: 'DINE_IN',
        tableId: tables[0],
        guests: 4,
        items: [karahiLine()],
      }),
      post(tokens.waiter2, '/api/orders', {
        type: 'DINE_IN',
        tableId: tables[0],
        guests: 4,
        items: [naanLine(4)],
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.id).toBe(b.body.id); // one order for the table, not two
    expect([a.body.joined, b.body.joined].sort()).toEqual([false, true]);

    // Then both add another round at the same moment.
    const id = a.body.id as string;
    const rounds = await Promise.all([
      post(tokens.waiter1, `/api/orders/${id}/items`, { items: [naanLine(2, 'Extra butter')] }),
      post(tokens.waiter2, `/api/orders/${id}/items`, {
        items: [{ kind: 'ITEM', menuItemId: tea, quantity: 3 }],
      }),
    ]);
    expect(rounds.map((r) => r.status)).toEqual([200, 200]);

    const order = (await get(tokens.waiter1, `/api/orders/${id}`)).body as OrderBody;
    const names = order.items.map((i) => `${i.quantity}× ${i.name}`).sort();
    expect(names).toEqual([
      '1× Chicken Karahi',
      '2× Garlic Naan',
      '3× Doodh Patti',
      '4× Garlic Naan',
    ]);
    // Hand check: 2800 + 6×120 + 3×150 = 3,970. Service 5% = 198.50. GST 16% = 635.20.
    expect(order.totals.subtotal).toBe(397000);
    expect(order.totals.serviceCharge).toBe(19850);
    expect(order.totals.tax).toBe(63520);
    expect(order.totals.total).toBe(480370);

    const floor = (await get(tokens.waiter2, '/api/floor')).body as {
      tables: { id: string; status: string; order: { id: string } | null }[];
    }[];
    const t1 = floor[0].tables.find((t) => t.id === tables[0])!;
    expect(t1.status).toBe('OCCUPIED');
    expect(t1.order?.id).toBe(id);
  });

  it('prices every line from the menu, never from the till', async () => {
    const cheat = await post(tokens.waiter1, '/api/orders', {
      type: 'TAKEAWAY',
      items: [{ kind: 'ITEM', menuItemId: naan, quantity: 1, unitPaisa: 1 }],
    });
    expect(cheat.status).toBe(400);

    const sold = await post(tokens.waiter1, '/api/orders', {
      type: 'TAKEAWAY',
      items: [{ kind: 'ITEM', menuItemId: soldOut, quantity: 1 }],
    });
    expect(sold.status).toBe(409);
    expect(sold.body.error.code).toBe('SOLD_OUT');

    const noSize = await post(tokens.waiter1, '/api/orders', {
      type: 'TAKEAWAY',
      items: [{ kind: 'ITEM', menuItemId: karahi.id, modifierIds: [spice.hot], quantity: 1 }],
    });
    expect(noSize.status).toBe(400);
    const twoSpices = await post(tokens.waiter1, '/api/orders', {
      type: 'TAKEAWAY',
      items: [{ ...karahiLine(), modifierIds: [spice.hot, spice.mild] }],
    });
    expect(twoSpices.status).toBe(400);
    const noTable = await post(tokens.waiter1, '/api/orders', {
      type: 'DINE_IN',
      items: [naanLine()],
    });
    expect(noTable.status).toBe(400);

    // A failed order uses no order number: the next one follows on directly.
    const before = await prisma.counter.findUnique({
      where: { restaurantId_name: { restaurantId: owner.restaurant.id, name: 'order' } },
    });
    const ok = await post(tokens.waiter1, '/api/orders', { type: 'TAKEAWAY', items: [naanLine()] });
    expect(ok.status).toBe(201);
    expect(ok.body.orderNo).toBe(before!.value + 1);

    const chef = await post(tokens.chef, '/api/orders', { type: 'TAKEAWAY', items: [naanLine()] });
    expect(chef.status).toBe(403);
  });

  it('holds and recalls an order', async () => {
    const held = await post(tokens.cashier, '/api/orders', {
      type: 'TAKEAWAY',
      customerName: 'Ayesha',
      customerPhone: '0300 1234567',
      items: [naanLine(2)],
      action: 'hold',
    });
    expect(held.status).toBe(201);
    expect(held.body.status).toBe('HELD');
    expect(held.body.items[0].status).toBe('PENDING'); // parked, not in the kitchen

    const list = (await get(tokens.waiter1, '/api/orders')).body as {
      id: string;
      status: string;
    }[];
    expect(list.find((o) => o.id === held.body.id)?.status).toBe('HELD');

    const back = await post(tokens.waiter1, `/api/orders/${held.body.id}/recall`);
    expect(back.body.status).toBe('OPEN');
    const sent = await post(tokens.waiter1, `/api/orders/${held.body.id}/kot`);
    expect(sent.status).toBe(201);
    expect(sent.body.items[0].status).toBe('NEW');
  });

  it('voids a line with a reason; once the kitchen has it, only a cashier or manager can', async () => {
    const o = await post(tokens.waiter1, '/api/orders', {
      type: 'DINE_IN',
      tableId: tables[1],
      items: [naanLine(4), { kind: 'ITEM', menuItemId: tea, quantity: 1 }],
    });
    const [naanRow, teaRow] = o.body.items as Line[];

    // Not sent yet: the waiter can void it, but must say why.
    const noReason = await post(
      tokens.waiter1,
      `/api/orders/${o.body.id}/items/${teaRow.id}/void`,
      {
        reason: '',
      },
    );
    expect(noReason.status).toBe(400);
    const v1 = await post(tokens.waiter1, `/api/orders/${o.body.id}/items/${teaRow.id}/void`, {
      reason: 'Guest changed mind',
    });
    expect(v1.status).toBe(200);

    await post(tokens.waiter1, `/api/orders/${o.body.id}/kot`);
    // In the kitchen now: the waiter needs a PIN; the cashier voids 1 of the 4 naan directly.
    const v2 = await post(tokens.waiter1, `/api/orders/${o.body.id}/items/${naanRow.id}/void`, {
      reason: 'Wrong item entered',
    });
    expect(v2.status).toBe(403);
    expect(v2.body.error.code).toBe('APPROVAL_NEEDED');
    const v3 = await post(tokens.cashier, `/api/orders/${o.body.id}/items/${naanRow.id}/void`, {
      reason: 'Wrong item entered',
      quantity: 1,
    });
    expect(v3.status).toBe(200);
    const lines = (v3.body as OrderBody).items.filter((i) => i.name === 'Garlic Naan');
    expect(lines.map((l) => `${l.quantity} ${l.status}`).sort()).toEqual(['1 VOIDED', '3 NEW']);
    expect((v3.body as OrderBody).totals.subtotal).toBe(36000); // 3 × 120, voids not charged

    // Voiding the whole order frees the table.
    expect(
      (await post(tokens.waiter1, `/api/orders/${o.body.id}/void`, { reason: 'Left' })).status,
    ).toBe(403);
    const gone = await post(tokens.cashier, `/api/orders/${o.body.id}/void`, {
      reason: 'Guests left',
    });
    expect(gone.body.status).toBe('VOIDED');
    const table = await prisma.diningTable.findUnique({ where: { id: tables[1] } });
    expect(table?.status).toBe('FREE');
    const add = await post(tokens.waiter1, `/api/orders/${o.body.id}/items`, {
      items: [naanLine()],
    });
    expect(add.body.error.code).toBe('ORDER_CLOSED');
  });

  it('moves an order to a free table, never onto a busy one', async () => {
    const a = await post(tokens.waiter1, '/api/orders', {
      type: 'DINE_IN',
      tableId: tables[2],
      items: [naanLine()],
    });
    const busy = await request(http)
      .patch(`/api/orders/${a.body.id}`)
      .set(as(tokens.waiter1))
      .send({ tableId: tables[0] });
    expect(busy.status).toBe(409);
    const moved = await request(http)
      .patch(`/api/orders/${a.body.id}`)
      .set(as(tokens.waiter1))
      .send({ tableId: tables[3], guests: 3 });
    expect(moved.status).toBe(200);
    expect(moved.body.table.id).toBe(tables[3]);
    // Since Day 11 a waiter's discount needs a manager's PIN.
    const discount = await request(http)
      .patch(`/api/orders/${a.body.id}`)
      .set(as(tokens.waiter1))
      .send({ discount: { kind: 'percent', bp: 1000 } });
    expect(discount.body.error.code).toBe('APPROVAL_NEEDED');
    const [old, now] = await Promise.all([
      prisma.diningTable.findUnique({ where: { id: tables[2] } }),
      prisma.diningTable.findUnique({ where: { id: tables[3] } }),
    ]);
    expect([old?.status, now?.status]).toEqual(['FREE', 'OCCUPIED']);
  });

  // ───────────────────────── Day 9 ─────────────────────────

  it('DONE WHEN (Day 9): a second round sends only the new items, not the whole order', async () => {
    const first = await post(tokens.waiter1, '/api/orders', {
      type: 'DINE_IN',
      tableId: tables[4],
      items: [karahiLine(), naanLine(4)],
      action: 'kot',
    });
    expect(first.status).toBe(201);
    const kot1 = (await get(tokens.chef, `/api/kots/${first.body.kotId}`)).body;
    expect(kot1.items.map((i: Line) => i.name)).toEqual(['Chicken Karahi', 'Garlic Naan']);
    expect(kot1.table).toBe('T5');

    const second = await post(tokens.waiter2, `/api/orders/${first.body.id}/items`, {
      items: [{ kind: 'ITEM', menuItemId: tea, quantity: 2 }],
      action: 'kot',
    });
    expect(second.status).toBe(200);
    const kot2 = (await get(tokens.chef, `/api/kots/${second.body.kotId}`)).body;
    expect(kot2.kotNo).toBe(kot1.kotNo + 1);
    expect(kot2.items.map((i: Line) => `${i.quantity}× ${i.name}`)).toEqual(['2× Doodh Patti']);

    // Nothing new: a third tap sends nothing.
    const again = await post(tokens.waiter1, `/api/orders/${first.body.id}/kot`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('NOTHING_TO_SEND');

    const board = (await get(tokens.chef, '/api/kots')).body as { id: string }[];
    expect(board.map((k) => k.id)).toEqual(expect.arrayContaining([kot1.id, kot2.id]));
  });

  // ───────────────────────── Day 10 ─────────────────────────

  it("DONE WHEN (Day 10): the chef marks Ready and the waiter's till hears it live", async () => {
    const connectAs = (token: string) =>
      new Promise<Socket>((resolve, reject) => {
        const s = connect(base, { path: SOCKET_PATH, auth: { token }, transports: ['websocket'] });
        s.on('connect', () => resolve(s));
        s.on('connect_error', reject);
      });
    const waiterTill = await connectAs(tokens.waiter1);
    const kitchen = await connectAs(tokens.chef);
    const nextEvent = <T>(s: Socket, name: string, match: (p: T) => boolean) =>
      new Promise<T>((resolve) => {
        const on = (p: T) => {
          if (match(p)) {
            s.off(name, on);
            resolve(p);
          }
        };
        s.on(name, on);
      });

    try {
      // The kitchen screen hears the new ticket.
      const arrived = nextEvent<{ id: string; items: Line[] }>(kitchen, 'kot:new', () => true);
      const order = await post(tokens.waiter1, '/api/orders', {
        type: 'TAKEAWAY',
        customerName: 'Bilal',
        items: [naanLine(2)],
        action: 'kot',
      });
      const ticket = await arrived;
      expect(ticket.id).toBe(order.body.kotId);

      // Start, then Ready: the waiter's till is told both times.
      const started = nextEvent<{ id: string; status: string }>(
        waiterTill,
        'kot:changed',
        (k) => k.id === ticket.id && k.status === 'PREPARING',
      );
      await request(http)
        .patch(`/api/kots/${ticket.id}`)
        .set(as(tokens.chef))
        .send({ status: 'PREPARING' });
      await started;

      const ready = nextEvent<{ id: string; status: string }>(
        waiterTill,
        'kot:changed',
        (k) => k.id === ticket.id && k.status === 'READY',
      );
      const orderPing = nextEvent<{ orderId: string }>(
        waiterTill,
        'order:changed',
        (p) => p.orderId === order.body.id,
      );
      const res = await request(http)
        .patch(`/api/kots/${ticket.id}`)
        .set(as(tokens.chef))
        .send({ status: 'READY' });
      expect(res.status).toBe(200);
      await Promise.all([ready, orderPing]);

      const fresh = (await get(tokens.waiter1, `/api/orders/${order.body.id}`)).body as OrderBody;
      expect(fresh.items.every((i) => i.status === 'READY')).toBe(true);

      // A waiter may only mark Served, then the ticket leaves the board.
      const cook = await request(http)
        .patch(`/api/kots/${ticket.id}`)
        .set(as(tokens.waiter1))
        .send({ status: 'PREPARING' });
      expect(cook.status).toBe(403);
      const served = await request(http)
        .patch(`/api/kots/${ticket.id}`)
        .set(as(tokens.waiter1))
        .send({ status: 'SERVED' });
      expect(served.body.status).toBe('SERVED');
      const board = (await get(tokens.chef, '/api/kots')).body as { id: string }[];
      expect(board.map((k) => k.id)).not.toContain(ticket.id);
    } finally {
      waiterTill.close();
      kitchen.close();
    }
  });

  it('works a ticket line by line', async () => {
    const o = await post(tokens.waiter1, '/api/orders', {
      type: 'TAKEAWAY',
      items: [karahiLine(), naanLine(2)],
      action: 'kot',
    });
    const kot = (await get(tokens.chef, `/api/kots/${o.body.kotId}`)).body as {
      items: Line[];
    };
    const patchLine = (lineId: string, status: string) =>
      request(http)
        .patch(`/api/kots/${o.body.kotId}/items/${lineId}`)
        .set(as(tokens.chef))
        .send({ status });

    const naanReady = await patchLine(kot.items[1].id, 'READY');
    expect(naanReady.body.status).toBe('PREPARING'); // the karahi is still cooking
    const allReady = await patchLine(kot.items[0].id, 'READY');
    expect(allReady.body.status).toBe('READY');
    expect(allReady.body.readyAt).not.toBeNull();
    const undo = await patchLine(kot.items[0].id, 'PREPARING');
    expect(undo.body.status).toBe('PREPARING');
    expect(undo.body.readyAt).toBeNull();
  });

  it('keeps every restaurant to its own orders, tickets and socket room', async () => {
    const mine = await post(tokens.waiter1, '/api/orders', {
      type: 'TAKEAWAY',
      items: [naanLine()],
      action: 'kot',
    });
    const other = await signup();
    expect((await get(other.accessToken, `/api/orders/${mine.body.id}`)).status).toBe(404);
    expect((await get(other.accessToken, `/api/kots/${mine.body.kotId}`)).status).toBe(404);
    const theirs = (await get(other.accessToken, '/api/orders')).body as unknown[];
    expect(theirs).toEqual([]);
    const steal = await post(other.accessToken, `/api/orders/${mine.body.id}/items`, {
      items: [naanLine()],
    });
    expect(steal.status).toBe(404);

    // A socket with no valid token is refused.
    const refused = await new Promise<string>((resolve) => {
      const s = connect(base, {
        path: SOCKET_PATH,
        auth: { token: 'nope' },
        transports: ['websocket'],
      });
      s.on('connect_error', (e) => {
        s.close();
        resolve(e.message);
      });
    });
    expect(refused).toBe('UNAUTHORIZED');
  });

  it('serves the same live updates by polling, for hosts without sockets (Vercel)', async () => {
    type Feed = {
      cursor: number;
      events: { id: number; event: string; payload: { id?: string } }[];
    };
    const start = (await get(tokens.chef, '/api/events')).body as Feed;
    expect(start.events).toEqual([]);

    const o = await post(tokens.waiter1, '/api/orders', {
      type: 'TAKEAWAY',
      items: [naanLine()],
      action: 'kot',
    });
    const feed = (await get(tokens.chef, `/api/events?after=${start.cursor}`)).body as Feed;
    expect(feed.events.map((e) => e.event)).toEqual(['order:changed', 'kot:new']);
    expect(feed.events[1].payload.id).toBe(o.body.kotId);
    expect(feed.cursor).toBe(feed.events[1].id);

    // Nothing new since the last poll; and another restaurant never sees these events.
    expect((await get(tokens.chef, `/api/events?after=${feed.cursor}`)).body.events).toEqual([]);
    const other = await signup();
    const theirs = (await get(other.accessToken, `/api/events?after=0`)).body as Feed;
    expect(theirs.events).toEqual([]);
    expect((await request(http).get('/api/events')).status).toBe(401);
  });
});

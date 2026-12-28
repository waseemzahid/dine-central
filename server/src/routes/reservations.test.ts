import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();
const uid = () => randomBytes(4).toString('hex');
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

type Table = {
  id: string;
  label: string;
  capacity: number;
  state: string;
  order: { id: string; orderNo: number; status: string; guests: number | null } | null;
  reservation: { id: string; guestName: string } | null;
};
type Booking = {
  id: string;
  ref: string;
  status: string;
  partySize: number;
  table: { id: string; label: string } | null;
  order: { id: string; orderNo: number } | null;
  deposit: { paid: number; refunded: number; held: number; onBill: boolean };
};

describe('floor setup, live table map and reservations (Days 16–17)', () => {
  let owner = '';
  let rid = '';
  const t = { cashier: '', waiter: '' };
  let naan = '';
  let hall = '';
  const tables: Record<string, string> = {};

  const post = (token: string, path: string, body: object = {}) =>
    request(app).post(path).set(as(token)).send(body);
  const get = (token: string, path: string) => request(app).get(path).set(as(token));
  const floor = async (token: string) => {
    const res = await get(token, '/api/floor');
    return (res.body as { name: string; tables: Table[] }[]).flatMap((a) => a.tables);
  };
  const tableOn = async (token: string, label: string) =>
    (await floor(token)).find((x) => x.label === label)!;
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
  /** The calendar date of an instant in the restaurant's time zone (default Europe/London). */
  const localDate = (iso: string, plusDays = 0) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(
      new Date(new Date(iso).getTime() + plusDays * 86_400_000),
    );

  beforeAll(async () => {
    const signup = await request(app)
      .post('/api/auth/signup')
      .send({
        restaurantName: `Test Kitchen ${uid()}`,
        ownerName: 'Floor Owner',
        email: `floor-${uid()}@test.dinecentral.pk`,
        password: 'secret123',
      });
    owner = signup.body.accessToken;
    rid = signup.body.restaurant.id;
    await openTrial(rid);
    const slug = signup.body.restaurant.slug;
    await request(app)
      .put('/api/staff/me/pin')
      .set(as(owner))
      .send({ pin: '7070', password: 'secret123' });
    for (const [name, role, pin] of [
      ['cashier', 'CASHIER', '5151'],
      ['waiter', 'WAITER', '5252'],
    ] as const) {
      await post(owner, '/api/staff', { name: `Test ${name}`, role, pin });
      const login = await request(app)
        .post('/api/auth/pin-login')
        .send({ restaurantSlug: slug, pin });
      t[name] = login.body.accessToken;
    }
    const cat = (await post(owner, '/api/menu/categories', { name: 'Breads' })).body.id;
    naan = (
      await post(owner, '/api/menu/items', {
        categoryId: cat,
        name: 'Garlic Naan',
        pricePaisa: 50000,
        taxInclusive: true,
      })
    ).body.id;
  });

  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { id: rid } });
    await prisma.$disconnect();
  });

  // ───────────────────────── Day 16 ─────────────────────────

  it('sets up areas and tables (owners and managers only)', async () => {
    expect((await post(t.waiter, '/api/floor/areas', { name: 'Hall' })).status).toBe(403);
    hall = (await post(owner, '/api/floor/areas', { name: 'Hall' })).body.id;
    const roof = (await post(owner, '/api/floor/areas', { name: 'Rooftop' })).body.id;
    for (const [label, capacity, areaId] of [
      ['H1', 4, hall],
      ['H2', 2, hall],
      ['R1', 6, roof],
    ] as const) {
      const res = await post(owner, '/api/floor/tables', { areaId, label, capacity });
      expect(res.status).toBe(201);
      tables[label] = res.body.id;
    }
    const dup = await post(owner, '/api/floor/tables', { areaId: hall, label: 'H1', capacity: 2 });
    expect(dup.body.error.code).toBe('TABLE_LABEL_TAKEN');

    // Rooftop first, and a table resized.
    await request(app)
      .put('/api/floor/areas/order')
      .set(as(owner))
      .send({ ids: [roof, hall] });
    await request(app).patch(`/api/floor/tables/${tables.H2}`).set(as(owner)).send({ capacity: 3 });
    const map = (await get(t.waiter, '/api/floor')).body as { name: string; tables: Table[] }[];
    expect(map.map((a) => a.name)).toEqual(['Rooftop', 'Hall']);
    expect(map[1].tables.find((x) => x.label === 'H2')!.capacity).toBe(3);
    expect(map.flatMap((a) => a.tables).every((x) => x.state === 'FREE')).toBe(true);
  });

  it('DONE WHEN (Day 16): opening an order turns the table red on every screen', async () => {
    // Another screen starts listening (polling screens and sockets get the same events).
    const cursor = (await get(t.cashier, '/api/events')).body.cursor as number;

    const o = await post(t.waiter, '/api/orders', {
      type: 'DINE_IN',
      tableId: tables.H1,
      guests: 3,
      items: [{ kind: 'ITEM', menuItemId: naan, quantity: 2 }],
      action: 'kot',
    });
    expect(o.status).toBe(201);

    const feed = (await get(t.cashier, `/api/events?after=${cursor}`)).body.events as {
      event: string;
      payload: { tableId?: string };
    }[];
    expect(feed.some((e) => e.event === 'order:changed' && e.payload.tableId === tables.H1)).toBe(
      true,
    );
    // The cashier's map (any screen) now shows H1 occupied, with the order on it.
    const h1 = await tableOn(t.cashier, 'H1');
    expect(h1.state).toBe('OCCUPIED');
    expect(h1.order).toMatchObject({ orderNo: o.body.orderNo, guests: 3 });

    // Bill printed, then paid: the table follows.
    const bill = await post(t.waiter, `/api/orders/${o.body.id}/bill`);
    expect((await tableOn(t.cashier, 'H1')).state).toBe('BILL_PRINTED');
    await post(t.cashier, '/api/shifts', { openingFloat: 0 });
    await post(t.cashier, `/api/invoices/${bill.body.id}/payments`, {
      method: 'CARD',
      amount: bill.body.total,
    });
    expect((await tableOn(t.cashier, 'H1')).state).toBe('FREE');
  });

  it('shows a table as reserved from an hour before its booking', async () => {
    const soon = await post(t.waiter, '/api/reservations', {
      guestName: 'Ayesha Khan',
      partySize: 2,
      startsAt: inMinutes(40),
      tableId: tables.H2,
      confirmed: true,
    });
    expect(soon.status).toBe(201);
    await post(t.waiter, '/api/reservations', {
      guestName: 'Later Guest',
      partySize: 2,
      startsAt: inMinutes(5 * 60),
      tableId: tables.R1,
    });
    const h2 = await tableOn(t.cashier, 'H2');
    expect(h2.state).toBe('RESERVED');
    expect(h2.reservation?.guestName).toBe('Ayesha Khan');
    expect((await tableOn(t.cashier, 'R1')).state).toBe('FREE'); // five hours away
  });

  it('hides a used table instead of deleting it, and keeps busy tables', async () => {
    const extra = await post(owner, '/api/floor/tables', {
      areaId: hall,
      label: 'H9',
      capacity: 2,
    });
    expect(
      (await request(app).delete(`/api/floor/tables/${extra.body.id}`).set(as(owner))).status,
    ).toBe(204);
    const used = await request(app).delete(`/api/floor/tables/${tables.H1}`).set(as(owner));
    expect(used.body.hidden).toBe(true); // it has a past order
    await request(app)
      .patch(`/api/floor/tables/${tables.H1}`)
      .set(as(owner))
      .send({ isActive: true });
    const area = await request(app).delete(`/api/floor/areas/${hall}`).set(as(owner));
    expect(area.body.error.code).toBe('AREA_HAS_TABLES');
  });

  // ───────────────────────── Day 17 ─────────────────────────

  it('lists bookings by date with search and filters for party size and status', async () => {
    const big = await post(t.cashier, '/api/reservations', {
      guestName: 'Bilal Ahmed',
      guestPhone: '0300 1234567',
      partySize: 8,
      startsAt: inMinutes(3 * 60),
      source: 'PHONE',
      notes: 'Birthday cake at 9',
    });
    expect(big.body.status).toBe('PENDING');
    expect(big.body.ref).toMatch(/^R-\d{4}$/);

    const day = localDate(big.body.startsAt);
    const list = async (qs: string) =>
      (
        (await get(t.cashier, `/api/reservations?date=${day}&${qs}`)).body.reservations as Booking[]
      ).map((r) => r.id);
    expect(await list('')).toContain(big.body.id);
    expect(await list('q=bilal')).toEqual([big.body.id]);
    expect(await list('q=03001234567')).toEqual([big.body.id]);
    expect(await list(`q=${big.body.ref}`)).toEqual([big.body.id]);
    expect(await list('q=birthday')).toEqual([big.body.id]);
    expect(await list('partyMin=7')).toEqual([big.body.id]);
    expect(await list('partyMax=2')).not.toContain(big.body.id);
    expect(await list('status=CONFIRMED')).not.toContain(big.body.id);
    const next = (await get(t.cashier, `/api/reservations?date=${localDate(big.body.startsAt, 1)}`))
      .body.reservations as Booking[];
    expect(next.map((r) => r.id)).not.toContain(big.body.id);
  });

  it('follows Pending → Confirmed → … and refuses jumps', async () => {
    const b = (
      await post(t.waiter, '/api/reservations', {
        guestName: 'Usman Tariq',
        partySize: 4,
        startsAt: inMinutes(120),
      })
    ).body as Booking;
    const jump = await post(t.waiter, `/api/reservations/${b.id}/status`, { status: 'COMPLETED' });
    expect(jump.body.error.code).toBe('BAD_STATUS');
    const bySeat = await post(t.waiter, `/api/reservations/${b.id}/status`, { status: 'SEATED' });
    expect(bySeat.body.error.code).toBe('USE_SEAT');
    expect(
      (await post(t.waiter, `/api/reservations/${b.id}/status`, { status: 'CONFIRMED' })).body
        .status,
    ).toBe('CONFIRMED');
    const noShow = await post(t.waiter, `/api/reservations/${b.id}/status`, { status: 'NO_SHOW' });
    expect(noShow.body.status).toBe('NO_SHOW');
    expect(noShow.body.closedAt).not.toBeNull();
    const back = await post(t.waiter, `/api/reservations/${b.id}/status`, {
      status: 'CONFIRMED',
    });
    expect(back.body.status).toBe('CONFIRMED'); // they turned up after all
  });

  it('DONE WHEN (Day 17): a seated reservation opens an order on its table in one tap', async () => {
    const b = (
      await post(t.waiter, '/api/reservations', {
        guestName: 'Sara Malik',
        guestPhone: '0321 7654321',
        partySize: 5,
        startsAt: inMinutes(10),
        tableId: tables.R1,
        confirmed: true,
      })
    ).body as Booking;

    // The deposit is a payment: it needs the open drawer (opened in the Day 16 test).
    const dep = await post(t.cashier, `/api/reservations/${b.id}/deposit`, {
      method: 'CASH',
      amount: 50000,
    });
    expect(dep.status).toBe(201);
    expect(dep.body.deposit).toMatchObject({ paid: 50000, held: 50000, onBill: false });
    expect(
      (await post(t.waiter, `/api/reservations/${b.id}/deposit`, { method: 'CASH', amount: 1 }))
        .status,
    ).toBe(403);

    // One tap.
    const seat = await post(t.waiter, `/api/reservations/${b.id}/seat`);
    expect(seat.status).toBe(201);
    expect(seat.body.reservation.status).toBe('SEATED');
    expect(seat.body.order).toMatchObject({
      type: 'DINE_IN',
      status: 'OPEN',
      guests: 5,
      customerName: 'Sara Malik',
      table: { id: tables.R1, label: 'R1' },
    });
    const r1 = await tableOn(t.cashier, 'R1');
    expect(r1.state).toBe('OCCUPIED');
    expect(r1.order?.id).toBe(seat.body.order.id);
    expect((await post(t.waiter, `/api/reservations/${b.id}/seat`)).body.error.code).toBe(
      'ALREADY_SEATED',
    );

    // The waiter orders on it; the bill takes the deposit off what is left to pay.
    await post(t.waiter, `/api/orders/${seat.body.order.id}/items`, {
      items: [{ kind: 'ITEM', menuItemId: naan, quantity: 4 }], // Rs 2,000 incl. tax
      action: 'kot',
    });
    const bill = (await post(t.waiter, `/api/orders/${seat.body.order.id}/bill`)).body;
    expect(bill.total).toBe(200000);
    expect(bill.paid).toBe(50000);
    expect(bill.balance).toBe(150000);
    const pay = await post(t.cashier, `/api/invoices/${bill.id}/payments`, {
      method: 'CASH',
      amount: 150000,
    });
    expect(pay.body.status).toBe('PAID');
    const done = (await get(t.cashier, `/api/reservations/${b.id}`)).body as Booking;
    expect(done.status).toBe('COMPLETED');
    expect(done.deposit.onBill).toBe(true);
    expect((await tableOn(t.cashier, 'R1')).state).toBe('FREE');
  });

  it('seats walk-ins too, and never on a busy table', async () => {
    const busy = await post(t.waiter, '/api/orders', {
      type: 'DINE_IN',
      tableId: tables.H1,
      items: [{ kind: 'ITEM', menuItemId: naan, quantity: 1 }],
    });
    const walkIn = (
      await post(t.waiter, '/api/reservations', {
        guestName: 'Walk-in',
        partySize: 2,
        startsAt: inMinutes(0),
        source: 'WALK_IN',
      })
    ).body as Booking;
    expect(walkIn.status).toBe('CONFIRMED');
    expect((await post(t.waiter, `/api/reservations/${walkIn.id}/seat`)).body.error.code).toBe(
      'PICK_TABLE',
    );
    const onBusy = await post(t.waiter, `/api/reservations/${walkIn.id}/seat`, {
      tableId: tables.H1,
    });
    expect(onBusy.body.error.code).toBe('TABLE_BUSY');
    expect(onBusy.body.error.message).toContain(`#${busy.body.orderNo}`);
  });

  it('a cancelled booking can have its deposit refunded with a manager PIN', async () => {
    const b = (
      await post(t.cashier, '/api/reservations', {
        guestName: 'Hamza Ali',
        partySize: 6,
        startsAt: inMinutes(240),
      })
    ).body as Booking;
    await post(t.cashier, `/api/reservations/${b.id}/deposit`, {
      method: 'APPLE_PAY',
      amount: 200000,
    });
    const early = await post(t.cashier, `/api/reservations/${b.id}/deposit-refund`, {
      method: 'APPLE_PAY',
      reason: 'Plans changed',
      approvalPin: '7070',
    });
    expect(early.body.error.code).toBe('BOOKING_NOT_CANCELLED');
    await post(t.cashier, `/api/reservations/${b.id}/status`, {
      status: 'CANCELLED',
      reason: 'Plans changed',
    });
    const noPin = await post(t.cashier, `/api/reservations/${b.id}/deposit-refund`, {
      method: 'APPLE_PAY',
      reason: 'Plans changed',
    });
    expect(noPin.body.error.code).toBe('APPROVAL_NEEDED');
    const ok = await post(t.cashier, `/api/reservations/${b.id}/deposit-refund`, {
      method: 'APPLE_PAY',
      reason: 'Plans changed',
      approvalPin: '7070',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.deposit).toMatchObject({ paid: 200000, refunded: 200000, held: 0 });
    expect(ok.body.cancelReason).toBe('Plans changed');

    // The drawer counted both the deposit and its refund.
    const shift = (await get(t.cashier, '/api/shifts/current')).body;
    const jazz = shift.modes.find((m: { method: string }) => m.method === 'APPLE_PAY');
    expect(jazz).toMatchObject({ received: 200000, refunded: 200000, net: 0 });
  });
});

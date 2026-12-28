import { openTrial } from '../test/trial.js';
import { rectsOverlap, type Rect } from '@dine/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();
const uid = () => Math.random().toString(36).slice(2, 10);
type T = Rect & { id: string; label: string; isActive: boolean; capacity: number };
type Floor = {
  id: string;
  name: string;
  planW: number;
  planH: number;
  zones: (Rect & { id: string; name: string })[];
  tables: T[];
};

describe('drawn floor plan, portions and ready photos', () => {
  const tokens: Record<string, string> = {};
  const rids: string[] = [];
  let hall = '';
  const t: Record<string, string> = {};

  const call = (
    who: string,
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    body?: object,
  ) => request(app)[method](`/api${path}`).set('Authorization', `Bearer ${tokens[who]}`).send(body);
  const setup = async () => (await call('owner', 'get', '/floor/setup')).body as Floor[];
  const tableAt = async (label: string) =>
    (await setup()).flatMap((f) => f.tables).find((x) => x.label === label)!;
  const add = async (areaId: string, label: string, capacity = 4) =>
    (await call('owner', 'post', '/floor/tables', { areaId, label, capacity })).body.id as string;

  beforeAll(async () => {
    for (const who of ['owner', 'other']) {
      const s = await request(app)
        .post('/api/auth/signup')
        .send({
          restaurantName: `Plan ${uid()}`,
          ownerName: 'Plan Owner',
          email: `plan-${uid()}@test.dinecentral.pk`,
          password: 'secret123',
        });
      tokens[who] = s.body.accessToken;
      rids.push(s.body.restaurant.id);
      await openTrial(s.body.restaurant.id);
      if (who === 'owner') {
        await call('owner', 'post', '/staff', { name: 'Test Waiter', role: 'WAITER', pin: '5252' });
        const login = await request(app)
          .post('/api/auth/pin-login')
          .send({ restaurantSlug: s.body.restaurant.slug, pin: '5252' });
        tokens.waiter = login.body.accessToken;
      }
    }
    hall = (await call('owner', 'post', '/floor/areas', { name: 'Ground floor' })).body.id;
    for (const l of ['T1', 'T2', 'T3']) t[l] = await add(hall, l);
  });
  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { id: { in: rids } } });
    await prisma.$disconnect();
  });

  it('places new tables side by side and saves where one is dragged, for the till too', async () => {
    const [floor] = await setup();
    for (const a of floor.tables)
      for (const b of floor.tables) if (a !== b) expect(rectsOverlap(a, b)).toBe(false);

    const before = { T1: await tableAt('T1'), T3: await tableAt('T3') };
    const res = await call('owner', 'put', `/floor/areas/${hall}/layout`, {
      tables: [{ id: t.T2, x: 15, y: 9 }],
    });
    expect(res.status).toBe(204);
    expect(await tableAt('T2')).toMatchObject({ x: 15, y: 9 });
    expect(await tableAt('T1')).toEqual(before.T1); // nobody else moved
    expect(await tableAt('T3')).toEqual(before.T3);

    const till = (await call('waiter', 'get', '/floor')).body as Floor[];
    expect(till[0].tables.find((x) => x.label === 'T2')).toMatchObject({ x: 15, y: 9, w: 3, h: 3 });
  });

  it('refuses a table on top of another, off the plan, or moved by a waiter or a stranger', async () => {
    const put = (who: string, x: number, y: number) =>
      call(who, 'put', `/floor/areas/${hall}/layout`, { tables: [{ id: t.T1, x, y }] });
    const on = await put('owner', 14, 8);
    expect(on.status).toBe(409);
    expect(on.body.error).toMatchObject({ code: 'TABLE_OVERLAP', message: 'T1 would stand on T2' });
    expect((await put('owner', 23, 0)).body.error.code).toBe('OFF_PLAN');
    expect((await put('waiter', 1, 10)).status).toBe(403);
    expect((await put('other', 1, 10)).status).toBe(404);
  });

  it('finds the closest place when a table grows into its neighbour', async () => {
    await call('owner', 'put', `/floor/areas/${hall}/layout`, {
      tables: [
        { id: t.T1, x: 0, y: 4 },
        { id: t.T3, x: 3, y: 4 },
      ],
    });
    await call('owner', 'patch', `/floor/tables/${t.T1}`, { capacity: 8 });
    const a = await tableAt('T1');
    const b = await tableAt('T3');
    expect(a).toMatchObject({ capacity: 8, w: 5 });
    expect(b).toMatchObject({ x: 3, y: 4 });
    expect(rectsOverlap(a, b)).toBe(false);
  });

  it('adds, moves, renames and removes portions without touching the tables', async () => {
    const made = await call('owner', 'post', `/floor/areas/${hall}/zones`, { name: 'Family hall' });
    expect(made.status).toBe(201);
    const id = made.body.id;
    await call('owner', 'put', `/floor/areas/${hall}/layout`, {
      zones: [{ id, x: 12, y: 2, w: 12, h: 11 }],
    });
    await call('owner', 'patch', `/floor/zones/${id}`, { name: 'Family' });
    const till = (await call('waiter', 'get', '/floor')).body as Floor[];
    expect(till[0].zones).toEqual([{ id, name: 'Family', x: 12, y: 2, w: 12, h: 11 }]);
    expect((await call('other', 'delete', `/floor/zones/${id}`)).status).toBe(404);
    expect((await call('owner', 'delete', `/floor/zones/${id}`)).status).toBe(204);
    expect(await tableAt('T2')).toMatchObject({ x: 15, y: 9 });
  });

  it('will not make a floor smaller than what stands on it', async () => {
    const small = await call('owner', 'patch', `/floor/areas/${hall}`, { planW: 14 });
    expect(small.body.error.message).toBe('Table T2 would be off the plan. Move it first');
    expect((await call('owner', 'patch', `/floor/areas/${hall}`, { planW: 30 })).status).toBe(200);
  });

  it('keeps a booked table, and brings a removed one back by its name', async () => {
    const booked = await call('owner', 'post', '/reservations', {
      guestName: 'Ayesha',
      guestPhone: '03001234567',
      partySize: 2,
      startsAt: new Date(Date.now() + 26 * 3_600_000).toISOString(),
      tableId: t.T3,
    });
    expect(booked.status).toBe(201);
    const no = await call('owner', 'delete', `/floor/tables/${t.T3}`);
    expect(no.body.error.code).toBe('TABLE_BOOKED');
    await call('owner', 'post', `/reservations/${booked.body.id}/status`, {
      status: 'CANCELLED',
      reason: 'Changed plans',
    });
    expect((await call('owner', 'delete', `/floor/tables/${t.T3}`)).body.hidden).toBe(true);

    const roof = (await call('owner', 'post', '/floor/areas', { name: 'Rooftop' })).body.id;
    expect(await add(roof, 'T3', 6)).toBe(t.T3); // the same table, with its history
    expect(await tableAt('T3')).toMatchObject({ isActive: true, capacity: 6 });
    expect((await call('owner', 'delete', `/floor/areas/${roof}`)).body.error.code).toBe(
      'AREA_HAS_TABLES',
    );
    // Once it is only kept for old bookings, the floor can go.
    await call('owner', 'delete', `/floor/tables/${t.T3}`);
    expect((await call('owner', 'delete', `/floor/areas/${roof}`)).status).toBe(204);
  });

  it('gives dishes without a photo the one that fits, and leaves the others alone', async () => {
    const cat = (await call('owner', 'post', '/menu/categories', { name: 'Mains' })).body.id;
    const own = 'https://example.com/mine.jpg';
    for (const [name, imageUrl] of [
      ['Chicken Biryani', undefined],
      ['Mutton Karahi', own],
      ['Prawn Tempura', undefined],
    ] as const)
      await call('owner', 'post', '/menu/items', {
        categoryId: cat,
        name,
        pricePaisa: 1000,
        imageUrl,
      });
    const res = await call('owner', 'post', '/menu/images/library', {});
    expect(res.body).toEqual({ added: 1, without: 1 });
    const items = (await call('owner', 'get', '/menu/items')).body as {
      name: string;
      imageUrl: string | null;
    }[];
    const photo = (name: string) => items.find((i) => i.name === name)!.imageUrl;
    expect(photo('Chicken Biryani')).toBe('/dishes/chicken-biryani.webp');
    expect(photo('Mutton Karahi')).toBe(own);
    expect(photo('Prawn Tempura')).toBeNull();
    expect((await call('waiter', 'post', '/menu/images/library', {})).status).toBe(403);
  });
});

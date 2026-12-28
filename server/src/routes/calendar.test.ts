import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();
const MIN = 60_000;

describe('booking calendar and the double-booking rule (Days 18–19)', () => {
  let owner = '';
  let rid = '';
  let userId = '';
  const tables: Record<string, string> = {};
  // 8 pm in London, ten days from now: far from anything happening "now".
  const day = new Date(Date.now() + 10 * 24 * 60 * MIN).toISOString().slice(0, 10);
  const utcEight = Date.parse(`${day}T20:00:00Z`);
  const londonHour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London',
      hour: 'numeric',
      hourCycle: 'h23',
    }).format(utcEight),
  );
  const eight = utcEight - (londonHour - 20) * 60 * MIN; // GMT in winter, BST in summer
  const at = (minutes: number) => new Date(eight + minutes * MIN).toISOString();

  const call = (method: 'post' | 'patch' | 'get', path: string, body?: object) =>
    request(app)
      [method](path)
      .set({ Authorization: `Bearer ${owner}` })
      .send(body);
  const book = (guestName: string, startsAt: string, table: string, extra: object = {}) =>
    call('post', '/api/reservations', {
      guestName,
      partySize: 2,
      startsAt,
      tableId: tables[table],
      ...extra,
    });

  beforeAll(async () => {
    const id = randomBytes(4).toString('hex');
    const signup = await request(app)
      .post('/api/auth/signup')
      .send({
        restaurantName: `Test Kitchen ${id}`,
        ownerName: 'Calendar Owner',
        email: `calendar-${id}@test.dinecentral.pk`,
        password: 'secret123',
      });
    owner = signup.body.accessToken;
    rid = signup.body.restaurant.id;
    await openTrial(rid);
    userId = signup.body.user.id;
    const areaId = (await call('post', '/api/floor/areas', { name: 'Hall' })).body.id;
    for (const [label, capacity] of [
      ['A', 4],
      ['B', 4],
      ['C', 2],
      ['D', 4],
      ['E', 4],
      ['F', 4],
    ] as const)
      tables[label] = (
        await call('post', '/api/floor/tables', { areaId, label, capacity })
      ).body.id;
  });
  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { id: rid } });
    await prisma.$disconnect();
  });

  it('DONE WHEN (Day 19): a taken table at an overlapping time is blocked with a clear message', async () => {
    expect((await book('Ayesha Khan', at(0), 'A')).status).toBe(201); // 8:00 to 9:30

    for (const start of [-89, 0, 60, 89]) {
      const clash = await book('Bilal', at(start), 'A');
      expect(clash.status).toBe(409);
      expect(clash.body.error.code).toBe('TABLE_TAKEN');
      expect(clash.body.error.message).toMatch(
        /^Table A is booked for Ayesha Khan \(2 guests\) from 20:00 to 21:30\. Pick another/i,
      );
    }
    // Back to back is fine on both sides, and so is another table at the same time.
    expect((await book('Before', at(-90), 'A')).status).toBe(201);
    expect((await book('After', at(90), 'A')).status).toBe(201);
    expect((await book('Next table', at(0), 'B')).status).toBe(201);
  });

  it('two people booking the same table at the same moment: only one gets it', async () => {
    const tries = await Promise.all(
      Array.from({ length: 6 }, (_, i) => book(`Caller ${i}`, at(24 * 60 + i * 10), 'A')),
    );
    expect(tries.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
  });

  it('checks moves too, and an edit never resets the length of a booking', async () => {
    const b = (await book('Mover', at(0), 'D', { durationMin: 150 })).body;
    const noted = await call('patch', `/api/reservations/${b.id}`, { notes: 'Window seat' });
    expect(noted.body.durationMin).toBe(150);

    const blocked = await call('patch', `/api/reservations/${b.id}`, { tableId: tables.B });
    expect(blocked.body.error.code).toBe('TABLE_TAKEN');
    // A small shift overlaps only with itself.
    const shifted = await call('patch', `/api/reservations/${b.id}`, { startsAt: at(15) });
    expect(shifted.status).toBe(200);
    expect(shifted.body).toMatchObject({ durationMin: 150, table: { label: 'D' } });
  });

  it('warns when the party is bigger than the table, and staff can accept it', async () => {
    const small = await book('Big party', at(0), 'C', { partySize: 5 });
    expect(small.status).toBe(409);
    expect(small.body.error).toEqual({
      code: 'TABLE_TOO_SMALL',
      message: 'Table C seats 2, but the party is 5',
    });
    const ok = await book('Big party', at(0), 'C', { partySize: 5, allowSmallTable: true });
    expect(ok.status).toBe(201);
    // Accepted once: changing the time does not ask again, adding guests does.
    const later = await call('patch', `/api/reservations/${ok.body.id}`, { startsAt: at(30) });
    expect(later.status).toBe(200);
    const more = await call('patch', `/api/reservations/${ok.body.id}`, { partySize: 6 });
    expect(more.body.error.code).toBe('TABLE_TOO_SMALL');
  });

  it('a cancelled booking frees its table, and comes back without it if someone took it', async () => {
    const first = (await book('First', at(0), 'E')).body;
    await call('post', `/api/reservations/${first.id}/status`, { status: 'CANCELLED' });
    expect((await book('Second', at(30), 'E')).status).toBe(201);
    const back = await call('post', `/api/reservations/${first.id}/status`, {
      status: 'CONFIRMED',
    });
    expect(back.body).toMatchObject({ status: 'CONFIRMED', table: null });
    expect(back.body.tableLost).toContain('Table E is booked for Second');
  });

  it('counts the guests sitting there now, for the turn time the owner set', async () => {
    const order = await prisma.order.create({
      data: {
        restaurantId: rid,
        orderNo: 9001,
        type: 'DINE_IN',
        tableId: tables.F,
        createdById: userId,
      },
    });
    const soon = (m: number) => new Date(Date.now() + m * MIN).toISOString();
    const taken = await book('Soon', soon(60), 'F');
    expect(taken.body.error.message).toContain('has guests now (order #9001)');

    await call('patch', '/api/settings', { turnTimeMin: 45 });
    const ok = await book('Soon', soon(60), 'F');
    expect(ok.status).toBe(201);
    expect(ok.body.durationMin).toBe(45); // new bookings use it as their length

    // A party cannot be seated at a table promised to someone else.
    await prisma.order.update({ where: { id: order.id }, data: { status: 'PAID' } });
    const other = await call('post', '/api/reservations', {
      guestName: 'Early bird',
      partySize: 2,
      startsAt: soon(0),
      durationMin: 90,
    });
    const seat = await call('post', `/api/reservations/${other.body.id}/seat`, {
      tableId: tables.F,
    });
    expect(seat.body.error.message).toContain('Table F is booked for Soon');
  });

  it('tells the form which tables are free before saving', async () => {
    const q = (extra = '') =>
      call(
        'get',
        `/api/reservations/availability?startsAt=${encodeURIComponent(at(30))}&durationMin=60${extra}`,
      );
    const all = (await q()).body.tables as { label: string; taken: string | null }[];
    expect(all.map((x) => x.label)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
    expect(all.find((x) => x.label === 'A')!.taken).toContain('is booked for Ayesha Khan');
    expect(all.find((x) => x.label === 'F')!.taken).toBeNull();
    // The booking being edited does not block itself.
    const mine = await prisma.reservation.findFirstOrThrow({
      where: { restaurantId: rid, guestName: 'Next table' },
    });
    const edit = (await q(`&except=${mine.id}`)).body.tables as typeof all;
    expect(edit.find((x) => x.label === 'B')!.taken).toBeNull();
  });

  it('Day 18: serves a period of bookings, only its own restaurant’s, and not endless ones', async () => {
    const range = (from: string, to: string) =>
      call(
        'get',
        `/api/reservations/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      );
    // From 9 pm: Ayesha (8:00–9:30) is still at her table, "Before" (6:30–8:00) is not.
    const res = await range(at(60), at(120));
    const names = (res.body.reservations as { guestName: string }[]).map((r) => r.guestName);
    expect(names).toContain('Ayesha Khan');
    expect(names).toContain('After');
    expect(names).not.toContain('Before');
    expect((await range(at(0), at(60 * 24 * 60))).status).toBe(400);
    const others = await prisma.reservation.count({
      where: {
        restaurantId: { not: rid },
        id: { in: res.body.reservations.map((r: { id: string }) => r.id) },
      },
    });
    expect(others).toBe(0);
  });
});

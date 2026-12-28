import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { dailySweep, runDueJobs, runMessages } from '../lib/message-jobs.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();
const HOUR = 3_600_000;

/** A stand-in for Meta's Graph API: records what was sent and answers like WhatsApp does. */
interface Sent {
  method: string;
  path: string;
  auth: string;
  body: Record<string, unknown>;
  at: number;
}
function fakeGraph() {
  const sent: Sent[] = [];
  const approved = new Set<string>();
  let n = 0;
  const server: Server = createServer((req: IncomingMessage, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const path = (req.url ?? '').split('?')[0];
      sent.push({
        method: req.method ?? '',
        path,
        auth: String(req.headers.authorization),
        body,
        at: Date.now(),
      });
      res.setHeader('Content-Type', 'application/json');
      if (path.endsWith('/messages'))
        return res.end(JSON.stringify({ messages: [{ id: `wamid.TEST${++n}` }] }));
      if (path.endsWith('/message_templates') && req.method === 'POST') {
        approved.add(body.name);
        return res.end(
          JSON.stringify({ id: `tpl-${body.name}`, status: 'PENDING', category: body.category }),
        );
      }
      if (path.endsWith('/message_templates'))
        return res.end(
          JSON.stringify({
            data: [...approved].map((name) => ({
              id: `tpl-${name}`,
              name,
              language: 'en',
              status: 'APPROVED',
            })),
          }),
        );
      res.statusCode = 404;
      res.end(JSON.stringify({ error: { message: 'Unknown path' } }));
    });
  });
  return { server, sent, approved };
}

describe('loyalty, WhatsApp, automations and the QR menu (Days 31-35)', () => {
  const graph = fakeGraph();
  let owner = '';
  let cashier = '';
  let slug = '';
  let rid = '';
  let platter = ''; // Rs 2,500 with tax inside, so the bill is exactly Rs 2,500
  let naan = ''; // Rs 100
  let table = '';
  const PHONE = { ayesha: '07700 900123', bilal: '07700 900456', walkIn: '07700 900789' };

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
  const pub = (method: 'get' | 'post' | 'patch', path: string, body?: object) =>
    request(app)
      [method](`/api/public${path}`)
      .send(body ?? (method === 'get' ? undefined : {}));
  const order = (
    phone: string | null,
    items: { dish: string; quantity?: number }[] = [{ dish: platter }],
  ) =>
    call(cashier, 'post', '/orders', {
      type: 'TAKEAWAY',
      ...(phone && { customerPhone: phone }),
      items: items.map((i) => ({ kind: 'ITEM', menuItemId: i.dish, quantity: i.quantity ?? 1 })),
      action: 'kot',
    });
  const bill = async (orderId: string) =>
    (await call(cashier, 'post', `/orders/${orderId}/bill`)).body;
  const payInFull = async (invoice: { id: string; total: number }) => {
    const r = await call(cashier, 'post', `/invoices/${invoice.id}/payments`, {
      method: 'CASH',
      amount: invoice.total,
    });
    expect(r.status).toBe(201);
    return r.body;
  };
  const guestByPhone = (phone: string) =>
    prisma.guest.findFirstOrThrow({
      where: { restaurantId: rid, phone: phone.replace(/\s/g, '') },
    });
  const messagesTo = (template: string) =>
    graph.sent.filter(
      (s) =>
        s.path.endsWith('/messages') && (s.body.template as { name: string }).name === template,
    );

  beforeAll(async () => {
    await new Promise<void>((done) => graph.server.listen(0, '127.0.0.1', done));
    process.env.WHATSAPP_GRAPH_URL = `http://127.0.0.1:${(graph.server.address() as AddressInfo).port}`;
    const uid = randomBytes(4).toString('hex');
    const signup = await request(app)
      .post('/api/auth/signup')
      .send({
        restaurantName: `Week Seven ${uid}`,
        ownerName: 'Week Seven',
        email: `week7-${uid}@test.dinecentral.pk`,
        password: 'secret123',
      });
    owner = signup.body.accessToken;
    rid = signup.body.restaurant.id;
    await openTrial(rid);
    slug = signup.body.restaurant.slug;
    await call(owner, 'put', '/staff/me/pin', { pin: '7070', password: 'secret123' });
    await call(owner, 'post', '/staff', { name: 'Test Cashier', role: 'CASHIER', pin: '7171' });
    cashier = (
      await request(app).post('/api/auth/pin-login').send({ restaurantSlug: slug, pin: '7171' })
    ).body.accessToken;
    await call(owner, 'patch', '/settings', {
      taxRateBp: 1600,
      pricesIncludeTax: false,
      serviceChargeBp: 0,
    });
    // The sums below were written for 1 point per 10,000 and 100 off per point (in minor units).
    await call(owner, 'patch', '/loyalty/settings', {
      earnPaisaPerPoint: 10000,
      pointValuePaisa: 100,
    });
    const cat = (await call(owner, 'post', '/menu/categories', { name: 'Mains' })).body.id;
    platter = (
      await call(owner, 'post', '/menu/items', {
        categoryId: cat,
        name: 'Family Platter',
        pricePaisa: 250000,
        taxInclusive: true,
      })
    ).body.id;
    naan = (
      await call(owner, 'post', '/menu/items', {
        categoryId: cat,
        name: 'Naan',
        pricePaisa: 10000,
        taxInclusive: true,
      })
    ).body.id;
    const area = (await call(owner, 'post', '/floor/areas', { name: 'Hall' })).body.id;
    table = (await call(owner, 'post', '/floor/tables', { areaId: area, label: 'Q1', capacity: 4 }))
      .body.id;
    await call(cashier, 'post', '/shifts', { openingFloat: 500000 });
  });

  afterAll(async () => {
    delete process.env.WHATSAPP_GRAPH_URL;
    await new Promise((done) => graph.server.close(done));
    await prisma.restaurant.deleteMany({ where: { id: rid } });
    await prisma.$disconnect();
  }, 60_000);

  // ───────────────────────── Day 31 ─────────────────────────

  it('a guest joins from the QR page; a second try never reveals the card', async () => {
    const join = await pub('post', `/r/${slug}/join`, {
      name: 'Ayesha Khan',
      phone: PHONE.ayesha,
      offers: true,
    });
    expect(join.status).toBe(201);
    expect(join.body).toMatchObject({ status: 'JOINED' });
    expect(join.body.cardToken).toMatch(/^[\w-]{20}$/);

    // Someone typing her number gets nothing back; the link would go to her own WhatsApp.
    const again = await pub('post', `/r/${slug}/join`, {
      name: 'Somebody Else',
      phone: '+44 7700 900123',
    });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ status: 'ALREADY_MEMBER', sentOnWhatsApp: false });
    expect((await guestByPhone(PHONE.ayesha)).name).toBe('Ayesha Khan');

    await pub('post', `/r/${slug}/join`, { name: 'Bilal Ahmed', phone: PHONE.bilal });
    const card = await pub('get', `/cards/${join.body.cardToken}`);
    expect(card.body).toMatchObject({
      name: 'Ayesha',
      member: { points: 0, tier: 'BRONZE' },
      offers: true,
    });
    expect((await pub('get', '/cards/not-a-real-card-token-xx')).status).toBe(404);
  });

  it('DONE WHEN (Day 31): paying a Rs 2,500 bill adds 25 points to the right guest', async () => {
    const o = (await order(PHONE.ayesha)).body;
    const invoice = await bill(o.id);
    expect(invoice.total).toBe(250000);
    expect((await guestByPhone(PHONE.ayesha)).points).toBe(0); // not before it is paid
    await payInFull(invoice);

    const ayesha = await guestByPhone(PHONE.ayesha);
    expect(ayesha).toMatchObject({ points: 25, lifetimePoints: 25 });
    expect((await guestByPhone(PHONE.bilal)).points).toBe(0);
    const ledger = await prisma.loyaltyEntry.findMany({ where: { guestId: ayesha.id } });
    expect(ledger).toMatchObject([
      { kind: 'EARN', points: 25, balance: 25, invoiceId: invoice.id },
    ]);

    // A guest who never joined earns nothing, even with a number on the order.
    const walkIn = (await order(PHONE.walkIn)).body;
    await payInFull(await bill(walkIn.id));
    expect((await guestByPhone(PHONE.walkIn)).points).toBe(0);
  });

  it('a refund takes back the points it paid for, in proportion', async () => {
    const o = (await order(PHONE.bilal)).body;
    const invoice = await bill(o.id);
    await payInFull(invoice);
    expect((await guestByPhone(PHONE.bilal)).points).toBe(25);
    const refund = (amount: number) =>
      call(owner, 'post', `/invoices/${invoice.id}/refunds`, {
        amount,
        method: 'CASH',
        reason: 'Cold food',
      });
    expect((await refund(125000)).status).toBe(201);
    expect(await guestByPhone(PHONE.bilal)).toMatchObject({ points: 13, lifetimePoints: 13 });
    expect((await refund(125000)).status).toBe(201);
    expect(await guestByPhone(PHONE.bilal)).toMatchObject({ points: 0, lifetimePoints: 0 });
  });

  it('staff can sign a guest up from the till and adjust points with a reason', async () => {
    const r = await call(cashier, 'post', '/loyalty/members', {
      phone: '07700 900222',
      name: 'Sana',
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ joined: true, points: 0, tier: 'BRONZE' });
    // Only managers change balances by hand.
    expect(
      (
        await call(cashier, 'post', `/loyalty/members/${r.body.id}/adjust`, {
          points: 50,
          note: 'Birthday',
        })
      ).status,
    ).toBe(403);
    const ayesha = await guestByPhone(PHONE.ayesha);
    expect(
      (
        await call(owner, 'post', `/loyalty/members/${ayesha.id}/adjust`, {
          points: 500,
          note: 'Welcome gift',
        })
      ).status,
    ).toBe(200);
    expect((await guestByPhone(PHONE.ayesha)).points).toBe(525);
    const m = await call(cashier, 'get', `/loyalty/members/${ayesha.id}`);
    expect(m.body.history[0]).toMatchObject({
      kind: 'ADJUST',
      points: 500,
      balance: 525,
      note: 'Welcome gift',
      by: 'Week Seven',
    });
  });

  // ───────────────────────── Day 32 ─────────────────────────

  it('tiers follow lifetime points with the thresholds the owner sets', async () => {
    expect((await call(cashier, 'patch', '/loyalty/settings', { silverAt: 20 })).status).toBe(403);
    const bad = await call(owner, 'patch', '/loyalty/settings', { silverAt: 3000, goldAt: 2000 });
    expect(bad.body.error.code).toBe('BAD_TIERS');
    await call(owner, 'patch', '/loyalty/settings', {
      silverAt: 20,
      goldAt: 300,
      platinumAt: 1000,
    });
    const card = await pub('get', `/cards/${(await guestByPhone(PHONE.ayesha)).cardToken}`);
    // 25 earned points make her Silver; the 500 given by hand do not count towards a tier.
    expect(card.body.member).toMatchObject({ points: 525, lifetimePoints: 25, tier: 'SILVER' });
    expect(card.body.member.next).toEqual({ tier: 'GOLD', pointsToGo: 275 });
  });

  it('DONE WHEN (Day 32): redeeming 200 points reduces the bill and the balance together', async () => {
    const o = (await order(PHONE.ayesha)).body;
    const tooMany = await call(cashier, 'post', `/orders/${o.id}/points`, { points: 600 });
    expect(tooMany.body.error.code).toBe('NOT_ENOUGH_POINTS');

    const asked = await call(cashier, 'post', `/orders/${o.id}/points`, { points: 200 });
    expect(asked.status).toBe(200);
    expect(asked.body.points).toEqual({ asked: 200, used: 200, value: 20000 });
    expect(asked.body.totals.total).toBe(230000);
    expect((await guestByPhone(PHONE.ayesha)).points).toBe(525); // still hers until the bill prints

    const invoice = await bill(o.id);
    expect(invoice).toMatchObject({
      total: 230000,
      discount: 20000,
      pointsRedeemed: 200,
      pointsValue: 20000,
      discountLabel: '200 points',
    });
    expect((await guestByPhone(PHONE.ayesha)).points).toBe(325);

    // Reopening the bill gives them back; printing again takes them again.
    const reopen = await call(owner, 'post', `/orders/${o.id}/reopen`, {
      reason: 'Adding dessert',
    });
    expect(reopen.status).toBe(200);
    expect((await guestByPhone(PHONE.ayesha)).points).toBe(525);
    const again = await bill(o.id);
    expect(again.total).toBe(230000);
    expect((await guestByPhone(PHONE.ayesha)).points).toBe(325);

    await payInFull(again);
    // Paid Rs 2,300: 23 points earned on what she paid.
    expect(await guestByPhone(PHONE.ayesha)).toMatchObject({ points: 348, lifetimePoints: 48 });
    const kinds = (
      await prisma.loyaltyEntry.findMany({
        where: { invoiceId: { in: [invoice.id, again.id] } },
        orderBy: { createdAt: 'asc' },
      })
    ).map((e) => `${e.kind} ${e.points}`);
    expect(kinds).toEqual(['REDEEM -200', 'RESTORE 200', 'REDEEM -200', 'EARN 23']);
  });

  it('points never pay for more than the food, and need a member on the order', async () => {
    const small = (await order(PHONE.ayesha, [{ dish: naan }])).body; // Rs 100
    const r = await call(cashier, 'post', `/orders/${small.id}/points`, { points: 300 });
    expect(r.body.points).toEqual({ asked: 300, used: 100, value: 10000 });
    expect(r.body.totals.total).toBe(0);
    await call(cashier, 'post', `/orders/${small.id}/points`, { points: 0 });

    const stranger = (await order(PHONE.walkIn, [{ dish: naan }])).body;
    expect(
      (await call(cashier, 'post', `/orders/${stranger.id}/points`, { points: 10 })).body.error
        .code,
    ).toBe('NOT_A_MEMBER');
  });

  it('the leaderboard ranks guests by points earned', async () => {
    const r = await call(cashier, 'get', '/loyalty/leaderboard?days=30');
    expect(r.body.rows[0]).toMatchObject({
      rank: 1,
      name: 'Ayesha Khan',
      earned: 48,
      tier: 'SILVER',
    });
    expect(r.body.rows.some((x: { name: string }) => x.name === 'Bilal Ahmed')).toBe(false); // refunded
  });

  // ───────────────────────── Day 33 ─────────────────────────

  const book = (hoursAhead: number, extra: object = {}) =>
    call(cashier, 'post', '/reservations', {
      guestName: 'Ayesha Khan',
      guestPhone: PHONE.ayesha,
      partySize: 4,
      startsAt: new Date(Date.now() + hoursAhead * HOUR).toISOString(),
      source: 'PHONE',
      ...extra,
    });

  it('without WhatsApp connected, a booking is still made and the message is logged as skipped', async () => {
    const r = await book(48);
    expect(r.status).toBe(201);
    expect(r.body.confirmation).toEqual({ status: 'SKIPPED', error: 'WhatsApp is not connected' });
  });

  it('connects a business number; the token is kept encrypted and never shown', async () => {
    const token = `EAAG${randomBytes(24).toString('hex')}`;
    expect((await call(cashier, 'put', '/marketing/whatsapp', {})).status).toBe(403);
    const r = await call(owner, 'put', '/marketing/whatsapp', {
      phoneNumberId: '1098765432',
      wabaId: '2233445566',
      accessToken: token,
      displayPhone: '+44 7700 900000',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      connected: true,
      phoneNumberId: '1098765432',
      check: { ok: true },
    });
    expect(r.body.webhookUrl).toContain(`/api/public/whatsapp/${slug}/webhook`);
    expect(JSON.stringify(r.body)).not.toContain(token);
    const saved = await prisma.whatsAppAccount.findUniqueOrThrow({ where: { restaurantId: rid } });
    expect(saved.accessTokenEnc).not.toContain(token);
    expect(graph.sent.at(-1)?.auth).toBe(`Bearer ${token}`);

    // Meta's one-time webhook check.
    const ok = await request(app).get(`/api/public/whatsapp/${slug}/webhook`).query({
      'hub.mode': 'subscribe',
      'hub.verify_token': r.body.verifyToken,
      'hub.challenge': '12345',
    });
    expect(ok.text).toBe('12345');
    const no = await request(app)
      .get(`/api/public/whatsapp/${slug}/webhook`)
      .query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '1' });
    expect(no.status).toBe(403);
  });

  it('templates go to Meta for approval; unapproved ones are not sent', async () => {
    const list = (await call(owner, 'get', '/marketing/templates')).body.templates as {
      id: string;
      name: string;
      status: string;
    }[];
    expect(list.map((t) => t.name)).toContain('booking_confirmation');
    const conf = list.find((t) => t.name === 'booking_confirmation')!;
    const sub = await call(owner, 'post', `/marketing/templates/${conf.id}/submit`);
    expect(sub.body.status).toBe('PENDING');
    const submitted = graph.sent.find(
      (s) => s.path.endsWith('/message_templates') && s.method === 'POST',
    )!;
    expect(submitted.path).toBe('/2233445566/message_templates');
    expect((submitted.body.components as { text: string }[])[0].text).toContain(
      'Hi {{1}}, your table for {{2}}',
    );

    expect((await book(30)).body.confirmation.error).toContain('not approved');
    for (const t of list.filter((t) => t.name !== 'booking_confirmation'))
      await call(owner, 'post', `/marketing/templates/${t.id}/submit`);
    expect((await call(owner, 'post', '/marketing/templates/sync')).status).toBe(200);
    const after = (await call(owner, 'get', '/marketing/templates')).body.templates as {
      status: string;
    }[];
    expect(after.every((t) => t.status === 'APPROVED')).toBe(true);
  });

  it('DONE WHEN (Day 33): a new booking sends a confirmation within 10 seconds', async () => {
    const started = Date.now();
    const r = await book(72, { confirmed: true });
    const ms = Date.now() - started;
    expect(r.status).toBe(201);
    expect(r.body.confirmation).toEqual({ status: 'SENT', error: null });
    expect(ms).toBeLessThan(10_000);

    const msg = messagesTo('booking_confirmation').at(-1)!;
    expect(msg.path).toBe('/1098765432/messages');
    expect(msg.at - started).toBeLessThan(10_000);
    expect(msg.body).toMatchObject({
      messaging_product: 'whatsapp',
      to: '447700900123',
      type: 'template',
    });
    const params = (
      msg.body.template as { components: { parameters: { text: string }[] }[] }
    ).components[0].parameters.map((p) => p.text);
    expect(params[0]).toBe('Ayesha');
    expect(params[1]).toBe('4');
    expect(params.at(-1)).toMatch(/^R-\d{4}$/);

    const log = await call(owner, 'get', '/marketing/messages?kind=BOOKING_CONFIRMATION');
    expect(log.body.messages[0]).toMatchObject({
      status: 'SENT',
      phone: '07700900123',
      guest: 'Ayesha Khan',
    });
    expect(log.body.messages[0].body).toContain('your table for 4 at Week Seven');
    // A walk-in is already here: no message.
    const walk = await book(0.5, { source: 'WALK_IN' });
    expect(walk.body.confirmation).toBeNull();
  });

  it('delivery receipts update the log, and STOP stops offers', async () => {
    const log = await prisma.messageLog.findFirstOrThrow({
      where: { restaurantId: rid, status: 'SENT' },
      orderBy: { createdAt: 'desc' },
    });
    const hook = (body: object) =>
      request(app).post(`/api/public/whatsapp/${slug}/webhook`).send(body);
    const status = (s: string) => ({
      entry: [{ changes: [{ value: { statuses: [{ id: log.providerId, status: s }] } }] }],
    });
    await hook(status('delivered'));
    await hook(status('read'));
    await hook(status('delivered')); // late receipts never move it back
    expect(await prisma.messageLog.findUniqueOrThrow({ where: { id: log.id } })).toMatchObject({
      status: 'READ',
    });

    await hook({
      entry: [
        {
          changes: [
            {
              value: { messages: [{ from: '447700900456', type: 'text', text: { body: 'STOP' } }] },
            },
          ],
        },
      ],
    });
    expect((await guestByPhone(PHONE.bilal)).marketingOptOut).toBe(true);

    // With an app secret saved, unsigned calls are refused.
    const resaved = await call(owner, 'put', '/marketing/whatsapp', {
      phoneNumberId: '1098765432',
      wabaId: '2233445566',
      appSecret: 'app-secret-123',
    });
    expect(resaved.body).toMatchObject({
      connected: true,
      hasAppSecret: true,
      check: { ok: true },
    });
    expect((await hook(status('read'))).status).toBe(401);
  });

  // ───────────────────────── Day 34 ─────────────────────────

  it('DONE WHEN (Day 34): a test booking 25 hours ahead gets both reminders on time', async () => {
    const t0 = Date.now();
    const r = await book(25, { guestName: 'Reminder Test', confirmed: true });
    const startsAt = new Date(r.body.startsAt).getTime();
    const jobs = await prisma.messageJob.findMany({
      where: { reservationId: r.body.id },
      orderBy: { runAt: 'asc' },
    });
    expect(jobs.map((j) => [j.kind, j.runAt.getTime()])).toEqual([
      ['REMINDER_24H', startsAt - 24 * HOUR],
      ['REMINDER_2H', startsAt - 2 * HOUR],
    ]);
    const reminders = () =>
      graph.sent.filter(
        (s) =>
          s.path.endsWith('/messages') &&
          ['booking_reminder_day', 'booking_reminder_soon'].includes(
            (s.body.template as { name: string }).name,
          ) &&
          (s.body.template as { components: { parameters: { text: string }[] }[] }).components[0]
            .parameters[0].text === 'Reminder',
      );
    const at = (ms: number) => new Date(t0 + ms);

    await runDueJobs({ now: at(59 * 60_000), restaurantId: rid });
    expect(reminders()).toHaveLength(0); // 1 minute early: nothing yet
    await runDueJobs({ now: at(HOUR + 5_000), restaurantId: rid });
    expect(reminders().map((s) => (s.body.template as { name: string }).name)).toEqual([
      'booking_reminder_day',
    ]);
    await runDueJobs({ now: at(23 * HOUR - 60_000), restaurantId: rid });
    expect(reminders()).toHaveLength(1);
    await runDueJobs({ now: at(23 * HOUR + 5_000), restaurantId: rid });
    expect(reminders().map((s) => (s.body.template as { name: string }).name)).toEqual([
      'booking_reminder_day',
      'booking_reminder_soon',
    ]);
    // Running again sends nothing twice.
    await runDueJobs({ now: at(24 * HOUR), restaurantId: rid });
    expect(reminders()).toHaveLength(2);
    const done = await prisma.messageJob.findMany({ where: { reservationId: r.body.id } });
    expect(done.every((j) => j.status === 'DONE')).toBe(true);
  });

  it('a cancelled or moved booking gets no stale reminder', async () => {
    const t0 = Date.now();
    const cancelled = (await book(30, { guestName: 'Cancel Test' })).body;
    await call(cashier, 'post', `/reservations/${cancelled.id}/status`, {
      status: 'CANCELLED',
      reason: 'Plans changed',
    });
    const moved = (await book(30, { guestName: 'Moved Test' })).body;
    await call(cashier, 'patch', `/reservations/${moved.id}`, {
      startsAt: new Date(t0 + 40 * HOUR).toISOString(),
    });

    await runDueJobs({ now: new Date(t0 + 6 * HOUR + 60_000), restaurantId: rid });
    const jobs = await prisma.messageJob.findMany({
      where: { reservationId: { in: [cancelled.id, moved.id] }, kind: 'REMINDER_24H' },
      orderBy: { runAt: 'asc' },
    });
    expect(jobs.map((j) => [j.status, j.lastError])).toEqual([
      ['SKIPPED', 'The booking is cancelled'],
      ['SKIPPED', 'The booking moved to another time'],
      ['PENDING', null], // the new 24-hour reminder, 16 hours from now
    ]);
  });

  it('asks for feedback after a paid meal and keeps the answer', async () => {
    const t0 = Date.now();
    const o = (await order(PHONE.ayesha, [{ dish: naan }])).body;
    await payInFull(await bill(o.id));
    const job = await prisma.messageJob.findFirstOrThrow({
      where: { orderId: o.id, kind: 'FEEDBACK' },
    });
    expect(job.runAt.getTime() - t0).toBeGreaterThanOrEqual(90 * 60_000 - 5_000);

    await runDueJobs({ now: new Date(t0 + 91 * 60_000), restaurantId: rid });
    const fb = await prisma.feedback.findUniqueOrThrow({ where: { orderId: o.id } });
    const sent = messagesTo('meal_feedback').at(-1)!;
    const params = (
      sent.body.template as { components: { parameters: { text: string }[] }[] }
    ).components[0].parameters.map((p) => p.text);
    expect(params.at(-1)).toMatch(new RegExp(`/f/${fb.token}$`));

    expect((await pub('get', `/feedback/${fb.token}`)).body).toMatchObject({ answered: false });
    expect(
      (await pub('post', `/feedback/${fb.token}`, { rating: 5, comment: 'Lovely naan' })).status,
    ).toBe(200);
    const list = await call(owner, 'get', '/marketing/feedback');
    expect(list.body).toMatchObject({ average: 5, count: 1 });
    expect(list.body.rows[0]).toMatchObject({
      rating: 5,
      comment: 'Lovely naan',
      guest: 'Ayesha Khan',
    });
  });

  it('birthday wishes go out once, on the day', async () => {
    const sana = await guestByPhone('07700 900222');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(
      new Date(),
    );
    await call(owner, 'patch', `/guests/${sana.id}`, { birthday: `1995-${today.slice(5)}` });
    await runMessages({ restaurantId: rid });
    expect(messagesTo('birthday_offer')).toHaveLength(1);
    // The sweep runs once a day; a second round the same day sends nothing new.
    expect(await dailySweep(rid)).toEqual({ birthdays: 0, winBack: 0 });
    await runMessages({ restaurantId: rid });
    expect(messagesTo('birthday_offer')).toHaveLength(1);
  });

  it('a campaign reaches its segment and never a guest who said stop', async () => {
    const tpl = await call(owner, 'post', '/marketing/templates', {
      name: 'weekend_offer',
      category: 'MARKETING',
      body: 'Hi {name}, this weekend at {restaurant}: 20% off for {tier} members!',
    });
    expect(tpl.status).toBe(201);
    const early = await call(owner, 'post', '/marketing/campaigns', {
      name: 'Weekend',
      segment: 'MEMBERS',
      templateId: tpl.body.id,
    });
    expect(early.body.error.code).toBe('TEMPLATE_NOT_APPROVED');
    await call(owner, 'post', `/marketing/templates/${tpl.body.id}/submit`);
    await call(owner, 'post', '/marketing/templates/sync');

    // Members: Ayesha, Bilal (said STOP) and Sana.
    expect((await call(owner, 'get', '/marketing/audience?segment=MEMBERS')).body.count).toBe(2);
    expect(
      (await call(owner, 'get', '/marketing/audience?segment=TIER&tier=SILVER')).body.count,
    ).toBe(1);
    const c = await call(owner, 'post', '/marketing/campaigns', {
      name: 'Weekend',
      segment: 'MEMBERS',
      templateId: tpl.body.id,
    });
    expect(c.status).toBe(201);
    await runMessages({ restaurantId: rid });
    const sent = messagesTo('weekend_offer').map((s) => s.body.to);
    expect(sent.sort()).toEqual(['447700900123', '447700900222']);
    const list = (await call(owner, 'get', '/marketing/campaigns')).body;
    expect(list[0]).toMatchObject({
      name: 'Weekend',
      status: 'SENT',
      audience: 2,
      sent: 2,
      failed: 0,
    });

    // The guest's own card turns offers back on.
    const bilal = await guestByPhone(PHONE.bilal);
    expect((await pub('patch', `/cards/${bilal.cardToken}`, { offers: true })).body).toEqual({
      offers: true,
    });
    expect((await call(owner, 'get', '/marketing/audience?segment=MEMBERS')).body.count).toBe(3);
  });

  // ───────────────────────── Day 35 ─────────────────────────

  it('DONE WHEN (Day 35): marking a dish sold out removes it from the QR menu within seconds', async () => {
    const names = (body: { categories: { items: { name: string }[] }[] }) =>
      body.categories.flatMap((c) => c.items.map((i) => i.name));
    const first = await pub('get', `/r/${slug}/menu`);
    expect(first.status).toBe(200);
    expect(names(first.body)).toEqual(['Family Platter', 'Naan']);
    // An unchanged menu costs the phone nothing.
    const same = await request(app)
      .get(`/api/public/r/${slug}/menu`)
      .set('If-None-Match', first.headers.etag);
    expect(same.status).toBe(304);

    const started = Date.now();
    await call(cashier, 'patch', `/menu/items/${naan}/availability`, { isAvailable: false });
    const after = await request(app)
      .get(`/api/public/r/${slug}/menu`)
      .set('If-None-Match', first.headers.etag);
    expect(after.status).toBe(200);
    expect(names(after.body)).toEqual(['Family Platter']);
    expect(Date.now() - started).toBeLessThan(5_000); // the page polls every 5 s

    // A price change shows the same way.
    await call(owner, 'patch', `/menu/items/${platter}`, { pricePaisa: 260000 });
    expect((await pub('get', `/r/${slug}/menu`)).body.categories[0].items[0].pricePaisa).toBe(
      260000,
    );
    await call(owner, 'patch', `/menu/items/${platter}`, { pricePaisa: 250000 });
    await call(cashier, 'patch', `/menu/items/${naan}/availability`, { isAvailable: true });
  });

  it('a table QR order waits for staff, then goes to the kitchen', async () => {
    const qr = (await call(owner, 'get', '/qr')).body;
    const q1 = qr.tables.find((t: { label: string }) => t.label === 'Q1');
    const tableToken = new URL(q1.url).searchParams.get('table')!;
    expect(qr.menuUrl).toMatch(new RegExp(`/m/${slug}$`));

    const menu = await pub('get', `/r/${slug}/menu?table=${tableToken}`);
    expect(menu.body).toMatchObject({ table: { label: 'Q1' }, ordering: false });
    const send = (items: object[]) =>
      pub('post', `/r/${slug}/qr-orders`, { tableToken, items, name: 'Hamza' });
    expect((await send([{ kind: 'ITEM', menuItemId: naan, quantity: 2 }])).body.error.code).toBe(
      'QR_ORDERING_OFF',
    );

    await call(owner, 'patch', '/qr/settings', { qrOrderingEnabled: true });
    expect((await pub('get', `/r/${slug}/menu?table=${tableToken}`)).body.ordering).toBe(true);
    expect(
      (
        await pub('post', `/r/${slug}/qr-orders`, {
          tableToken: 'x'.repeat(20),
          items: [{ kind: 'ITEM', menuItemId: naan, quantity: 1 }],
        })
      ).status,
    ).toBe(404);

    const sent = await send([
      { kind: 'ITEM', menuItemId: naan, quantity: 2, note: 'Extra butter' },
    ]);
    expect(sent.status).toBe(201);
    expect(
      await prisma.kot.count({ where: { restaurantId: rid, order: { tableId: table } } }),
    ).toBe(0); // not yet

    const inbox = (await call(cashier, 'get', '/qr/orders')).body;
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      table: { label: 'Q1' },
      name: 'Hamza',
      totalPaisa: 20000,
      status: 'PENDING',
    });
    expect(inbox[0].lines[0]).toMatchObject({ name: 'Naan', quantity: 2, note: 'Extra butter' });

    const accepted = await call(cashier, 'post', `/qr/orders/${inbox[0].id}/accept`);
    expect(accepted.status).toBe(200);
    expect(accepted.body.kotId).toBeTruthy();
    expect(accepted.body.order).toMatchObject({
      type: 'DINE_IN',
      table: { label: 'Q1' },
      status: 'OPEN',
    });
    expect(accepted.body.order.items[0]).toMatchObject({
      name: 'Naan',
      quantity: 2,
      status: 'NEW',
    });
    expect((await call(cashier, 'post', `/qr/orders/${inbox[0].id}/accept`)).body.error.code).toBe(
      'QR_DECIDED',
    );
    expect((await pub('get', `/qr-orders/${sent.body.token}`)).body).toMatchObject({
      status: 'ACCEPTED',
      table: 'Q1',
    });

    // A second round from the same table joins the same order; one can be turned down.
    const more = await send([{ kind: 'ITEM', menuItemId: platter, quantity: 1 }]);
    const id2 = (await call(cashier, 'get', '/qr/orders')).body[0].id;
    expect(
      (await call(cashier, 'post', `/qr/orders/${id2}/reject`, { reason: 'Kitchen closing' }))
        .status,
    ).toBe(200);
    expect((await pub('get', `/qr-orders/${more.body.token}`)).body).toMatchObject({
      status: 'REJECTED',
      rejectReason: 'Kitchen closing',
    });
    const third = await send([{ kind: 'ITEM', menuItemId: platter, quantity: 1 }]);
    expect(third.status).toBe(201);
    const id3 = (await call(cashier, 'get', '/qr/orders')).body[0].id;
    const joined = await call(cashier, 'post', `/qr/orders/${id3}/accept`);
    expect(joined.body.order.id).toBe(accepted.body.order.id);
    expect(joined.body.order.items).toHaveLength(2);

    // Sold out while the guest was choosing: refused with the dish's name.
    await call(cashier, 'patch', `/menu/items/${naan}/availability`, { isAvailable: false });
    const late = await send([{ kind: 'ITEM', menuItemId: naan, quantity: 1 }]);
    expect(late.body.error).toMatchObject({ code: 'SOLD_OUT', message: 'Naan is sold out' });
  });
});

import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();
const uid = () => randomBytes(4).toString('hex');
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

type Bill = {
  id: string;
  number: string;
  invoiceNo: number;
  status: string;
  orderId: string;
  total: number;
  subtotal: number;
  discount: number;
  discountLabel: string | null;
  serviceCharge: number;
  tax: number;
  paid: number;
  refunded: number;
  balance: number;
  printCount: number;
  shareToken: string;
  splits: { id: string; amount: number; balance: number; label: string }[];
  payments: { kind: string; method: string; amount: number; tendered: number | null }[];
  change?: number;
};

describe('billing, payments, splits, receipts and the cash drawer (Days 11–15)', () => {
  let owner = '';
  let slug = '';
  let rid = '';
  const t = { cashier: '', waiter: '' };
  let naan = '';
  let platter = ''; // Rs 3,000 with tax inside: the bill total is exactly Rs 3,000
  let odd = ''; // a price that does not split evenly
  const tables: string[] = [];
  // Cash that went through the drawer, to check the closing against.
  const cash = { sales: 0, refunds: 0, payIns: 0, payOuts: 0 };

  const post = (token: string, path: string, body: object = {}) =>
    request(app).post(path).set(as(token)).send(body);
  const get = (token: string, path: string) => request(app).get(path).set(as(token));

  /** A takeaway order already sent to the kitchen, ready to bill. */
  async function sentOrder(token: string, items: object[], extra: object = {}) {
    const res = await post(token, '/api/orders', {
      type: 'TAKEAWAY',
      items,
      action: 'kot',
      ...extra,
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }
  const line = (menuItemId: string, quantity = 1) => ({ kind: 'ITEM', menuItemId, quantity });
  const bill = async (token: string, orderId: string) => {
    const res = await post(token, `/api/orders/${orderId}/bill`);
    expect([200, 201]).toContain(res.status);
    return res.body as Bill;
  };

  beforeAll(async () => {
    const signup = await request(app)
      .post('/api/auth/signup')
      .send({
        restaurantName: `Test Kitchen ${uid()}`,
        ownerName: 'Billing Owner',
        email: `billing-${uid()}@test.dinecentral.pk`,
        password: 'secret123',
      });
    expect(signup.status).toBe(201);
    owner = signup.body.accessToken;
    slug = signup.body.restaurant.slug;
    rid = signup.body.restaurant.id;
    await openTrial(rid);

    // The owner's approval PIN (asks for the password again).
    const pin = await request(app)
      .put('/api/staff/me/pin')
      .set(as(owner))
      .send({ pin: '9090', password: 'secret123' });
    expect(pin.status).toBe(200);

    for (const [name, role, p] of [
      ['cashier', 'CASHIER', '4141'],
      ['waiter', 'WAITER', '4242'],
    ] as const) {
      await post(owner, '/api/staff', { name: `Test ${name}`, role, pin: p });
      const login = await request(app)
        .post('/api/auth/pin-login')
        .send({ restaurantSlug: slug, pin: p });
      t[name] = login.body.accessToken;
    }

    await request(app).patch('/api/settings').set(as(owner)).send({
      taxRateBp: 1600,
      serviceChargeBp: 500,
      pricesIncludeTax: false,
      invoicePrefix: 'DC-',
    });
    const cat = (await post(owner, '/api/menu/categories', { name: 'Mains' })).body.id;
    const dish = async (name: string, pricePaisa: number, taxInclusive: boolean | null = null) =>
      (await post(owner, '/api/menu/items', { categoryId: cat, name, pricePaisa, taxInclusive }))
        .body.id as string;
    naan = await dish('Garlic Naan', 12000);
    platter = await dish('Family Platter', 300000, true);
    odd = await dish('Seekh Kebab', 33333);

    const area = await prisma.floorArea.create({ data: { restaurantId: rid, name: 'Hall' } });
    for (const label of ['B1', 'B2']) {
      const tb = await prisma.diningTable.create({
        data: { restaurantId: rid, areaId: area.id, label },
      });
      tables.push(tb.id);
    }
  });

  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { id: rid } });
    await prisma.$disconnect();
  });

  // ───────────────────────── Day 11 ─────────────────────────

  it('DONE WHEN (Day 11): invoice numbers never repeat or skip, even with 2 tills', async () => {
    const orders: string[] = [];
    for (let i = 0; i < 10; i++) orders.push(await sentOrder(t.cashier, [line(naan, i + 1)]));
    // One order still has an unsent line: billing it fails and must not use up a number.
    const unsent = (
      await post(t.cashier, '/api/orders', {
        type: 'TAKEAWAY',
        items: [line(naan)],
        action: 'save',
      })
    ).body.id;

    // Two tills bill everything at once; the first order is pressed on both tills.
    const results = await Promise.all([
      ...orders.map((id, i) => post(i % 2 ? t.cashier : t.waiter, `/api/orders/${id}/bill`)),
      post(t.waiter, `/api/orders/${orders[0]}/bill`),
      post(t.cashier, `/api/orders/${unsent}/bill`),
    ]);
    const failed = results.at(-1)!;
    expect(failed.status).toBe(409);
    expect(failed.body.error.code).toBe('UNSENT_ITEMS');

    const bills = results.slice(0, -1).map((r) => r.body as Bill);
    const numbers = [...new Set(bills.map((b) => b.invoiceNo))].sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]); // no repeats, no gaps
    // Pressing Bill twice gives the same bill, not a second number.
    expect(bills[0].id).toBe(bills.at(-1)!.id);
    expect(bills[0].number).toMatch(/^DC-0000\d\d$/);

    // The next bill carries straight on.
    await post(t.cashier, `/api/orders/${unsent}/kot`);
    expect((await bill(t.cashier, unsent)).invoiceNo).toBe(11);
  });

  it('breaks the bill down into service charge and GST, and a discount needs a manager PIN', async () => {
    const o = await post(t.waiter, '/api/orders', {
      type: 'DINE_IN',
      tableId: tables[0],
      guests: 2,
      items: [line(naan, 10)], // Rs 1,200
      action: 'kot',
    });
    const id = o.body.id as string;
    const discount = { kind: 'percent', bp: 1000 }; // 10%

    const none = await request(app).patch(`/api/orders/${id}`).set(as(t.waiter)).send({ discount });
    expect(none.status).toBe(403);
    expect(none.body.error.code).toBe('APPROVAL_NEEDED');
    // A cashier's PIN cannot approve a discount, only a manager's or the owner's.
    const cashierPin = await request(app)
      .patch(`/api/orders/${id}`)
      .set(as(t.waiter))
      .send({ discount, approvalPin: '4141' });
    expect(cashierPin.body.error.code).toBe('APPROVAL_PIN_WRONG');
    const ok = await request(app)
      .patch(`/api/orders/${id}`)
      .set(as(t.waiter))
      .send({ discount, approvalPin: '9090' });
    expect(ok.status).toBe(200);
    const saved = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(saved.discountApprovedById).not.toBeNull();

    const b = await bill(t.waiter, id);
    // 1,200 − 10% = 1,080; service 5% = 54; GST 16% of 1,080 = 172.80; total 1,306.80
    expect(b).toMatchObject({
      subtotal: 120000,
      discount: 12000,
      discountLabel: 'Discount (10%)',
      serviceCharge: 5400,
      tax: 17280,
      total: 130680,
      status: 'ISSUED',
    });
    const table = await prisma.diningTable.findUniqueOrThrow({ where: { id: tables[0] } });
    expect(table.status).toBe('BILL_PRINTED');
  });

  it('locks a billed order; reopening needs a manager and keeps the number in the series', async () => {
    const o = await post(t.waiter, '/api/orders', {
      type: 'DINE_IN',
      tableId: tables[1],
      items: [line(naan)],
      action: 'kot',
    });
    const id = o.body.id as string;
    const first = await bill(t.waiter, id);

    const add = await post(t.waiter, `/api/orders/${id}/items`, { items: [line(naan)] });
    expect(add.body.error.code).toBe('BILL_PRINTED');
    const second = await post(t.waiter, '/api/orders', {
      type: 'DINE_IN',
      tableId: tables[1],
      items: [line(naan)],
    });
    expect(second.body.error.code).toBe('TABLE_BILLED');

    const noPin = await post(t.waiter, `/api/orders/${id}/reopen`, { reason: 'Dessert added' });
    expect(noPin.body.error.code).toBe('APPROVAL_NEEDED');
    const reopened = await post(t.waiter, `/api/orders/${id}/reopen`, {
      reason: 'Dessert added',
      approvalPin: '9090',
    });
    expect(reopened.status).toBe(200);
    expect(reopened.body.status).toBe('OPEN');
    expect(reopened.body.bill).toBeNull();

    await post(t.waiter, `/api/orders/${id}/items`, { items: [line(naan)], action: 'kot' });
    const again = await bill(t.waiter, id);
    expect(again.invoiceNo).toBe(first.invoiceNo + 1);
    const cancelled = await prisma.invoice.findUniqueOrThrow({ where: { id: first.id } });
    expect(cancelled.status).toBe('CANCELLED'); // still there: the series has no hole
    expect(cancelled.cancelReason).toBe('Dessert added');
  });

  it("an owner's PIN approves actions but never signs in on a till", async () => {
    const res = await request(app)
      .post('/api/auth/pin-login')
      .send({ restaurantSlug: slug, pin: '9090' });
    expect(res.status).toBe(401);
  });

  // ───────────────────────── Day 12 ─────────────────────────

  it('DONE WHEN (Day 12): a Rs 3,000 bill paid Rs 2,000 cash + Rs 1,000 JazzCash closes correctly', async () => {
    const id = await sentOrder(t.cashier, [line(platter)]);
    const b = await bill(t.cashier, id);
    expect(b.total).toBe(300000);

    const early = await post(t.cashier, `/api/invoices/${b.id}/payments`, {
      method: 'CASH',
      amount: 200000,
    });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('NO_SHIFT');

    const shift = await post(t.cashier, '/api/shifts', { openingFloat: 500000 });
    expect(shift.status).toBe(201);
    // Only one drawer at a time.
    expect((await post(owner, '/api/shifts', { openingFloat: 0 })).body.error.code).toBe(
      'SHIFT_OPEN',
    );
    // Waiters print bills but do not take money.
    expect(
      (await post(t.waiter, `/api/invoices/${b.id}/payments`, { method: 'CASH', amount: 1000 }))
        .status,
    ).toBe(403);

    const cashPay = await post(t.cashier, `/api/invoices/${b.id}/payments`, {
      method: 'CASH',
      amount: 200000,
      tendered: 250000, // a Rs 5,000 note... well, 2,500 handed over
    });
    expect(cashPay.status).toBe(201);
    expect(cashPay.body.change).toBe(50000);
    expect(cashPay.body.balance).toBe(100000);
    cash.sales += 200000;

    const tooMuch = await post(t.cashier, `/api/invoices/${b.id}/payments`, {
      method: 'APPLE_PAY',
      amount: 150000,
    });
    expect(tooMuch.body.error.code).toBe('OVERPAY');

    const jazz = await post(t.cashier, `/api/invoices/${b.id}/payments`, {
      method: 'APPLE_PAY',
      amount: 100000,
      reference: 'JC-778812',
    });
    expect(jazz.status).toBe(201);
    const paid = jazz.body as Bill;
    expect(paid.status).toBe('PAID');
    expect(paid.paid).toBe(300000);
    expect(paid.balance).toBe(0);
    expect(paid.payments.map((p) => [p.method, p.amount])).toEqual([
      ['CASH', 200000],
      ['APPLE_PAY', 100000],
    ]);
    const order = await get(t.cashier, `/api/orders/${id}`);
    expect(order.body.status).toBe('PAID');

    const after = await post(t.cashier, `/api/invoices/${b.id}/payments`, {
      method: 'CARD',
      amount: 1,
    });
    expect(after.body.error.code).toBe('ALREADY_PAID');
  });

  it('frees the table once the bill is paid', async () => {
    const inv = await prisma.invoice.findFirstOrThrow({
      where: { restaurantId: rid, tableLabel: 'B1', status: 'ISSUED' },
    });
    const res = await post(t.cashier, `/api/invoices/${inv.id}/payments`, {
      method: 'CARD',
      amount: inv.total,
    });
    expect(res.body.status).toBe('PAID');
    const table = await prisma.diningTable.findUniqueOrThrow({ where: { id: tables[0] } });
    expect(table.status).toBe('FREE');
  });

  // ───────────────────────── Day 13 ─────────────────────────

  it('DONE WHEN (Day 13): a 4-way split adds back to the exact bill total, paisa included', async () => {
    const id = await sentOrder(t.cashier, [line(odd), line(naan)]);
    const b = await bill(t.cashier, id);
    expect(b.total % 4).not.toBe(0); // make the split work for it

    const split = await post(t.waiter, `/api/invoices/${b.id}/split`, { mode: 'EQUAL', parts: 4 });
    expect(split.status).toBe(200);
    const shares = (split.body as Bill).splits;
    expect(shares).toHaveLength(4);
    expect(shares.reduce((a, s) => a + s.amount, 0)).toBe(b.total);
    expect(
      Math.max(...shares.map((s) => s.amount)) - Math.min(...shares.map((s) => s.amount)),
    ).toBeLessThanOrEqual(1);

    // A split bill is paid share by share.
    const unpicked = await post(t.cashier, `/api/invoices/${b.id}/payments`, {
      method: 'CARD',
      amount: 100,
    });
    expect(unpicked.body.error.code).toBe('PICK_SHARE');
    const methods = ['CARD', 'APPLE_PAY', 'GOOGLE_PAY', 'CASH'] as const;
    let last: Bill = b;
    for (const [i, s] of shares.entries()) {
      const res = await post(t.cashier, `/api/invoices/${b.id}/payments`, {
        method: methods[i],
        amount: s.amount,
        splitId: s.id,
      });
      expect(res.status).toBe(201);
      last = res.body;
    }
    cash.sales += shares[3].amount;
    expect(last.status).toBe('PAID');
    expect(last.balance).toBe(0);
  });

  it('splits by item: every item goes to a share and the shares still add up', async () => {
    const id = await sentOrder(t.cashier, [line(odd, 2), line(naan, 3)]);
    const b = await bill(t.cashier, id);
    const inv = await get(t.cashier, `/api/invoices/${b.id}`);
    const [kebab, bread] = inv.body.lines as { id: string }[];

    const missing = await post(t.cashier, `/api/invoices/${b.id}/split`, {
      mode: 'ITEMS',
      groups: [
        { label: 'Guest 1', lines: [{ lineId: kebab.id, quantity: 1 }] },
        { label: 'Guest 2', lines: [{ lineId: bread.id, quantity: 3 }] },
      ],
    });
    expect(missing.body.error.code).toBe('BAD_SPLIT');

    const res = await post(t.cashier, `/api/invoices/${b.id}/split`, {
      mode: 'ITEMS',
      groups: [
        {
          label: 'Guest 1',
          lines: [
            { lineId: kebab.id, quantity: 1 },
            { lineId: bread.id, quantity: 1 },
          ],
        },
        {
          label: 'Guest 2',
          lines: [
            { lineId: kebab.id, quantity: 1 },
            { lineId: bread.id, quantity: 2 },
          ],
        },
      ],
    });
    expect(res.status).toBe(200);
    const shares = (res.body as Bill).splits;
    expect(shares.reduce((a, s) => a + s.amount, 0)).toBe(b.total);
    expect(shares[1].amount).toBeGreaterThan(shares[0].amount);
    // Back to one bill while nobody has paid.
    const undo = await request(app).delete(`/api/invoices/${b.id}/split`).set(as(t.cashier));
    expect(undo.body.splits).toEqual([]);
  });

  it('refunds need a manager and cannot exceed what was paid; reprints count as duplicates', async () => {
    const id = await sentOrder(t.cashier, [line(naan, 5)]);
    const b = await bill(t.cashier, id);
    // A bill printed before payment is not counted as a receipt.
    expect((await post(t.cashier, `/api/invoices/${b.id}/print`)).body.printCount).toBe(0);
    await post(t.cashier, `/api/invoices/${b.id}/payments`, { method: 'CASH', amount: b.total });
    cash.sales += b.total;

    expect((await post(t.cashier, `/api/invoices/${b.id}/print`)).body.printCount).toBe(1);
    expect((await post(t.cashier, `/api/invoices/${b.id}/print`)).body.printCount).toBe(2); // duplicate

    const refund = { amount: 12000, method: 'CASH', reason: 'Naan was burnt' };
    const noPin = await post(t.cashier, `/api/invoices/${b.id}/refunds`, refund);
    expect(noPin.body.error.code).toBe('APPROVAL_NEEDED');
    const ok = await post(t.cashier, `/api/invoices/${b.id}/refunds`, {
      ...refund,
      approvalPin: '9090',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.refunded).toBe(12000);
    cash.refunds += 12000;
    const tooMuch = await post(t.cashier, `/api/invoices/${b.id}/refunds`, {
      ...refund,
      amount: b.total,
      approvalPin: '9090',
    });
    expect(tooMuch.body.error.code).toBe('OVER_REFUND');
  });

  // ───────────────────────── Day 14 ─────────────────────────

  it('DONE WHEN (Day 14): the shared link opens the receipt as an 80 mm PDF, no sign-in', async () => {
    const inv = await prisma.invoice.findFirstOrThrow({
      where: { restaurantId: rid, status: 'PAID', total: 300000 },
    });
    const res = await request(app)
      .get(`/api/public/receipts/${inv.shareToken}`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    const body = res.body as Buffer;
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    const pdf = await PDFDocument.load(body);
    const { width } = pdf.getPage(0).getSize();
    expect(Math.round((width * 25.4) / 72)).toBe(80); // 80 mm wide

    expect((await request(app).get('/api/public/receipts/not-a-real-token-123456')).status).toBe(
      404,
    );
  });

  // ───────────────────────── Day 15 ─────────────────────────

  it('DONE WHEN (Day 15): day closing shows the variance when counted cash is Rs 500 short', async () => {
    const current = (await get(t.cashier, '/api/shifts/current')).body;
    expect(current.status).toBe('OPEN');

    await post(t.cashier, `/api/shifts/${current.id}/movements`, {
      kind: 'PAY_IN',
      amount: 100000,
      reason: 'Change from the bank',
    });
    await post(t.cashier, `/api/shifts/${current.id}/movements`, {
      kind: 'PAY_OUT',
      amount: 30000,
      reason: 'Milk delivery',
    });
    cash.payIns += 100000;
    cash.payOuts += 30000;

    const live = (await get(t.cashier, '/api/shifts/current')).body;
    const expected = 500000 + cash.sales - cash.refunds + cash.payIns - cash.payOuts;
    expect(live.cash).toMatchObject({
      float: 500000,
      sales: cash.sales,
      refunds: cash.refunds,
      payIns: cash.payIns,
      payOuts: cash.payOuts,
      expected,
    });
    const jazz = live.modes.find((m: { method: string }) => m.method === 'APPLE_PAY');
    expect(jazz.received).toBeGreaterThanOrEqual(100000);

    // The cashier counts Rs 500 less than there should be.
    const closed = await post(t.cashier, `/api/shifts/${current.id}/close`, {
      countedCash: expected - 50000,
      note: 'Counted twice',
    });
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe('CLOSED');
    expect(closed.body.cash.counted).toBe(expected - 50000);
    expect(closed.body.cash.variance).toBe(-50000);

    // No money without an open drawer.
    const id = await sentOrder(t.cashier, [line(naan)]);
    const b = await bill(t.cashier, id);
    const late = await post(t.cashier, `/api/invoices/${b.id}/payments`, {
      method: 'CASH',
      amount: b.total,
    });
    expect(late.body.error.code).toBe('NO_SHIFT');

    // The back office's day closing report has the shift and its variance.
    const day = (await get(owner, '/api/shifts')).body;
    expect(day.shifts).toHaveLength(1);
    expect(day.variance).toBe(-50000);
    expect(day.bills.bills).toBe(4); // platter, table B1, the 4-way split, the refunded naan
    expect(day.modes.find((m: { method: string }) => m.method === 'CASH').net).toBe(
      cash.sales - cash.refunds,
    );
    expect((await get(t.cashier, '/api/shifts')).status).toBe(403); // owners and managers only
  });
});

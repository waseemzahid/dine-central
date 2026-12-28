import { openTrial } from '../test/trial.js';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();

interface StockItem {
  id: string;
  name: string;
  unit: string;
  stock: number;
  costPaisa: number;
  valuePaisa: number;
  state: string;
}

describe('stock, suppliers and purchasing (Days 24-25)', () => {
  let owner = '';
  let cashier = '';
  let rid = '';
  let burger = '';
  let pizza = '';
  let large = '';
  let deal = '';
  let supplier = '';
  const ing: Record<string, string> = {};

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
  const signup = async () => {
    const uid = randomBytes(4).toString('hex');
    const body = (
      await request(app)
        .post('/api/auth/signup')
        .send({
          restaurantName: `Test Kitchen ${uid}`,
          ownerName: 'Stock Keeper',
          email: `stock-${uid}@test.dinecentral.pk`,
          password: 'secret123',
        })
    ).body;
    await openTrial(body.restaurant.id);
    return body;
  };
  const item = async (name: string): Promise<StockItem> =>
    (await call(owner, 'get', '/stock')).body.items.find((i: StockItem) => i.name === name);
  const stock = async (name: string) => (await item(name)).stock;
  const count = (lines: Record<string, number>, unit = 'PCS') =>
    call(owner, 'post', '/stock/counts', {
      lines: Object.entries(lines).map(([name, quantity]) => ({
        ingredientId: ing[name],
        quantity,
        unit,
      })),
    });
  const line = (quantity: number) => ({ kind: 'ITEM', menuItemId: burger, quantity });
  const sell = (items: object[], action = 'kot') =>
    call(cashier, 'post', '/orders', { type: 'TAKEAWAY', items, action });
  const code = async (r: PromiseLike<{ body: { error?: { code: string } } }>) =>
    (await r).body.error?.code;
  const inDays = (n: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(
      new Date(Date.now() + n * 86_400_000),
    );

  beforeAll(async () => {
    const me = await signup();
    owner = me.accessToken;
    rid = me.restaurant.id;
    await call(owner, 'post', '/staff', { name: 'Test Cashier', role: 'CASHIER', pin: '7171' });
    cashier = (
      await request(app)
        .post('/api/auth/pin-login')
        .send({ restaurantSlug: me.restaurant.slug, pin: '7171' })
    ).body.accessToken;

    for (const [name, unit, rupees, lowStock] of [
      ['Bun', 'PCS', 35, 20],
      ['Fillet', 'PCS', 170, null],
      ['Mayo', 'KG', 800, 1],
      ['Cheese', 'KG', 1500, null],
      ['Milk', 'L', 220, null],
    ] as const)
      ing[name] = (
        await call(owner, 'post', '/inventory/ingredients', {
          name,
          unit,
          costPaisa: rupees * 100,
          lowStock,
        })
      ).body.id;

    const cat = (await call(owner, 'post', '/menu/categories', { name: 'Burgers' })).body.id;
    burger = (
      await call(owner, 'post', '/menu/items', {
        categoryId: cat,
        name: 'Zinger Burger',
        pricePaisa: 65000,
      })
    ).body.id;
    const p = (
      await call(owner, 'post', '/menu/items', {
        categoryId: cat,
        name: 'Pizza',
        pricePaisa: 0,
        variants: [
          { name: 'Small', pricePaisa: 60000, isDefault: true },
          { name: 'Large', pricePaisa: 120000 },
        ],
      })
    ).body;
    pizza = p.id;
    large = p.variants.find((v: { name: string }) => v.name === 'Large').id;
    await call(owner, 'put', `/inventory/recipes/${burger}`, {
      lines: [
        { ingredientId: ing.Bun, quantity: 1, unit: 'PCS' },
        { ingredientId: ing.Fillet, quantity: 1, unit: 'PCS' },
        { ingredientId: ing.Mayo, quantity: 30, unit: 'G' },
      ],
    });
    await call(owner, 'put', `/inventory/recipes/${pizza}`, {
      variantId: large,
      lines: [{ ingredientId: ing.Cheese, quantity: 250, unit: 'G' }],
    });
    deal = (
      await call(owner, 'post', '/menu/combos', {
        name: 'Two burgers and a pizza',
        pricePaisa: 200000,
        items: [
          { menuItemId: burger, quantity: 2 },
          { menuItemId: pizza, variantId: large, quantity: 1 },
        ],
      })
    ).body.id;
    supplier = (
      await call(owner, 'post', '/purchasing/suppliers', { name: 'Metro', phone: '0300 1112223' })
    ).body.id;
  });
  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { id: rid } });
    await prisma.$disconnect();
  });

  it('DONE WHEN (Day 24): selling 10 burgers reduces buns by exactly 10', async () => {
    expect((await count({ Bun: 100, Fillet: 60 })).status).toBe(201);
    await count({ Mayo: 5, Cheese: 4 }, 'KG');

    // Not sold yet: the order is only held.
    const held = await sell([line(10)], 'hold');
    expect(await stock('Bun')).toBe(100);

    await call(cashier, 'post', `/orders/${held.body.id}/kot`);
    expect(await stock('Bun')).toBe(90);
    expect(await stock('Fillet')).toBe(50);
    expect(await stock('Mayo')).toBe(4700); // 5 kg less 10 × 30 g

    // Sending again, or printing the bill, takes nothing more.
    await call(cashier, 'post', `/orders/${held.body.id}/kot`);
    expect((await call(cashier, 'post', `/orders/${held.body.id}/bill`)).status).toBe(201);
    expect(await stock('Bun')).toBe(90);

    const [row] = (await call(owner, 'get', `/stock/movements?ingredientId=${ing.Bun}`)).body;
    expect(row).toMatchObject({
      kind: 'SALE',
      quantity: -10,
      balance: 90,
      valuePaisa: -35000,
      orderNo: held.body.orderNo,
      dish: 'Zinger Burger',
      by: 'Test Cashier',
    });
  });

  it('a size uses its own recipe, and a deal uses every dish in it', async () => {
    const before = { bun: await stock('Bun'), cheese: await stock('Cheese') };
    await sell([
      { kind: 'ITEM', menuItemId: pizza, variantId: large, quantity: 1 },
      { kind: 'COMBO', comboId: deal, quantity: 3 },
    ]);
    expect(await stock('Cheese')).toBe(before.cheese - 4 * 250);
    expect(await stock('Bun')).toBe(before.bun - 6);
  });

  it('a void puts back what was taken, even when the recipe has changed since', async () => {
    const start = { bun: await stock('Bun'), mayo: await stock('Mayo') };
    const order = (await sell([line(4)])).body;
    const recipe = (mayo: number) =>
      call(owner, 'put', `/inventory/recipes/${burger}`, {
        lines: [
          { ingredientId: ing.Bun, quantity: 1, unit: 'PCS' },
          { ingredientId: ing.Fillet, quantity: 1, unit: 'PCS' },
          { ingredientId: ing.Mayo, quantity: mayo, unit: 'G' },
        ],
      });
    await recipe(60);

    // Three of the four, then the last one together with the order.
    await call(cashier, 'post', `/orders/${order.id}/items/${order.items[0].id}/void`, {
      quantity: 3,
      reason: 'Guest changed their mind',
    });
    expect(await stock('Bun')).toBe(start.bun - 1);
    expect(await stock('Mayo')).toBe(start.mayo - 30);
    const voided = await call(cashier, 'post', `/orders/${order.id}/void`, {
      reason: 'Guests left',
    });
    expect(voided.status).toBe(200);
    expect(await stock('Bun')).toBe(start.bun);
    expect(await stock('Mayo')).toBe(start.mayo);
    await recipe(30);

    // A line the kitchen never saw took nothing, so it gives nothing back.
    const held = (await sell([line(2)], 'hold')).body;
    await call(cashier, 'post', `/orders/${held.id}/void`, { reason: 'Wrong order' });
    expect(await stock('Bun')).toBe(start.bun);
  });

  it('food already cooked and then voided is written to wastage, not put back', async () => {
    const before = await stock('Bun');
    const order = (await sell([line(2)])).body;
    await call(owner, 'patch', `/kots/${order.kotId}`, { status: 'PREPARING' });
    await call(cashier, 'post', `/orders/${order.id}/void`, { reason: 'Guests left' });
    expect(await stock('Bun')).toBe(before - 2);
    const rows = (await call(owner, 'get', `/stock/movements?ingredientId=${ing.Bun}`)).body;
    expect(rows.slice(0, 3).map((r: { kind: string }) => r.kind)).toEqual([
      'WASTE',
      'VOID',
      'SALE',
    ]);
    expect(rows[0]).toMatchObject({ reason: 'VOIDED', note: 'Guests left', valuePaisa: -7000 });
  });

  it('many tills selling at once still add up', async () => {
    const before = await stock('Bun');
    const sales = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        sell(i % 2 ? [line(1)] : [{ kind: 'COMBO', comboId: deal, quantity: 1 }]),
      ),
    );
    expect(sales.every((s) => s.status === 201)).toBe(true);
    expect(await stock('Bun')).toBe(before - 4 - 8);
  });

  it('warns about low stock, and selling never stops at zero', async () => {
    const alerts = async () => (await call(owner, 'get', '/stock/alerts')).body;
    const low = async (name: string) =>
      (await alerts()).low.find((i: StockItem) => i.name === name)?.state;
    await count({ Bun: 21 });
    expect(await low('Bun')).toBeUndefined();
    await sell([line(1)]);
    expect(await low('Bun')).toBe('LOW'); // 20 left, warning at 20
    await sell([line(20)]);
    expect(await low('Bun')).toBe('OUT');
    expect((await sell([line(1)])).status).toBe(201);
    expect(await low('Bun')).toBe('BELOW_ZERO');
    expect((await item('Bun')).valuePaisa).toBe(0);
    await count({ Bun: 100 });
    expect(await low('Bun')).toBeUndefined();
  });

  it('a purchase order is received in parts, and the price follows the average', async () => {
    await count({ Mayo: 4 }, 'KG');
    const before = await stock('Bun');
    const po = await call(owner, 'post', '/purchasing/orders', {
      supplierId: supplier,
      expectedOn: inDays(1),
      lines: [
        { ingredientId: ing.Mayo, quantity: 6, costPaisa: 90000 },
        { ingredientId: ing.Bun, quantity: 50, costPaisa: 3500 },
      ],
    });
    expect(po.body).toMatchObject({ poNo: 1, status: 'ORDERED', totalPaisa: 715000 });
    expect(await stock('Bun')).toBe(before); // ordering is not having

    const receive = (lines: object[]) =>
      call(owner, 'post', '/purchasing/receipts', { orderId: po.body.id, billNo: 'M-77', lines });
    const first = await receive([{ ingredientId: ing.Mayo, quantity: 6, costPaisa: 90000 }]);
    expect(first.body).toMatchObject({ grnNo: 1, poNo: 1, supplier: 'Metro', totalPaisa: 540000 });
    expect(await item('Mayo')).toMatchObject({
      stock: 10000,
      costPaisa: 86000,
      valuePaisa: 860000,
    });

    const orders = async () => (await call(owner, 'get', '/purchasing/orders')).body[0];
    expect(await orders()).toMatchObject({ status: 'PARTIAL' });
    expect((await orders()).lines[0]).toMatchObject({ quantity: 6, received: 6 });
    expect(await code(call(owner, 'post', `/purchasing/orders/${po.body.id}/cancel`))).toBe(
      'STARTED',
    );
    expect(await code(call(owner, 'delete', `/purchasing/suppliers/${supplier}`))).toBe('IN_USE');
    expect(await code(call(owner, 'delete', `/inventory/ingredients/${ing.Mayo}`))).toBe('IN_USE');

    await receive([{ ingredientId: ing.Bun, quantity: 50, costPaisa: 3500 }]);
    expect(await orders()).toMatchObject({ status: 'RECEIVED', receivedPaisa: 715000 });
    expect(await stock('Bun')).toBe(before + 50);
    expect(await code(receive([{ ingredientId: ing.Bun, quantity: 50, costPaisa: 3500 }]))).toBe(
      'ORDER_CLOSED',
    );
    expect(await stock('Bun')).toBe(before + 50);
  });

  it('reminds about expiry until the delivery is used or thrown away', async () => {
    await call(owner, 'post', '/purchasing/receipts', {
      lines: [
        { ingredientId: ing.Milk, quantity: 5, costPaisa: 22000, expiresOn: inDays(-1) },
        { ingredientId: ing.Milk, quantity: 5, costPaisa: 22000, expiresOn: inDays(2) },
        { ingredientId: ing.Milk, quantity: 5, costPaisa: 22000, expiresOn: inDays(20) },
      ],
    });
    const lots = async () => (await call(owner, 'get', '/stock/alerts')).body.expiring;
    expect((await lots()).map((l: { days: number; left: number }) => [l.days, l.left])).toEqual([
      [-1, 5000],
      [2, 5000],
    ]);
    const [old, soon] = await lots();
    const bin = {
      ingredientId: ing.Milk,
      quantity: 5,
      unit: 'L',
      reason: 'EXPIRED',
      lotId: old.id,
    };
    expect((await call(owner, 'post', '/stock/waste', bin)).status).toBe(201);
    expect(await code(call(owner, 'post', '/stock/waste', bin))).toBe('CLEARED');
    expect(await stock('Milk')).toBe(10000);
    expect((await lots()).map((l: { id: string }) => l.id)).toEqual([soon.id]);

    // 7 L left: 3 L of the sooner date were used without anyone saying so.
    await count({ Milk: 7 }, 'L');
    expect((await lots())[0]).toMatchObject({ id: soon.id, left: 2000 });
    await call(owner, 'post', `/stock/lots/${soon.id}/clear`);
    expect(await lots()).toEqual([]);
  });

  it('DONE WHEN (Day 25): the stock value report matches quantity × cost for 5 items', async () => {
    await call(owner, 'post', '/stock/waste', {
      ingredientId: ing.Cheese,
      quantity: 125,
      unit: 'G',
      reason: 'SPOILED',
    });
    await count({ Bun: 83, Fillet: 41 });
    await count({ Mayo: 3.275, Cheese: 1.6 }, 'KG');
    const report = (await call(owner, 'get', '/stock/report')).body;
    const expected = {
      Bun: 83 * 3500,
      Fillet: 41 * 17000,
      Mayo: Math.round(3.275 * 86000),
      Cheese: 1.6 * 150000,
      Milk: 7 * 22000,
    };
    const by = Object.fromEntries(report.items.map((i: StockItem) => [i.name, i.valuePaisa]));
    expect(by).toEqual(expected);
    expect(report.valuePaisa).toBe(Object.values(expected).reduce((a, b) => a + b, 0));

    // The period: 5 L of old milk, cheese, and two cooked burgers went to waste.
    const burgers = 2 * (3500 + 17000 + 2400);
    expect(report.wasted).toBe(110000 + 18750 + burgers);
    expect(report.reasons).toEqual([
      { reason: 'EXPIRED', valuePaisa: 110000 },
      { reason: 'VOIDED', valuePaisa: burgers },
      { reason: 'SPOILED', valuePaisa: 18750 },
    ]);
    expect(report.bought).toBe(715000 + 330000);
    // First counts are the opening stock; only later ones are differences.
    expect(report.opening).toBe(100 * 3500 + 60 * 17000 + 5 * 80000 + 4 * 150000);
  });

  it('the stock of every ingredient is the sum of its movements', async () => {
    const rows = await prisma.$queryRaw<{ name: string; off: string }[]>`
      SELECT i.name, (i.stock - COALESCE(SUM(m.quantity), 0))::text AS off
      FROM ingredients i LEFT JOIN stock_movements m ON m.ingredient_id = i.id
      WHERE i.restaurant_id = ${rid} GROUP BY i.id`;
    expect(rows.length).toBe(5);
    expect(rows.filter((r) => Number(r.off) !== 0)).toEqual([]);
  });

  it('explains mistakes and keeps others out', async () => {
    const waste = (extra: object) =>
      call(owner, 'post', '/stock/waste', {
        ingredientId: ing.Bun,
        quantity: 1,
        unit: 'PCS',
        reason: 'DROPPED',
        ...extra,
      });
    expect(await code(waste({ unit: 'G' }))).toBe('BAD_UNIT');
    expect((await waste({ quantity: -5 })).status).toBe(400);
    expect((await waste({ reason: 'OTHER' })).status).toBe(400);
    expect((await call(cashier, 'get', '/stock')).status).toBe(403);
    expect((await call(cashier, 'get', '/purchasing/orders')).status).toBe(403);
    expect(
      await code(call(owner, 'patch', `/inventory/ingredients/${ing.Milk}`, { unit: 'PCS' })),
    ).toBe('UNIT_IN_USE');

    // Stock has a past, so the ingredient is hidden and its rows stay.
    expect((await call(owner, 'delete', `/inventory/ingredients/${ing.Milk}`)).status).toBe(204);
    expect(await item('Milk')).toBeUndefined();
    expect(await prisma.stockMovement.count({ where: { ingredientId: ing.Milk } })).toBe(5);

    const other = await signup();
    const x = other.accessToken;
    expect((await call(x, 'get', '/stock')).body).toEqual({ items: [], valuePaisa: 0 });
    expect((await call(x, 'get', `/stock/movements?ingredientId=${ing.Bun}`)).body).toEqual([]);
    expect(
      (
        await call(x, 'post', '/stock/counts', {
          lines: [{ ingredientId: ing.Bun, quantity: 1, unit: 'PCS' }],
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(x, 'post', '/purchasing/orders', {
          supplierId: supplier,
          lines: [{ ingredientId: ing.Bun, quantity: 1, costPaisa: 1 }],
        })
      ).status,
    ).toBe(404);
    await prisma.restaurant.delete({ where: { id: other.restaurant.id } });
  });
});

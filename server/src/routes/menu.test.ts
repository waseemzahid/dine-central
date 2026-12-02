import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { prisma } from '../lib/prisma.js';

const app = createApp();
const uid = () => randomBytes(4).toString('hex');

async function signup() {
  const res = await request(app)
    .post('/api/auth/signup')
    .send({
      restaurantName: `Test Kitchen ${uid()}`,
      ownerName: 'Menu Owner',
      email: `menu-${uid()}@test.dinecentral.pk`,
      password: 'secret123',
    });
  expect(res.status).toBe(201);
  return res.body as { accessToken: string; restaurant: { id: string; slug: string } };
}

// The smallest valid PNG header plus padding: enough for the server's byte sniffing.
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32),
]);

describe('menu (Day 4)', () => {
  let owner: Awaited<ReturnType<typeof signup>>;
  let cashierToken: string;
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    owner = await signup();
    await request(app)
      .post('/api/staff')
      .set(as(owner.accessToken))
      .send({ name: 'Menu Cashier', role: 'CASHIER', pin: '5678' });
    const pin = await request(app)
      .post('/api/auth/pin-login')
      .send({ restaurantSlug: owner.restaurant.slug, pin: '5678' });
    cashierToken = pin.body.accessToken;
  });

  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { name: { startsWith: 'Test Kitchen' } } });
    await prisma.$disconnect();
  });

  it('DONE WHEN: owner adds a category and 5 dishes, and they show on the menu', async () => {
    const cat = await request(app)
      .post('/api/menu/categories')
      .set(as(owner.accessToken))
      .send({ name: 'Karahi' });
    expect(cat.status).toBe(201);

    const dishes = [
      { name: 'Chicken Karahi', pricePaisa: 150000 },
      { name: 'Mutton Karahi', pricePaisa: 220000 },
      { name: 'Daal Makhni', pricePaisa: 69000, taxInclusive: true },
      { name: 'Namkeen Karahi', pricePaisa: 240000, description: 'Peshawari style' },
      { name: 'White Karahi', pricePaisa: 180000 },
    ];
    for (const d of dishes) {
      const res = await request(app)
        .post('/api/menu/items')
        .set(as(owner.accessToken))
        .send({ ...d, categoryId: cat.body.id });
      expect(res.status).toBe(201);
    }

    const menu = await request(app).get('/api/menu').set(as(cashierToken));
    expect(menu.status).toBe(200);
    const karahi = menu.body.categories.find((c: { id: string }) => c.id === cat.body.id);
    expect(karahi.items.map((i: { name: string }) => i.name)).toEqual(dishes.map((d) => d.name));
    expect(karahi.items[2].taxInclusive).toBe(true);
    expect(karahi.items[0].taxInclusive).toBeNull(); // follows the restaurant setting
  });

  it('stores sizes, keeps one default, and sets the base price to the cheapest size', async () => {
    const cat = await request(app)
      .post('/api/menu/categories')
      .set(as(owner.accessToken))
      .send({ name: 'Rice' });
    const created = await request(app)
      .post('/api/menu/items')
      .set(as(owner.accessToken))
      .send({
        categoryId: cat.body.id,
        name: 'Biryani',
        pricePaisa: 1,
        variants: [
          { name: 'Full', pricePaisa: 160000 },
          { name: 'Half', pricePaisa: 85000 },
        ],
      });
    expect(created.status).toBe(201);
    expect(created.body.pricePaisa).toBe(85000);
    expect(created.body.variants.map((v: { isDefault: boolean }) => v.isDefault)).toEqual([
      true,
      false,
    ]);

    // Edit: keep "Full" (by id) with a new price and default, drop "Half", add "Family".
    const full = created.body.variants[0];
    const edited = await request(app)
      .patch(`/api/menu/items/${created.body.id}`)
      .set(as(owner.accessToken))
      .send({
        variants: [
          { id: full.id, name: 'Full', pricePaisa: 170000 },
          { name: 'Family', pricePaisa: 320000, isDefault: true },
        ],
      });
    expect(edited.status).toBe(200);
    expect(edited.body.variants).toHaveLength(2);
    expect(edited.body.variants[0].id).toBe(full.id);
    expect(edited.body.variants[1].isDefault).toBe(true);
    expect(edited.body.pricePaisa).toBe(170000);

    const dup = await request(app)
      .patch(`/api/menu/items/${created.body.id}`)
      .set(as(owner.accessToken))
      .send({
        variants: [
          { name: 'Half', pricePaisa: 1 },
          { name: 'half', pricePaisa: 2 },
        ],
      });
    expect(dup.status).toBe(400);
  });

  it('rejects money that is not whole paisa', async () => {
    const cat = await request(app)
      .post('/api/menu/categories')
      .set(as(owner.accessToken))
      .send({ name: 'Drinks' });
    const res = await request(app)
      .post('/api/menu/items')
      .set(as(owner.accessToken))
      .send({ categoryId: cat.body.id, name: 'Lassi', pricePaisa: 280.5 });
    expect(res.status).toBe(400);
  });

  it('refuses duplicate category names and removing a category that still has dishes', async () => {
    const dup = await request(app)
      .post('/api/menu/categories')
      .set(as(owner.accessToken))
      .send({ name: 'karahi' });
    expect(dup.status).toBe(409);

    const cats = await request(app).get('/api/menu/categories').set(as(owner.accessToken));
    const karahi = cats.body.find((c: { name: string }) => c.name === 'Karahi');
    expect(karahi.itemCount).toBe(5);
    const del = await request(app)
      .delete(`/api/menu/categories/${karahi.id}`)
      .set(as(owner.accessToken));
    expect(del.status).toBe(409);
    expect(del.body.error.code).toBe('CATEGORY_NOT_EMPTY');
  });

  it('removing a dish hides it from the menu', async () => {
    const items = await request(app).get('/api/menu/items').set(as(owner.accessToken));
    const white = items.body.find((i: { name: string }) => i.name === 'White Karahi');
    const del = await request(app).delete(`/api/menu/items/${white.id}`).set(as(owner.accessToken));
    expect(del.status).toBe(204);

    const menu = await request(app).get('/api/menu').set(as(owner.accessToken));
    const names = menu.body.categories.flatMap((c: { items: { name: string }[] }) =>
      c.items.map((i) => i.name),
    );
    expect(names).not.toContain('White Karahi');
  });

  it('lets a cashier read the menu but not change it', async () => {
    expect((await request(app).get('/api/menu/categories').set(as(cashierToken))).status).toBe(200);
    const res = await request(app)
      .post('/api/menu/categories')
      .set(as(cashierToken))
      .send({ name: 'Sneaky' });
    expect(res.status).toBe(403);
  });

  it('keeps tenants apart: another owner cannot see or edit this menu', async () => {
    const other = await signup();
    const mine = await request(app).get('/api/menu/items').set(as(owner.accessToken));
    const dish = mine.body[0];

    const list = await request(app).get('/api/menu/items').set(as(other.accessToken));
    expect(list.body).toEqual([]);
    const read = await request(app).get(`/api/menu/items/${dish.id}`).set(as(other.accessToken));
    expect(read.status).toBe(404);
    const edit = await request(app)
      .patch(`/api/menu/items/${dish.id}`)
      .set(as(other.accessToken))
      .send({ pricePaisa: 1 });
    expect(edit.status).toBe(404);

    // Nor can they put a dish into this restaurant's category.
    const steal = await request(app)
      .post('/api/menu/items')
      .set(as(other.accessToken))
      .send({ categoryId: dish.categoryId, name: 'Intruder', pricePaisa: 100 });
    expect(steal.status).toBe(404);
  });

  it('uploads a dish photo and serves it back', async () => {
    const up = await request(app)
      .post('/api/menu/images')
      .set(as(owner.accessToken))
      .set('Content-Type', 'image/png')
      .send(PNG);
    expect(up.status).toBe(201);
    expect(up.body.url).toMatch(new RegExp(`^/api/uploads/${owner.restaurant.id}/[\\w-]+\\.png$`));

    const get = await request(app).get(up.body.url);
    expect(get.status).toBe(200);
    expect(Buffer.compare(get.body as Buffer, PNG)).toBe(0);
  });

  it('refuses a file that is not really an image, and one that is too big', async () => {
    const fake = await request(app)
      .post('/api/menu/images')
      .set(as(owner.accessToken))
      .set('Content-Type', 'image/png')
      .send(Buffer.from('<script>alert(1)</script> pretending to be a png'));
    expect(fake.status).toBe(400);

    const big = await request(app)
      .post('/api/menu/images')
      .set(as(owner.accessToken))
      .set('Content-Type', 'image/jpeg')
      .send(Buffer.alloc(3 * 1024 * 1024, 0xff));
    expect(big.status).toBe(413);
  });
});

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
      ownerName: 'Extras Owner',
      email: `extras-${uid()}@test.dinecentral.pk`,
      password: 'secret123',
    });
  expect(res.status).toBe(201);
  return res.body as { accessToken: string; restaurant: { id: string; slug: string } };
}

type MenuBody = {
  categories: { id: string; items: { id: string; name: string; tags: string[] }[] }[];
  combos: { id: string; name: string }[];
  modifierGroups: { id: string; modifiers: { name: string }[] }[];
};
const dishNames = (body: MenuBody) => body.categories.flatMap((c) => c.items.map((i) => i.name));

describe('menu extras (Day 5)', () => {
  let owner: Awaited<ReturnType<typeof signup>>;
  let chefToken: string;
  let waiterToken: string;
  let burgers: string;
  let drinks: string;
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const ownerPost = (path: string, body: object) =>
    request(app).post(path).set(as(owner.accessToken)).send(body);

  beforeAll(async () => {
    owner = await signup();
    for (const [name, role, pin] of [
      ['Chef', 'CHEF', '7001'],
      ['Waiter', 'WAITER', '7002'],
    ]) {
      await ownerPost('/api/staff', { name, role, pin });
    }
    const pin = (p: string) =>
      request(app)
        .post('/api/auth/pin-login')
        .send({ restaurantSlug: owner.restaurant.slug, pin: p });
    chefToken = (await pin('7001')).body.accessToken;
    waiterToken = (await pin('7002')).body.accessToken;
    burgers = (await ownerPost('/api/menu/categories', { name: 'Burgers' })).body.id;
    drinks = (await ownerPost('/api/menu/categories', { name: 'Drinks' })).body.id;
  });

  afterAll(async () => {
    await prisma.restaurant.deleteMany({ where: { name: { startsWith: 'Test Kitchen' } } });
    await prisma.$disconnect();
  });

  it('DONE WHEN: marking a dish sold out hides it from the menu API instantly', async () => {
    const dish = await ownerPost('/api/menu/items', {
      categoryId: burgers,
      name: 'Zinger Burger',
      pricePaisa: 65000,
    });
    const before = await request(app).get('/api/menu').set(as(waiterToken));
    expect(dishNames(before.body)).toContain('Zinger Burger');

    // The chef flips it from the kitchen, no manager needed.
    const off = await request(app)
      .patch(`/api/menu/items/${dish.body.id}/availability`)
      .set(as(chefToken))
      .send({ isAvailable: false });
    expect(off.status).toBe(200);

    const after = await request(app).get('/api/menu').set(as(waiterToken));
    expect(dishNames(after.body)).not.toContain('Zinger Burger');

    // Still in the admin list, marked sold out, so it can be switched back on.
    const admin = await request(app).get('/api/menu/items').set(as(owner.accessToken));
    expect(admin.body.find((i: { id: string }) => i.id === dish.body.id).isAvailable).toBe(false);

    await request(app)
      .patch(`/api/menu/items/${dish.body.id}/availability`)
      .set(as(chefToken))
      .send({ isAvailable: true });
    const back = await request(app).get('/api/menu').set(as(waiterToken));
    expect(dishNames(back.body)).toContain('Zinger Burger');
  });

  it('a waiter cannot mark dishes sold out', async () => {
    const items = await request(app).get('/api/menu/items').set(as(owner.accessToken));
    const res = await request(app)
      .patch(`/api/menu/items/${items.body[0].id}/availability`)
      .set(as(waiterToken))
      .send({ isAvailable: false });
    expect(res.status).toBe(403);
  });

  it('stores tags and add-on groups on a dish', async () => {
    const group = await ownerPost('/api/menu/modifier-groups', {
      name: 'Burger extras',
      minSelect: 0,
      maxSelect: 3,
      modifiers: [
        { name: 'Extra cheese', pricePaisa: 10000 },
        { name: 'Fries', pricePaisa: 20000 },
      ],
    });
    expect(group.status).toBe(201);
    expect(group.body.modifiers).toHaveLength(2);

    const dish = await ownerPost('/api/menu/items', {
      categoryId: burgers,
      name: 'Beef Burger',
      pricePaisa: 75000,
      tags: ['NEW', 'BESTSELLER'],
      modifierGroupIds: [group.body.id],
    });
    expect(dish.status).toBe(201);
    expect(dish.body.tags).toEqual(['BESTSELLER', 'NEW']); // always in TAGS order
    expect(dish.body.modifierGroupIds).toEqual([group.body.id]);

    // Edit the group: rename a choice (by id), drop one, add one.
    const cheese = group.body.modifiers[0];
    const edited = await request(app)
      .patch(`/api/menu/modifier-groups/${group.body.id}`)
      .set(as(owner.accessToken))
      .send({
        modifiers: [
          { id: cheese.id, name: 'Double cheese', pricePaisa: 15000 },
          { name: 'Jalapeños', pricePaisa: 6000 },
        ],
      });
    expect(edited.status).toBe(200);
    expect(edited.body.modifiers.map((m: { name: string }) => m.name)).toEqual([
      'Double cheese',
      'Jalapeños',
    ]);
    expect(edited.body.modifiers[0].id).toBe(cheese.id);
    expect(edited.body.dishCount).toBe(1);

    const bad = await ownerPost('/api/menu/modifier-groups', {
      name: 'Impossible',
      minSelect: 3,
      maxSelect: 1,
      modifiers: [{ name: 'One', pricePaisa: 0 }],
    });
    expect(bad.status).toBe(400);
  });

  it('builds a combo, and hides it while one of its dishes is sold out', async () => {
    const lassi = await ownerPost('/api/menu/items', {
      categoryId: drinks,
      name: 'Lassi',
      pricePaisa: 28000,
      variants: [
        { name: 'Sweet', pricePaisa: 28000 },
        { name: 'Salted', pricePaisa: 28000 },
      ],
    });
    const items = await request(app).get('/api/menu/items').set(as(owner.accessToken));
    const zinger = items.body.find((i: { name: string }) => i.name === 'Zinger Burger');

    // A dish with sizes needs one picked.
    const noSize = await ownerPost('/api/menu/combos', {
      name: 'Zinger Meal',
      pricePaisa: 90000,
      items: [
        { menuItemId: zinger.id, quantity: 1 },
        { menuItemId: lassi.body.id, quantity: 1 },
      ],
    });
    expect(noSize.status).toBe(400);

    const combo = await ownerPost('/api/menu/combos', {
      name: 'Zinger Meal',
      pricePaisa: 90000,
      items: [
        { menuItemId: zinger.id, quantity: 1 },
        { menuItemId: lassi.body.id, variantId: lassi.body.variants[0].id, quantity: 1 },
      ],
    });
    expect(combo.status).toBe(201);
    expect(combo.body.items.map((i: { name: string }) => i.name)).toEqual(
      expect.arrayContaining(['Zinger Burger', 'Lassi']),
    );

    const names = async () =>
      (await request(app).get('/api/menu').set(as(waiterToken))).body.combos.map(
        (c: { name: string }) => c.name,
      );
    expect(await names()).toContain('Zinger Meal');

    await request(app)
      .patch(`/api/menu/items/${zinger.id}/availability`)
      .set(as(chefToken))
      .send({ isAvailable: false });
    expect(await names()).not.toContain('Zinger Meal');
    await request(app)
      .patch(`/api/menu/items/${zinger.id}/availability`)
      .set(as(chefToken))
      .send({ isAvailable: true });

    // A dish (or size) inside a live combo cannot be removed out from under it.
    const del = await request(app)
      .delete(`/api/menu/items/${zinger.id}`)
      .set(as(owner.accessToken));
    expect(del.status).toBe(409);
    const dropSize = await request(app)
      .patch(`/api/menu/items/${lassi.body.id}`)
      .set(as(owner.accessToken))
      .send({ variants: [{ id: lassi.body.variants[1].id, name: 'Salted', pricePaisa: 28000 }] });
    expect(dropSize.status).toBe(409);
  });

  it('reorders categories by drag', async () => {
    const res = await request(app)
      .put('/api/menu/categories/order')
      .set(as(owner.accessToken))
      .send({ ids: [drinks, burgers] });
    expect(res.status).toBe(204);
    const cats = await request(app).get('/api/menu/categories').set(as(owner.accessToken));
    expect(cats.body.map((c: { id: string }) => c.id)).toEqual([drinks, burgers]);

    const partial = await request(app)
      .put('/api/menu/categories/order')
      .set(as(owner.accessToken))
      .send({ ids: [drinks] });
    expect(partial.status).toBe(400);
  });

  it('keeps add-on groups and combos apart between restaurants', async () => {
    const other = await signup();
    const groups = await request(app).get('/api/menu/modifier-groups').set(as(owner.accessToken));
    const mineGroup = groups.body[0].id;

    expect(
      (await request(app).get('/api/menu/modifier-groups').set(as(other.accessToken))).body,
    ).toEqual([]);
    const steal = await request(app)
      .patch(`/api/menu/modifier-groups/${mineGroup}`)
      .set(as(other.accessToken))
      .send({ name: 'Mine now' });
    expect(steal.status).toBe(404);

    // Nor attach my group to their dish.
    const cat = await request(app)
      .post('/api/menu/categories')
      .set(as(other.accessToken))
      .send({ name: 'Mains' });
    const attach = await request(app)
      .post('/api/menu/items')
      .set(as(other.accessToken))
      .send({ categoryId: cat.body.id, name: 'X', pricePaisa: 100, modifierGroupIds: [mineGroup] });
    expect(attach.status).toBe(404);
  });

  it('serves the floor plan for the table picker', async () => {
    const res = await request(app).get('/api/floor').set(as(waiterToken));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});

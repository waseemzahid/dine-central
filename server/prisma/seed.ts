/**
 * Demo data: 1 restaurant, 7 users, 20 dishes with recipes, 2 floor areas with 12 tables,
 * a few guests and bookings, opening stock, two suppliers, a purchase order, and 60 days of
 * past sales with a roster and clocked hours (demo-history.ts).
 * Safe to run again: it deletes and recreates the demo restaurant.
 *
 *   Owner login : owner@demo.dinecentral.pk / demo1234
 *   Manager     : manager@demo.dinecentral.pk / demo1234
 *   Staff PINs  : cashier 1111, waiters 2222 and 5555, chef 3333, rider 4444   (slug: demo)
 *   Approval    : owner 9999, manager 8888
 */
import bcrypt from 'bcryptjs';
import { UNIT_INFO, suggestDishPhoto, toBase, type Unit } from '@dine/shared';
import { ensurePlans } from '../src/lib/plans.js';
import { prisma, type Tag } from '../src/lib/prisma.js';
import { moveStock } from '../src/lib/stock.js';
import { hashPin } from '../src/lib/tokens.js';
import { addHistory } from './demo-history.js';

const rs = (pounds: number) => Math.round(pounds * 100); // seed prices are in pounds, kept as pence

type Dish = {
  name: string;
  price: number;
  tags?: Tag[];
  variants?: { name: string; price: number; isDefault?: boolean }[];
  modifierGroups?: string[];
};

const MENU: Record<string, Dish[]> = {
  BBQ: [
    { name: 'Seekh Kebab (4)', price: 7.5, tags: ['SPICY'] },
    { name: 'Chicken Tikka', price: 8.95 },
    { name: 'BBQ Platter', price: 24.95, tags: ['BESTSELLER'] },
  ],
  Karahi: [
    {
      name: 'Chicken Karahi',
      price: 12.95,
      tags: ['BESTSELLER', 'SPICY'],
      variants: [
        { name: 'Half', price: 12.95 },
        { name: 'Full', price: 22.95, isDefault: true },
      ],
      modifierGroups: ['Spice level'],
    },
    {
      name: 'Mutton Karahi',
      price: 16.95,
      variants: [
        { name: 'Half', price: 16.95 },
        { name: 'Full', price: 29.95, isDefault: true },
      ],
      modifierGroups: ['Spice level'],
    },
    { name: 'Daal Makhni', price: 7.95, tags: ['VEGETARIAN'] },
  ],
  Rice: [
    { name: 'Mutton Biryani', price: 13.95, modifierGroups: ['Sides'] },
    { name: 'Chicken Biryani', price: 10.95, modifierGroups: ['Sides'] },
    { name: 'Chicken Pulao', price: 9.5 },
  ],
  Breads: [
    { name: 'Garlic Naan', price: 3.5 },
    { name: 'Plain Naan', price: 2.5 },
    { name: 'Roghni Naan', price: 3 },
  ],
  Burgers: [
    { name: 'Zinger Burger', price: 7.95, tags: ['NEW'], modifierGroups: ['Burger extras'] },
    { name: 'Beef Burger', price: 8.95, modifierGroups: ['Burger extras'] },
  ],
  Drinks: [
    { name: 'Mint Margarita', price: 4.25 },
    {
      name: 'Lassi',
      price: 3.95,
      variants: [
        { name: 'Sweet', price: 3.95, isDefault: true },
        { name: 'Salted', price: 3.95 },
      ],
    },
    { name: 'Soft Drink 1.5 L', price: 3.5 },
  ],
  Desserts: [
    { name: 'Gulab Jamun (2)', price: 4.5 },
    { name: 'Kheer', price: 4.95, tags: ['VEGETARIAN'] },
    { name: 'Kulfi', price: 3.95 },
  ],
};

/** Made-up but believable UK wholesale prices: [unit it is bought in, pounds for one]. */
const INGREDIENTS: Record<string, [Unit, number]> = {
  Chicken: ['KG', 4.5],
  Mutton: ['KG', 11],
  'Beef mince': ['KG', 6.5],
  'Chicken fillet': ['PCS', 1.1],
  'Burger bun': ['PCS', 0.25],
  'Cheese slice': ['PCS', 0.12],
  Mayo: ['KG', 3.2],
  Rice: ['KG', 2.1],
  Flour: ['KG', 0.9],
  Daal: ['KG', 2.4],
  Tomato: ['KG', 1.8],
  Onion: ['KG', 0.9],
  Yogurt: ['KG', 2.2],
  Milk: ['L', 1.05],
  'Cooking oil': ['L', 2.1],
  Butter: ['KG', 7.5],
  Garlic: ['KG', 4],
  Spices: ['KG', 12],
  Sugar: ['KG', 0.95],
  Lemon: ['PCS', 0.25],
  Mint: ['G', 0.01],
  'Soft drink 1.5 L': ['PCS', 1.6],
};
/** Opening stock and the warning level, in the unit it is bought in. */
const STOCK: Record<string, [stock: number, low: number]> = {
  Chicken: [24, 8],
  'Chicken fillet': [60, 20],
  Mutton: [9, 5],
  'Beef mince': [11, 4],
  'Burger bun': [72, 24],
  'Cheese slice': [18, 20],
  Mayo: [4.5, 1.5],
  Rice: [40, 10],
  Flour: [35, 10],
  Daal: [8, 2],
  Tomato: [14, 5],
  Onion: [18, 5],
  Yogurt: [3, 4],
  Milk: [6, 5],
  'Cooking oil': [22, 8],
  Butter: [2.4, 1],
  Garlic: [2, 0.5],
  Spices: [5, 1],
  Sugar: [9, 3],
  Lemon: [40, 15],
  Mint: [600, 200],
  'Soft drink 1.5 L': [30, 12],
};
type Recipe = [ingredient: string, quantity: number, unit: Unit][];
const bread = (flour: number, ...extra: Recipe): Recipe => [['Flour', flour, 'G'], ...extra];
const karahi = (meat: string, kg: number): Recipe => [
  [meat, kg, 'KG'],
  ['Tomato', kg * 600, 'G'],
  ['Cooking oil', kg * 180, 'ML'],
  ['Garlic', kg * 30, 'G'],
  ['Spices', kg * 30, 'G'],
];
const rice = (meat: string, grams: number): Recipe => [
  ['Rice', 220, 'G'],
  [meat, grams, 'G'],
  ['Onion', 80, 'G'],
  ['Yogurt', 60, 'G'],
  ['Cooking oil', 45, 'ML'],
  ['Spices', 12, 'G'],
];
const burger = (patty: Recipe): Recipe => [
  ...patty,
  ['Burger bun', 1, 'PCS'],
  ['Mayo', 30, 'G'],
  ['Cooking oil', 40, 'ML'],
];
const sweet = (milk: number, sugar: number): Recipe => [
  ['Milk', milk, 'ML'],
  ['Sugar', sugar, 'G'],
];
/** One portion of each dish; "Dish|Size" for dishes with sizes. */
const RECIPES: Record<string, Recipe> = {
  'Seekh Kebab (4)': [
    ['Beef mince', 220, 'G'],
    ['Onion', 50, 'G'],
    ['Spices', 10, 'G'],
  ],
  'Chicken Tikka': [
    ['Chicken', 350, 'G'],
    ['Yogurt', 60, 'G'],
    ['Spices', 12, 'G'],
  ],
  'BBQ Platter': [
    ['Chicken', 700, 'G'],
    ['Beef mince', 440, 'G'],
    ['Yogurt', 120, 'G'],
    ['Spices', 35, 'G'],
  ],
  'Chicken Karahi|Half': karahi('Chicken', 0.5),
  'Chicken Karahi|Full': karahi('Chicken', 1),
  'Mutton Karahi|Half': karahi('Mutton', 0.4),
  'Mutton Karahi|Full': karahi('Mutton', 0.8),
  'Daal Makhni': [
    ['Daal', 180, 'G'],
    ['Butter', 30, 'G'],
    ['Milk', 50, 'ML'],
    ['Spices', 8, 'G'],
  ],
  'Mutton Biryani': rice('Mutton', 200),
  'Chicken Biryani': rice('Chicken', 250),
  'Chicken Pulao': rice('Chicken', 220),
  'Garlic Naan': bread(150, ['Garlic', 8, 'G'], ['Butter', 8, 'G']),
  'Plain Naan': bread(150),
  'Roghni Naan': bread(150, ['Milk', 40, 'ML'], ['Butter', 6, 'G']),
  'Zinger Burger': burger([['Chicken fillet', 1, 'PCS']]),
  'Beef Burger': burger([
    ['Beef mince', 150, 'G'],
    ['Cheese slice', 1, 'PCS'],
  ]),
  'Mint Margarita': [
    ['Mint', 20, 'G'],
    ['Lemon', 2, 'PCS'],
    ['Sugar', 40, 'G'],
  ],
  'Lassi|Sweet': [
    ['Yogurt', 220, 'G'],
    ['Sugar', 35, 'G'],
  ],
  'Lassi|Salted': [['Yogurt', 220, 'G']],
  'Soft Drink 1.5 L': [['Soft drink 1.5 L', 1, 'PCS']],
  'Gulab Jamun (2)': [...sweet(180, 60), ['Flour', 30, 'G'], ['Cooking oil', 30, 'ML']],
  Kheer: [...sweet(300, 45), ['Rice', 30, 'G']],
  Kulfi: sweet(250, 40),
};

const MODIFIER_GROUPS = [
  {
    name: 'Spice level',
    minSelect: 1,
    maxSelect: 1,
    modifiers: [
      { name: 'Mild', price: 0 },
      { name: 'Medium', price: 0 },
      { name: 'Hot', price: 0 },
    ],
  },
  {
    name: 'Sides',
    minSelect: 0,
    maxSelect: 2,
    modifiers: [
      { name: 'Raita', price: 1.5 },
      { name: 'Salad', price: 2 },
    ],
  },
  {
    name: 'Burger extras',
    minSelect: 0,
    maxSelect: 3,
    modifiers: [
      { name: 'Extra cheese', price: 1 },
      { name: 'Jalapeños', price: 0.75 },
      { name: 'Fries', price: 2.5 },
    ],
  },
];

async function main() {
  await ensurePlans();
  const pro = await prisma.plan.findUniqueOrThrow({ where: { code: 'PRO' } });

  await prisma.restaurant.deleteMany({ where: { slug: 'demo' } });
  await prisma.user.deleteMany({
    where: { email: { in: ['owner@demo.dinecentral.pk', 'manager@demo.dinecentral.pk'] } },
  });

  const restaurant = await prisma.restaurant.create({
    data: {
      name: 'Demo Kitchen',
      slug: 'demo',
      phone: '020 7946 0000',
      address: '12 The Broadway, Southall',
      city: 'London',
      onboardedAt: new Date(),
      settings: {
        // Pounds, 20% VAT inside the menu prices, London time: the defaults.
        create: {
          taxNumber: 'GB 123 4567 89',
          receiptFooter: 'Thank you for dining with us!',
          deliveryChargePaisa: rs(2.99),
        },
      },
      subscriptions: {
        create: {
          // The demo never runs out (Day 36). Sign up at /signup to see a trial.
          planId: pro.id,
          status: 'ACTIVE',
        },
      },
    },
  });
  const restaurantId = restaurant.id;

  // ── Users ──
  await prisma.user.createMany({
    data: [
      {
        restaurantId,
        name: 'Demo Owner',
        role: 'OWNER',
        email: 'owner@demo.dinecentral.pk',
        passwordHash: await bcrypt.hash('demo1234', 12),
        // Approves discounts, reopened bills and refunds on the till (it does not sign in).
        pinHash: hashPin(restaurantId, '9999'),
      },
      {
        restaurantId,
        name: 'Nadia Iqbal',
        role: 'MANAGER',
        phone: '07700900101',
        email: 'manager@demo.dinecentral.pk',
        passwordHash: await bcrypt.hash('demo1234', 12),
        pinHash: hashPin(restaurantId, '8888'),
      },
      { restaurantId, name: 'Sana Malik', role: 'CASHIER', pinHash: hashPin(restaurantId, '1111') },
      { restaurantId, name: 'Ali Raza', role: 'WAITER', pinHash: hashPin(restaurantId, '2222') },
      {
        restaurantId,
        name: 'Hassan Javed',
        role: 'WAITER',
        pinHash: hashPin(restaurantId, '5555'),
      },
      {
        restaurantId,
        name: 'Imran Siddiqui',
        role: 'CHEF',
        pinHash: hashPin(restaurantId, '3333'),
      },
      {
        restaurantId,
        name: 'Kashif Mehmood',
        role: 'RIDER',
        phone: '07700900104',
        pinHash: hashPin(restaurantId, '4444'),
      },
    ],
  });

  // ── Modifier groups ──
  const groupIds = new Map<string, string>();
  for (const [i, g] of MODIFIER_GROUPS.entries()) {
    const group = await prisma.modifierGroup.create({
      data: {
        restaurantId,
        name: g.name,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        sortOrder: i,
        modifiers: {
          create: g.modifiers.map((m, j) => ({
            restaurantId,
            name: m.name,
            pricePaisa: rs(m.price),
            sortOrder: j,
          })),
        },
      },
    });
    groupIds.set(g.name, group.id);
  }

  // ── Categories and dishes ──
  const itemIds = new Map<string, string>();
  const ingredients = new Map<string, string>();
  for (const [name, [unit, cost]] of Object.entries(INGREDIENTS)) {
    const row = await prisma.ingredient.create({
      data: { restaurantId, name, unit, costPaisa: rs(cost) },
    });
    ingredients.set(name, row.id);
  }
  let dishCount = 0;
  for (const [ci, [categoryName, dishes]] of Object.entries(MENU).entries()) {
    const category = await prisma.category.create({
      data: { restaurantId, name: categoryName, sortOrder: ci },
    });
    for (const [di, dish] of dishes.entries()) {
      const item = await prisma.menuItem.create({
        data: {
          restaurantId,
          categoryId: category.id,
          name: dish.name,
          pricePaisa: rs(dish.price),
          imageUrl: suggestDishPhoto(dish.name),
          sortOrder: di,
          variants: {
            create: (dish.variants ?? []).map((v, vi) => ({
              restaurantId,
              name: v.name,
              pricePaisa: rs(v.price),
              isDefault: v.isDefault ?? false,
              sortOrder: vi,
            })),
          },
          tags: { create: (dish.tags ?? []).map((tag) => ({ restaurantId, tag })) },
          modifierGroups: {
            create: (dish.modifierGroups ?? []).map((name, gi) => ({
              restaurantId,
              modifierGroupId: groupIds.get(name)!,
              sortOrder: gi,
            })),
          },
        },
        include: { variants: true },
      });
      itemIds.set(dish.name, item.id);
      for (const v of item.variants.length ? item.variants : [null]) {
        const recipe = RECIPES[v ? `${dish.name}|${v.name}` : dish.name] ?? [];
        await prisma.recipeLine.createMany({
          data: recipe.map(([ingredient, quantity, unit], sortOrder) => ({
            restaurantId,
            menuItemId: item.id,
            variantId: v?.id ?? null,
            ingredientId: ingredients.get(ingredient)!,
            quantity: toBase(quantity, unit),
            unit,
            sortOrder,
          })),
        });
      }
      dishCount++;
    }
  }

  // ── A combo ──
  await prisma.combo.create({
    data: {
      restaurantId,
      name: 'Zinger Meal',
      description: 'Zinger Burger + Mint Margarita',
      pricePaisa: rs(10.95),
      items: {
        create: [
          { restaurantId, menuItemId: itemIds.get('Zinger Burger')!, quantity: 1 },
          { restaurantId, menuItemId: itemIds.get('Mint Margarita')!, quantity: 1 },
        ],
      },
    },
  });

  // ── Floors: Hall T01–T08 (family hall and window side), Rooftop T09–T12 ──
  const hall = await prisma.floorArea.create({
    data: { restaurantId, name: 'Hall', sortOrder: 0 },
  });
  const roof = await prisma.floorArea.create({
    data: { restaurantId, name: 'Rooftop', sortOrder: 1 },
  });
  const capacities = [2, 2, 4, 4, 4, 6, 6, 8, 4, 4, 6, 12];
  // [column, row, shape, turned] on the plan, one per table.
  const places: [number, number, 'ROUND' | 'SQUARE', boolean?][] = [
    [1, 2, 'ROUND'],
    [1, 6, 'ROUND'],
    [5, 2, 'SQUARE'],
    [5, 7, 'SQUARE'],
    [1, 10, 'ROUND'],
    [12, 2, 'SQUARE'],
    [19, 2, 'SQUARE', true],
    [13, 8, 'SQUARE'],
    [2, 2, 'ROUND'],
    [8, 2, 'ROUND'],
    [14, 2, 'ROUND'],
    [3, 8, 'SQUARE'],
  ];
  await prisma.diningTable.createMany({
    data: capacities.map((capacity, i) => ({
      restaurantId,
      areaId: i < 8 ? hall.id : roof.id,
      label: `T${String(i + 1).padStart(2, '0')}`,
      capacity,
      posX: places[i][0],
      posY: places[i][1],
      shape: places[i][2],
      rotated: places[i][3] ?? false,
      sortOrder: i,
    })),
  });
  await prisma.floorZone.createMany({
    data: [
      {
        restaurantId,
        areaId: hall.id,
        name: 'Window side',
        posX: 0,
        posY: 0,
        width: 10,
        height: 14,
      },
      {
        restaurantId,
        areaId: hall.id,
        name: 'Family hall',
        posX: 11,
        posY: 0,
        width: 13,
        height: 14,
      },
      { restaurantId, areaId: roof.id, name: 'Open air', posX: 0, posY: 0, width: 24, height: 6 },
    ].map((z, sortOrder) => ({ ...z, sortOrder })),
  });

  // ── A few bookings around now, so the table map and the bookings list have something ──
  const owner = await prisma.user.findFirstOrThrow({ where: { restaurantId, role: 'OWNER' } });
  const tableId = async (label: string) =>
    (await prisma.diningTable.findFirstOrThrow({ where: { restaurantId, label } })).id;
  const at = (minutes: number) => {
    const d = new Date(Date.now() + minutes * 60_000);
    d.setMinutes(Math.round(d.getMinutes() / 15) * 15, 0, 0); // on the quarter hour
    return d;
  };
  // ── Guests: the bookings below belong to them ──
  const guestIds = new Map<string, string>();
  for (const g of [
    {
      phone: '07700900123',
      name: 'Ayesha Khan',
      allergies: 'Peanuts',
      seatingPreference: 'Window table',
      isVip: true,
      address: 'Flat 2, 14 Park Road, Southall, UB1 3AA',
    },
    { phone: '07700900456', name: 'Bilal Ahmed', birthday: new Date('1988-12-20T00:00:00Z') },
    { phone: '07700900789', name: 'Sara Malik', notes: 'Books for the whole family' },
  ]) {
    const { address, ...data } = { address: undefined, ...g };
    const row = await prisma.guest.create({
      data: {
        restaurantId,
        source: 'PHONE',
        ...data,
        ...(address && { addresses: { create: { restaurantId, label: 'Home', address } } }),
      },
    });
    guestIds.set(g.phone, row.id);
  }

  const bookings = [
    {
      guestName: 'Ayesha Khan',
      guestPhone: '07700900123',
      partySize: 4,
      in: 45,
      table: 'T05',
      status: 'CONFIRMED',
    },
    {
      guestName: 'Bilal Ahmed',
      guestPhone: '07700900456',
      partySize: 8,
      in: 150,
      table: 'T08',
      status: 'PENDING',
      notes: 'Birthday: cake at dessert',
    },
    {
      guestName: 'Sara & family',
      guestPhone: '07700900789',
      partySize: 12,
      in: 240,
      table: 'T12',
      status: 'CONFIRMED',
      source: 'ONLINE',
    },
  ] as const;
  for (const [i, b] of bookings.entries()) {
    await prisma.reservation.create({
      data: {
        restaurantId,
        code: i + 1,
        guestName: b.guestName,
        guestPhone: b.guestPhone,
        guestId: guestIds.get(b.guestPhone),
        partySize: b.partySize,
        startsAt: at(b.in),
        tableId: await tableId(b.table),
        status: b.status,
        source: 'source' in b ? b.source : 'PHONE',
        notes: 'notes' in b ? b.notes : null,
        createdById: owner.id,
      },
    });
  }
  await prisma.counter.create({
    data: { restaurantId, name: 'reservation', value: bookings.length },
  });

  // ── Stock: a first count, then a delivery with dates, and an order on its way ──
  const date = (days: number) =>
    new Date(new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10));
  const [metro, dairy] = await Promise.all([
    prisma.supplier.create({
      data: {
        restaurantId,
        name: 'City Cash & Carry',
        phone: '07700900201',
        address: 'Park Royal, London NW10',
        notes: 'Delivers Mondays and Thursdays',
      },
    }),
    prisma.supplier.create({
      data: {
        restaurantId,
        name: 'Green Lane Dairy',
        phone: '07700900202',
        notes: 'Every morning',
      },
    }),
  ]);
  const priced = (name: string, quantity: number) => {
    const [unit, cost] = INGREDIENTS[name];
    return {
      restaurantId,
      ingredientId: ingredients.get(name)!,
      quantity: toBase(quantity, unit),
      unit,
      costPaisa: rs(cost),
    };
  };
  await prisma.$transaction(async (tx) => {
    for (const [name, [, low]] of Object.entries(STOCK))
      await tx.ingredient.update({
        where: { id: ingredients.get(name)! },
        data: { lowStock: low * UNIT_INFO[INGREDIENTS[name][0]].factor },
      });
    const count = await tx.stockCount.create({
      data: { restaurantId, note: 'Opening stock', byId: owner.id },
    });
    await moveStock(
      tx,
      restaurantId,
      owner.id,
      Object.entries(STOCK).map(([name, [stock]]) => ({
        ingredientId: ingredients.get(name)!,
        kind: 'COUNT' as const,
        counted: toBase(stock, INGREDIENTS[name][0]),
        countId: count.id,
        note: 'Opening stock',
      })),
    );
    const lines = [
      { ...priced('Milk', 12), expiresOn: date(1) },
      { ...priced('Butter', 1), expiresOn: date(40) },
    ];
    const receipt = await tx.goodsReceipt.create({
      data: {
        restaurantId,
        grnNo: 1,
        supplierId: dairy.id,
        billNo: 'AN-2217',
        totalPaisa: rs(12 * 1.05 + 7.5),
        byId: owner.id,
        lines: { createMany: { data: lines.map((l, sortOrder) => ({ ...l, sortOrder })) } },
      },
    });
    await moveStock(
      tx,
      restaurantId,
      owner.id,
      lines.map((l) => ({
        ingredientId: l.ingredientId,
        kind: 'RECEIVE' as const,
        change: l.quantity,
        costPaisa: l.costPaisa,
        receiptId: receipt.id,
      })),
    );
    await tx.purchaseOrder.create({
      data: {
        restaurantId,
        poNo: 1,
        supplierId: metro.id,
        expectedOn: date(2),
        byId: owner.id,
        lines: {
          createMany: {
            data: [priced('Cheese slice', 60), priced('Chicken fillet', 40), priced('Mayo', 5)],
          },
        },
      },
    });
    await tx.counter.createMany({
      data: [
        { restaurantId, name: 'receipt', value: 1 },
        { restaurantId, name: 'purchase', value: 1 },
      ],
    });
  });

  const history = await addHistory(restaurantId);
  const users = await prisma.user.count({ where: { restaurantId } });
  console.log(
    `Seeded "${restaurant.name}" (slug: demo): ${users} users, ${dishCount} dishes, ${capacities.length} tables, ${history.orders} orders over ${history.days} days`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

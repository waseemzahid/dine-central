/**
 * Demo data: 1 restaurant, 4 users, 20 dishes, 2 floor areas with 12 tables.
 * Safe to run again: it deletes and recreates the demo restaurant.
 *
 *   Owner login : owner@demo.dinecentral.pk / demo1234
 *   Staff PINs  : cashier 1111, waiter 2222, chef 3333   (restaurant slug: demo)
 */
import bcrypt from 'bcryptjs';
import { ensurePlans, TRIAL_DAYS } from '../src/lib/plans.js';
import { prisma, type Tag } from '../src/lib/prisma.js';
import { hashPin } from '../src/lib/tokens.js';

const rs = (rupees: number) => Math.round(rupees * 100); // seed prices are whole rupees

type Dish = {
  name: string;
  price: number;
  tags?: Tag[];
  variants?: { name: string; price: number; isDefault?: boolean }[];
  modifierGroups?: string[];
};

const MENU: Record<string, Dish[]> = {
  BBQ: [
    { name: 'Seekh Kebab (4)', price: 650, tags: ['SPICY'] },
    { name: 'Chicken Tikka', price: 780 },
    { name: 'BBQ Platter', price: 2400, tags: ['BESTSELLER'] },
  ],
  Karahi: [
    {
      name: 'Chicken Karahi',
      price: 1500,
      tags: ['BESTSELLER', 'SPICY'],
      variants: [
        { name: 'Half', price: 1500 },
        { name: 'Full', price: 2800, isDefault: true },
      ],
      modifierGroups: ['Spice level'],
    },
    {
      name: 'Mutton Karahi',
      price: 2200,
      variants: [
        { name: 'Half', price: 2200 },
        { name: 'Full', price: 4200, isDefault: true },
      ],
      modifierGroups: ['Spice level'],
    },
    { name: 'Daal Makhni', price: 690, tags: ['VEGETARIAN'] },
  ],
  Rice: [
    { name: 'Mutton Biryani', price: 1150, modifierGroups: ['Sides'] },
    { name: 'Chicken Biryani', price: 850, modifierGroups: ['Sides'] },
    { name: 'Chicken Pulao', price: 750 },
  ],
  Breads: [
    { name: 'Garlic Naan', price: 120 },
    { name: 'Plain Naan', price: 60 },
    { name: 'Roghni Naan', price: 100 },
  ],
  Burgers: [
    { name: 'Zinger Burger', price: 650, tags: ['NEW'], modifierGroups: ['Burger extras'] },
    { name: 'Beef Burger', price: 750, modifierGroups: ['Burger extras'] },
  ],
  Drinks: [
    { name: 'Mint Margarita', price: 340 },
    {
      name: 'Lassi',
      price: 280,
      variants: [
        { name: 'Sweet', price: 280, isDefault: true },
        { name: 'Salted', price: 280 },
      ],
    },
    { name: 'Soft Drink 1.5 L', price: 250 },
  ],
  Desserts: [
    { name: 'Gulab Jamun (2)', price: 290 },
    { name: 'Kheer', price: 350, tags: ['VEGETARIAN'] },
    { name: 'Kulfi', price: 250 },
  ],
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
      { name: 'Raita', price: 80 },
      { name: 'Salad', price: 100 },
    ],
  },
  {
    name: 'Burger extras',
    minSelect: 0,
    maxSelect: 3,
    modifiers: [
      { name: 'Extra cheese', price: 100 },
      { name: 'Jalapeños', price: 60 },
      { name: 'Fries', price: 200 },
    ],
  },
];

async function main() {
  await ensurePlans();
  const basic = await prisma.plan.findUniqueOrThrow({ where: { code: 'BASIC' } });

  await prisma.restaurant.deleteMany({ where: { slug: 'demo' } });
  await prisma.user.deleteMany({ where: { email: 'owner@demo.dinecentral.pk' } });

  const restaurant = await prisma.restaurant.create({
    data: {
      name: 'Dine Central Demo',
      slug: 'demo',
      phone: '+92 300 0000000',
      address: 'Main Boulevard, Gulberg',
      city: 'Lahore',
      settings: {
        create: { currencySymbol: 'PKR', receiptFooter: 'Thank you for dining with us!' },
      },
      subscriptions: {
        create: {
          planId: basic.id,
          status: 'TRIAL',
          trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000),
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
      { restaurantId, name: 'Sana Malik', role: 'CASHIER', pinHash: hashPin(restaurantId, '1111') },
      { restaurantId, name: 'Ali Raza', role: 'WAITER', pinHash: hashPin(restaurantId, '2222') },
      {
        restaurantId,
        name: 'Imran Siddiqui',
        role: 'CHEF',
        pinHash: hashPin(restaurantId, '3333'),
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
      });
      itemIds.set(dish.name, item.id);
      dishCount++;
    }
  }

  // ── A combo ──
  await prisma.combo.create({
    data: {
      restaurantId,
      name: 'Zinger Meal',
      description: 'Zinger Burger + Mint Margarita',
      pricePaisa: rs(900),
      items: {
        create: [
          { restaurantId, menuItemId: itemIds.get('Zinger Burger')!, quantity: 1 },
          { restaurantId, menuItemId: itemIds.get('Mint Margarita')!, quantity: 1 },
        ],
      },
    },
  });

  // ── Floor: Hall T01–T08, Rooftop T09–T12 ──
  const hall = await prisma.floorArea.create({
    data: { restaurantId, name: 'Hall', sortOrder: 0 },
  });
  const roof = await prisma.floorArea.create({
    data: { restaurantId, name: 'Rooftop', sortOrder: 1 },
  });
  const capacities = [2, 2, 4, 4, 4, 6, 6, 8, 4, 4, 6, 12];
  await prisma.diningTable.createMany({
    data: capacities.map((capacity, i) => ({
      restaurantId,
      areaId: i < 8 ? hall.id : roof.id,
      label: `T${String(i + 1).padStart(2, '0')}`,
      capacity,
      sortOrder: i,
    })),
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
  const bookings = [
    {
      guestName: 'Ayesha Khan',
      guestPhone: '03001234567',
      partySize: 4,
      in: 45,
      table: 'T05',
      status: 'CONFIRMED',
    },
    {
      guestName: 'Bilal Ahmed',
      guestPhone: '03217654321',
      partySize: 8,
      in: 150,
      table: 'T08',
      status: 'PENDING',
      notes: 'Birthday: cake at dessert',
    },
    {
      guestName: 'Sara & family',
      guestPhone: '03335550000',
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

  const users = await prisma.user.count({ where: { restaurantId } });
  console.log(
    `Seeded "${restaurant.name}" (slug: demo): ${users} users, ${dishCount} dishes, ${capacities.length} tables`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

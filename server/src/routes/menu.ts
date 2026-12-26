import express, { Router } from 'express';
import {
  tillMethods,
  availabilitySchema,
  createCategorySchema,
  createMenuItemSchema,
  IMAGE_TYPES,
  IMPORT_MAX_BYTES,
  MAX_IMAGE_BYTES,
  reorderSchema,
  suggestDishPhoto,
  updateCategorySchema,
  updateMenuItemSchema,
  type Tag,
  type VariantInput,
} from '@dine/shared';
import { z } from 'zod';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import {
  comboInclude,
  groupInclude,
  itemInclude,
  serializeCombo,
  serializeGroup,
  serializeItem,
} from '../lib/menu-shape.js';
import { importMenu, menuTemplate, readMenuFile } from '../lib/menu-import.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma, type Prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { saveImage } from '../lib/storage.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Menu management.
 *  Day 4: categories, dishes, sizes, prices, photos, tax-inclusive flag.
 *  Day 5: tags, add-on groups on dishes, sold-out toggle, category reordering.
 * Reading is open to all signed-in staff (the till needs it); changes are owner/manager only,
 * except the sold-out switch, which the till and kitchen can flip too.
 *
 * Dishes and categories are never hard-deleted: removing one sets isActive = false,
 * because past orders will keep pointing at them.
 */
export const menuRouter = Router();
menuRouter.use(requireAuth);
const canEdit = requirePermission('menu.edit');
const canToggleStock = requirePermission('menu.soldOut');

const idParam = z.object({ id: z.uuid() });

// ───────────────────────── Helpers ─────────────────────────

async function ownedCategory(restaurantId: string, id: string) {
  const category = await prisma.category.findFirst({ where: { id, restaurantId, isActive: true } });
  if (!category) throw notFound('Category not found');
  return category;
}

async function ownedItem(restaurantId: string, id: string) {
  const item = await prisma.menuItem.findFirst({ where: { id, restaurantId, isActive: true } });
  if (!item) throw notFound('Dish not found');
  return item;
}

async function assertCategoryNameFree(restaurantId: string, name: string, exceptId?: string) {
  const clash = await prisma.category.findFirst({
    where: {
      restaurantId,
      isActive: true,
      name: { equals: name, mode: 'insensitive' },
      ...(exceptId ? { NOT: { id: exceptId } } : {}),
    },
  });
  if (clash)
    throw conflict(`There is already a category called "${clash.name}"`, 'CATEGORY_EXISTS');
}

/**
 * Writes a dish's sizes: keeps the ones sent with an id, adds the new ones, deletes the rest.
 * Ensures exactly one default. A size used in a live combo cannot be deleted.
 */
async function syncVariants(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  menuItemId: string,
  variants: VariantInput[],
) {
  const existing = await tx.itemVariant.findMany({ where: { menuItemId }, select: { id: true } });
  const existingIds = new Set(existing.map((v) => v.id));
  for (const v of variants) {
    if (v.id && !existingIds.has(v.id)) throw badRequest('Unknown size id', 'BAD_VARIANT');
  }

  const keep = new Set(variants.flatMap((v) => (v.id ? [v.id] : [])));
  const dropping = [...existingIds].filter((id) => !keep.has(id));
  if (dropping.length) {
    const inCombo = await tx.comboItem.findFirst({
      where: { variantId: { in: dropping }, combo: { isActive: true } },
      include: { combo: { select: { name: true } }, variant: { select: { name: true } } },
    });
    if (inCombo) {
      throw conflict(
        `The ${inCombo.variant?.name} size is part of the "${inCombo.combo.name}" combo`,
        'VARIANT_IN_COMBO',
      );
    }
    // Removed combos may still point at the size; let those links go with it.
    await tx.comboItem.deleteMany({ where: { variantId: { in: dropping } } });
    await tx.itemVariant.deleteMany({ where: { id: { in: dropping } } });
  }

  const defaultIndex = Math.max(
    0,
    variants.findIndex((v) => v.isDefault),
  );
  for (const [i, v] of variants.entries()) {
    const data = {
      name: v.name,
      pricePaisa: v.pricePaisa,
      isDefault: i === defaultIndex,
      sortOrder: i,
    };
    if (v.id) await tx.itemVariant.update({ where: { id: v.id }, data });
    else await tx.itemVariant.create({ data: { ...data, restaurantId, menuItemId } });
  }
}

async function syncTags(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  menuItemId: string,
  tags: Tag[],
) {
  await tx.itemTag.deleteMany({ where: { menuItemId } });
  if (tags.length) {
    await tx.itemTag.createMany({ data: tags.map((tag) => ({ restaurantId, menuItemId, tag })) });
  }
}

async function syncItemGroups(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  menuItemId: string,
  groupIds: string[],
) {
  if (groupIds.length) {
    const owned = await tx.modifierGroup.count({ where: { restaurantId, id: { in: groupIds } } });
    if (owned !== groupIds.length) throw notFound('Add-on group not found');
  }
  await tx.menuItemModifierGroup.deleteMany({ where: { menuItemId } });
  if (groupIds.length) {
    await tx.menuItemModifierGroup.createMany({
      data: groupIds.map((modifierGroupId, sortOrder) => ({
        restaurantId,
        menuItemId,
        modifierGroupId,
        sortOrder,
      })),
    });
  }
}

/** With sizes, the base price always follows the cheapest size. */
async function syncBasePrice(tx: Prisma.TransactionClient, menuItemId: string) {
  const sizes = await tx.itemVariant.findMany({ where: { menuItemId } });
  if (sizes.length) {
    await tx.menuItem.update({
      where: { id: menuItemId },
      data: { pricePaisa: Math.min(...sizes.map((v) => v.pricePaisa)) },
    });
  }
}

const loadItem = (tx: Prisma.TransactionClient, id: string) =>
  tx.menuItem.findUniqueOrThrow({ where: { id }, include: itemInclude }).then(serializeItem);

// ───────────────────────── Full menu (for the till) ─────────────────────────

/**
 * Everything the till needs in one call: what is on sale right now and how to price it.
 * Sold-out dishes and add-ons are left out, and so is any combo with a sold-out dish in it.
 */
menuRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const [categories, groups, combos, settings] = await Promise.all([
    prisma.category.findMany({
      where: { restaurantId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        items: {
          where: { isActive: true, isAvailable: true },
          orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          include: itemInclude,
        },
      },
    }),
    prisma.modifierGroup.findMany({
      where: { restaurantId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        ...groupInclude,
        modifiers: { where: { isAvailable: true }, orderBy: { sortOrder: 'asc' } },
      },
    }),
    prisma.combo.findMany({
      where: { restaurantId, isActive: true, isAvailable: true },
      orderBy: { name: 'asc' },
      include: comboInclude,
    }),
    prisma.restaurantSettings.findUnique({ where: { restaurantId } }),
  ]);

  res.json({
    settings: {
      currencySymbol: settings?.currencySymbol ?? '£',
      taxLabel: settings?.taxLabel ?? 'VAT',
      taxRateBp: settings?.taxRateBp ?? 2000,
      serviceChargeBp: settings?.serviceChargeBp ?? 0,
      pricesIncludeTax: settings?.pricesIncludeTax ?? false,
      deliveryChargePaisa: settings?.deliveryChargePaisa ?? 0,
      paymentMethods: tillMethods(settings?.paymentMethods),
    },
    categories: categories.map(({ restaurantId: _r, items, ...c }) => ({
      ...c,
      items: items.map(serializeItem),
    })),
    modifierGroups: groups.map(serializeGroup),
    combos: combos.map(serializeCombo).filter((c) => c.items.every((i) => i.ready)),
  });
});

// ───────────────────────── Categories ─────────────────────────

menuRouter.get('/categories', async (req, res) => {
  const { restaurantId } = tenant(req);
  const categories = await prisma.category.findMany({
    where: { restaurantId, isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { _count: { select: { items: { where: { isActive: true } } } } },
  });
  res.json(categories.map(({ _count, ...c }) => ({ ...c, itemCount: _count.items })));
});

menuRouter.post('/categories', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = createCategorySchema.parse(req.body);
  await assertCategoryNameFree(restaurantId, input.name);

  const last = await prisma.category.findFirst({
    where: { restaurantId, isActive: true },
    orderBy: { sortOrder: 'desc' },
  });
  const category = await prisma.category.create({
    data: {
      restaurantId,
      name: input.name,
      translations: input.translations,
      sortOrder: input.sortOrder ?? (last?.sortOrder ?? -1) + 1,
    },
  });
  res.status(201).json({ ...category, itemCount: 0 });
});

/** Drag-to-sort: the client sends every category id in the new order. */
menuRouter.put('/categories/order', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { ids } = reorderSchema.parse(req.body);
  const active = await prisma.category.findMany({
    where: { restaurantId, isActive: true },
    select: { id: true },
  });
  const activeIds = new Set(active.map((c) => c.id));
  if (ids.length !== activeIds.size || ids.some((id) => !activeIds.has(id))) {
    throw badRequest('Send every category exactly once', 'BAD_ORDER');
  }
  await prisma.$transaction(
    ids.map((id, sortOrder) => prisma.category.update({ where: { id }, data: { sortOrder } })),
  );
  res.status(204).end();
});

menuRouter.patch('/categories/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  const input = updateCategorySchema.parse(req.body);
  await ownedCategory(restaurantId, id);
  if (input.name) await assertCategoryNameFree(restaurantId, input.name, id);

  const category = await prisma.category.update({ where: { id }, data: input });
  res.json(category);
});

/** Only an empty category can be removed, so no dish is left without a home. */
menuRouter.delete('/categories/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  await ownedCategory(restaurantId, id);

  const dishes = await prisma.menuItem.count({ where: { categoryId: id, isActive: true } });
  if (dishes) {
    throw conflict(
      `Move or remove its ${dishes} dish${dishes === 1 ? '' : 'es'} first`,
      'CATEGORY_NOT_EMPTY',
    );
  }
  await prisma.category.update({ where: { id }, data: { isActive: false } });
  res.status(204).end();
});

// ───────────────────────── Dishes ─────────────────────────

/** Admin list: every dish still on the menu, sold out or not. */
menuRouter.get('/items', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { categoryId } = z.object({ categoryId: z.uuid().optional() }).parse(req.query);
  const items = await prisma.menuItem.findMany({
    where: { restaurantId, isActive: true, ...(categoryId ? { categoryId } : {}) },
    orderBy: [{ category: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { name: 'asc' }],
    include: itemInclude,
  });
  res.json(items.map(serializeItem));
});

menuRouter.get('/items/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  const item = await prisma.menuItem.findFirst({
    where: { id, restaurantId, isActive: true },
    include: itemInclude,
  });
  if (!item) throw notFound('Dish not found');
  res.json(serializeItem(item));
});

menuRouter.post('/items', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { variants, tags, modifierGroupIds, ...input } = createMenuItemSchema.parse(req.body);
  await ownedCategory(restaurantId, input.categoryId);

  const last = await prisma.menuItem.findFirst({
    where: { restaurantId, categoryId: input.categoryId, isActive: true },
    orderBy: { sortOrder: 'desc' },
  });

  const item = await prisma.$transaction(async (tx) => {
    const { id } = await tx.menuItem.create({
      data: { ...input, restaurantId, sortOrder: input.sortOrder ?? (last?.sortOrder ?? -1) + 1 },
    });
    if (variants) await syncVariants(tx, restaurantId, id, variants);
    if (tags) await syncTags(tx, restaurantId, id, tags);
    if (modifierGroupIds) await syncItemGroups(tx, restaurantId, id, modifierGroupIds);
    await syncBasePrice(tx, id);
    return loadItem(tx, id);
  });
  res.status(201).json(item);
});

menuRouter.patch('/items/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  const { variants, tags, modifierGroupIds, ...input } = updateMenuItemSchema.parse(req.body);
  await ownedItem(restaurantId, id);
  if (input.categoryId) await ownedCategory(restaurantId, input.categoryId);

  const item = await prisma.$transaction(async (tx) => {
    if (variants) await syncVariants(tx, restaurantId, id, variants);
    if (tags) await syncTags(tx, restaurantId, id, tags);
    if (modifierGroupIds) await syncItemGroups(tx, restaurantId, id, modifierGroupIds);
    await tx.menuItem.update({ where: { id }, data: input });
    await syncBasePrice(tx, id);
    return loadItem(tx, id);
  });
  res.json(item);
});

/** Sold out / back on sale. Nothing is cached, and open tills are told over the socket. */
menuRouter.patch('/items/:id/availability', canToggleStock, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  const { isAvailable } = availabilitySchema.parse(req.body);
  await ownedItem(restaurantId, id);
  await prisma.menuItem.update({ where: { id }, data: { isAvailable } });
  await broadcast(restaurantId, 'menu:changed', {}); // tills refetch the menu at once
  res.json({ id, isAvailable });
});

menuRouter.delete('/items/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  await ownedItem(restaurantId, id);
  const inCombo = await prisma.comboItem.findFirst({
    where: { menuItemId: id, combo: { isActive: true } },
    include: { combo: { select: { name: true } } },
  });
  if (inCombo) {
    throw conflict(
      `This dish is part of the "${inCombo.combo.name}" combo. Change the combo first.`,
      'ITEM_IN_COMBO',
    );
  }
  await prisma.menuItem.update({ where: { id }, data: { isActive: false } });
  res.status(204).end();
});

/**
 * The menu from a spreadsheet (Day 37), as the raw request body: .xlsx, .csv, or cells copied
 * out of Excel. Without ?apply=1 nothing is saved: the reply is what would happen. Rows that
 * cannot be read are listed; with apply they stop the import, so no dish goes missing quietly.
 */
menuRouter.post(
  '/import',
  canEdit,
  express.raw({ type: () => true, limit: IMPORT_MAX_BYTES }),
  async (req, res) => {
    const { restaurantId } = tenant(req);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0)
      throw badRequest('Send the spreadsheet as the request body', 'BAD_FILE');
    const apply = req.query.apply === '1';
    const { dishes, problems } = await readMenuFile(req.body);
    if (apply && problems.length)
      throw badRequest(`Row ${problems[0].row}: ${problems[0].message}`, 'IMPORT_PROBLEMS');
    const result = await importMenu(restaurantId, dishes, apply);
    if (apply && result.added.length) await broadcast(restaurantId, 'menu:changed', {});
    res.status(apply ? 201 : 200).json({ ...result, problems: problems.slice(0, 50) });
  },
);

/** An example to fill in. */
menuRouter.get('/import/template', canEdit, async (_req, res) => {
  res
    .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .setHeader('Content-Disposition', 'attachment; filename="dine-central-menu.xlsx"')
    .send(await menuTemplate());
});

// ───────────────────────── Photos ─────────────────────────

/**
 * Gives every dish without a photo the one from the app's library that fits its name. Dishes that
 * have a photo, or whose name fits none, are left alone.
 */
menuRouter.post('/images/library', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const bare = await prisma.menuItem.findMany({
    where: { restaurantId, isActive: true, imageUrl: null },
    select: { id: true, name: true },
  });
  const fits = bare.flatMap((d) => {
    const imageUrl = suggestDishPhoto(d.name);
    return imageUrl ? [{ id: d.id, imageUrl }] : [];
  });
  await prisma.$transaction(
    fits.map((f) =>
      prisma.menuItem.updateMany({
        where: { id: f.id, restaurantId, imageUrl: null },
        data: { imageUrl: f.imageUrl },
      }),
    ),
  );
  if (fits.length) await broadcast(restaurantId, 'menu:changed', {});
  res.json({ added: fits.length, without: bare.length - fits.length });
});

/**
 * Upload a dish photo as the raw request body (Content-Type image/jpeg, png or webp, max 2 MB).
 * Returns { url } to put in the dish's imageUrl.
 */
menuRouter.post(
  '/images',
  canEdit,
  express.raw({ type: [...IMAGE_TYPES], limit: MAX_IMAGE_BYTES }),
  async (req, res) => {
    const { restaurantId } = tenant(req);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw badRequest('Send a JPG, PNG or WebP image as the request body', 'BAD_IMAGE');
    }
    res.status(201).json({ url: await saveImage(restaurantId, req.body) });
  },
);

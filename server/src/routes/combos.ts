import { Router } from 'express';
import {
  availabilitySchema,
  createComboSchema,
  updateComboSchema,
  type ComboItemInput,
} from '@dine/shared';
import { z } from 'zod';
import { badRequest, notFound } from '../lib/errors.js';
import { comboInclude, serializeCombo } from '../lib/menu-shape.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma, type Prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/** Combos / deals (Day 5): several dishes sold together at one price. */
export const comboRouter = Router();
comboRouter.use(requireAuth);
const canEdit = requirePermission('menu.edit');
const idParam = z.object({ id: z.uuid() });

async function ownedCombo(restaurantId: string, id: string) {
  const combo = await prisma.combo.findFirst({ where: { id, restaurantId, isActive: true } });
  if (!combo) throw notFound('Combo not found');
  return combo;
}

/** Every dish must be this restaurant's and on the menu, and every size must be that dish's. */
async function checkComboItems(restaurantId: string, items: ComboItemInput[]) {
  const dishes = await prisma.menuItem.findMany({
    where: { restaurantId, isActive: true, id: { in: items.map((i) => i.menuItemId) } },
    include: { variants: { select: { id: true } } },
  });
  const byId = new Map(dishes.map((d) => [d.id, d]));
  for (const item of items) {
    const dish = byId.get(item.menuItemId);
    if (!dish) throw notFound('A dish in this combo was not found');
    if (item.variantId && !dish.variants.some((v) => v.id === item.variantId)) {
      throw badRequest(`That size does not belong to ${dish.name}`, 'BAD_VARIANT');
    }
    if (!item.variantId && dish.variants.length) {
      throw badRequest(`Pick a size of ${dish.name} for the combo`, 'VARIANT_REQUIRED');
    }
  }
}

async function replaceItems(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  comboId: string,
  items: ComboItemInput[],
) {
  await tx.comboItem.deleteMany({ where: { comboId } });
  await tx.comboItem.createMany({
    data: items.map((i) => ({
      restaurantId,
      comboId,
      menuItemId: i.menuItemId,
      variantId: i.variantId ?? null,
      quantity: i.quantity,
    })),
  });
}

const loadCombo = (tx: Prisma.TransactionClient, id: string) =>
  tx.combo.findUniqueOrThrow({ where: { id }, include: comboInclude }).then(serializeCombo);

comboRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const combos = await prisma.combo.findMany({
    where: { restaurantId, isActive: true },
    orderBy: { name: 'asc' },
    include: comboInclude,
  });
  res.json(combos.map(serializeCombo));
});

comboRouter.post('/', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { items, ...input } = createComboSchema.parse(req.body);
  await checkComboItems(restaurantId, items);
  const combo = await prisma.$transaction(async (tx) => {
    const { id } = await tx.combo.create({ data: { ...input, restaurantId } });
    await replaceItems(tx, restaurantId, id, items);
    return loadCombo(tx, id);
  });
  res.status(201).json(combo);
});

comboRouter.patch('/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  const { items, ...input } = updateComboSchema.parse(req.body);
  await ownedCombo(restaurantId, id);
  if (items) await checkComboItems(restaurantId, items);
  const combo = await prisma.$transaction(async (tx) => {
    if (items) await replaceItems(tx, restaurantId, id, items);
    await tx.combo.update({ where: { id }, data: input });
    return loadCombo(tx, id);
  });
  res.json(combo);
});

comboRouter.patch('/:id/availability', requirePermission('menu.soldOut'), async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  const { isAvailable } = availabilitySchema.parse(req.body);
  await ownedCombo(restaurantId, id);
  await prisma.combo.update({ where: { id }, data: { isAvailable } });
  await broadcast(restaurantId, 'menu:changed', {});
  res.json({ id, isAvailable });
});

comboRouter.delete('/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  await ownedCombo(restaurantId, id);
  await prisma.combo.update({ where: { id }, data: { isActive: false } });
  res.status(204).end();
});

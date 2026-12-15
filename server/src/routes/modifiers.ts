import { Router } from 'express';
import {
  availabilitySchema,
  createModifierGroupSchema,
  updateModifierGroupSchema,
  type ModifierInput,
} from '@dine/shared';
import { z } from 'zod';
import { badRequest, notFound } from '../lib/errors.js';
import { groupInclude, serializeGroup } from '../lib/menu-shape.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma, type Prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Add-on groups (Day 5): "Spice level — pick 1", "Extras — pick up to 3".
 * A group is shared: attach it to any number of dishes from the dish form.
 */
export const modifierRouter = Router();
modifierRouter.use(requireAuth);
const canEdit = requirePermission('menu.edit');
const idParam = z.object({ id: z.uuid() });

async function ownedGroup(restaurantId: string, id: string) {
  const group = await prisma.modifierGroup.findFirst({
    where: { id, restaurantId },
    include: { modifiers: true },
  });
  if (!group) throw notFound('Add-on group not found');
  return group;
}

/** Keeps choices sent with an id, adds new ones, deletes the rest. */
async function syncModifiers(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  groupId: string,
  existingIds: Set<string>,
  modifiers: ModifierInput[],
) {
  for (const m of modifiers) {
    if (m.id && !existingIds.has(m.id)) throw badRequest('Unknown add-on id', 'BAD_MODIFIER');
  }
  const keep = modifiers.flatMap((m) => (m.id ? [m.id] : []));
  await tx.modifier.deleteMany({ where: { groupId, id: { notIn: keep } } });
  for (const [sortOrder, m] of modifiers.entries()) {
    const data = {
      name: m.name,
      pricePaisa: m.pricePaisa,
      sortOrder,
      ...(m.isAvailable === undefined ? {} : { isAvailable: m.isAvailable }),
    };
    if (m.id) await tx.modifier.update({ where: { id: m.id }, data });
    else await tx.modifier.create({ data: { ...data, restaurantId, groupId } });
  }
}

const loadGroup = (tx: Prisma.TransactionClient, id: string) =>
  tx.modifierGroup.findUniqueOrThrow({ where: { id }, include: groupInclude }).then(serializeGroup);

modifierRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const groups = await prisma.modifierGroup.findMany({
    where: { restaurantId },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: groupInclude,
  });
  res.json(groups.map(serializeGroup));
});

modifierRouter.post('/', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { modifiers, ...input } = createModifierGroupSchema.parse(req.body);
  const last = await prisma.modifierGroup.findFirst({
    where: { restaurantId },
    orderBy: { sortOrder: 'desc' },
  });
  const group = await prisma.$transaction(async (tx) => {
    const { id } = await tx.modifierGroup.create({
      data: { ...input, restaurantId, sortOrder: (last?.sortOrder ?? -1) + 1 },
    });
    await syncModifiers(tx, restaurantId, id, new Set(), modifiers);
    return loadGroup(tx, id);
  });
  res.status(201).json(group);
});

modifierRouter.patch('/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  const { modifiers, ...input } = updateModifierGroupSchema.parse(req.body);
  const current = await ownedGroup(restaurantId, id);

  // Check the rules against the group as it will be after this change.
  const min = input.minSelect ?? current.minSelect;
  const max = input.maxSelect ?? current.maxSelect;
  const count = modifiers?.length ?? current.modifiers.length;
  if (min > max) throw badRequest('Minimum picks cannot be more than maximum picks');
  if (min > count) throw badRequest('Minimum picks is more than the number of choices');

  const group = await prisma.$transaction(async (tx) => {
    if (modifiers) {
      const existing = new Set(current.modifiers.map((m) => m.id));
      await syncModifiers(tx, restaurantId, id, existing, modifiers);
    }
    await tx.modifierGroup.update({ where: { id }, data: input });
    return loadGroup(tx, id);
  });
  res.json(group);
});

/** Sold-out for a single add-on ("no fries today"). */
modifierRouter.patch(
  '/modifiers/:id/availability',
  requirePermission('menu.soldOut'),
  async (req, res) => {
    const { restaurantId } = tenant(req);
    const { id } = idParam.parse(req.params);
    const { isAvailable } = availabilitySchema.parse(req.body);
    const { count } = await prisma.modifier.updateMany({
      where: { id, restaurantId },
      data: { isAvailable },
    });
    if (!count) throw notFound('Add-on not found');
    await broadcast(restaurantId, 'menu:changed', {});
    res.json({ id, isAvailable });
  },
);

/** Deleting a group detaches it from every dish. Past orders will keep their own copy. */
modifierRouter.delete('/:id', canEdit, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  await ownedGroup(restaurantId, id);
  await prisma.modifierGroup.delete({ where: { id } });
  res.status(204).end();
});

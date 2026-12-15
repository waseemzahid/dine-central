import { TAGS } from '@dine/shared';
import type { Prisma } from './prisma.js';

/**
 * How menu rows are loaded and sent to the apps. Join tables (tags, item ↔ add-on group)
 * are flattened into plain id/tag lists, and restaurantId is never echoed back.
 */

export const itemInclude = {
  variants: { orderBy: { sortOrder: 'asc' } },
  tags: { select: { tag: true } },
  modifierGroups: { orderBy: { sortOrder: 'asc' }, select: { modifierGroupId: true } },
} satisfies Prisma.MenuItemInclude;
type ItemRow = Prisma.MenuItemGetPayload<{ include: typeof itemInclude }>;

export function serializeItem(row: ItemRow) {
  const { tags, modifierGroups, restaurantId: _r, variants, ...item } = row;
  return {
    ...item,
    variants: variants.map(({ restaurantId: _vr, ...v }) => v),
    tags: TAGS.filter((t) => tags.some((x) => x.tag === t)),
    modifierGroupIds: modifierGroups.map((g) => g.modifierGroupId),
  };
}

export const groupInclude = {
  modifiers: { orderBy: { sortOrder: 'asc' } },
  _count: { select: { items: { where: { menuItem: { isActive: true } } } } },
} satisfies Prisma.ModifierGroupInclude;
type GroupRow = Prisma.ModifierGroupGetPayload<{ include: typeof groupInclude }>;

export function serializeGroup(row: GroupRow) {
  const { restaurantId: _r, _count, modifiers, ...group } = row;
  return {
    ...group,
    modifiers: modifiers.map(({ restaurantId: _mr, groupId: _g, ...m }) => m),
    dishCount: _count.items,
  };
}

export const comboInclude = {
  items: {
    orderBy: { id: 'asc' },
    include: {
      menuItem: {
        select: { id: true, name: true, imageUrl: true, isActive: true, isAvailable: true },
      },
      variant: { select: { id: true, name: true } },
    },
  },
} satisfies Prisma.ComboInclude;
type ComboRow = Prisma.ComboGetPayload<{ include: typeof comboInclude }>;

export function serializeCombo(row: ComboRow) {
  const { restaurantId: _r, items, ...combo } = row;
  return {
    ...combo,
    items: items.map((i) => ({
      menuItemId: i.menuItemId,
      variantId: i.variantId,
      quantity: i.quantity,
      name: i.menuItem.name,
      imageUrl: i.menuItem.imageUrl,
      variantName: i.variant?.name ?? null,
      /** False when the dish is sold out or removed: the combo cannot be made right now. */
      ready: i.menuItem.isActive && i.menuItem.isAvailable,
    })),
  };
}

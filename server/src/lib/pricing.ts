import type { OrderLineInput } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { badRequest, conflict, notFound } from './errors.js';

/** A line ready to be saved: names and prices come from the menu, never from the till. */
export interface PricedLine {
  kind: 'ITEM' | 'COMBO';
  menuItemId: string | null;
  comboId: string | null;
  variantId: string | null;
  name: string;
  variantName: string | null;
  contents: string[];
  unitPaisa: number;
  quantity: number;
  note: string | null;
  taxInclusive: boolean | null;
  modifiers: { modifierId: string; groupName: string; name: string; pricePaisa: number }[];
}

type Line = OrderLineInput & { modifierIds?: string[] };

/**
 * Looks every line up on the restaurant's current menu and prices it.
 * Refuses dishes that are sold out or removed, wrong sizes, and add-on picks that break a
 * group's rules, so an order can never hold something the kitchen cannot make.
 */
export async function priceLines(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  lines: Line[],
): Promise<PricedLine[]> {
  const itemIds = [...new Set(lines.flatMap((l) => (l.kind === 'ITEM' ? [l.menuItemId] : [])))];
  const comboIds = [...new Set(lines.flatMap((l) => (l.kind === 'COMBO' ? [l.comboId] : [])))];

  // One query after the other: inside a transaction they share a single connection.
  const items = itemIds.length
    ? await tx.menuItem.findMany({
        where: { id: { in: itemIds }, restaurantId },
        include: {
          category: { select: { isActive: true } },
          variants: true,
          modifierGroups: {
            orderBy: { sortOrder: 'asc' },
            include: { modifierGroup: { include: { modifiers: true } } },
          },
        },
      })
    : [];
  const combos = comboIds.length
    ? await tx.combo.findMany({
        where: { id: { in: comboIds }, restaurantId },
        include: { items: { include: { menuItem: true, variant: true } } },
      })
    : [];
  const itemById = new Map(items.map((i) => [i.id, i]));
  const comboById = new Map(combos.map((c) => [c.id, c]));

  return lines.map((line): PricedLine => {
    const note = line.note?.trim() || null;

    if (line.kind === 'COMBO') {
      const combo = comboById.get(line.comboId);
      if (!combo || !combo.isActive) throw notFound('That deal is no longer on the menu', 'GONE');
      const partsReady = combo.items.every(
        (ci) =>
          ci.menuItem.isActive &&
          ci.menuItem.isAvailable &&
          (ci.variantId === null || ci.variant !== null),
      );
      if (!combo.isAvailable || !partsReady)
        throw conflict(`${combo.name} is sold out`, 'SOLD_OUT');
      return {
        kind: 'COMBO',
        menuItemId: null,
        comboId: combo.id,
        variantId: null,
        name: combo.name,
        variantName: null,
        contents: combo.items.map(
          (ci) => `${ci.quantity}× ${ci.menuItem.name}${ci.variant ? ` (${ci.variant.name})` : ''}`,
        ),
        unitPaisa: combo.pricePaisa,
        quantity: line.quantity,
        note,
        taxInclusive: null,
        modifiers: [],
      };
    }

    const item = itemById.get(line.menuItemId);
    if (!item || !item.isActive || !item.category.isActive)
      throw notFound('That dish is no longer on the menu', 'GONE');
    if (!item.isAvailable) throw conflict(`${item.name} is sold out`, 'SOLD_OUT');

    // Size: required when the dish has sizes, not allowed when it has none.
    let variant: (typeof item.variants)[number] | null = null;
    if (item.variants.length) {
      variant = item.variants.find((v) => v.id === line.variantId) ?? null;
      if (!variant) throw badRequest(`Pick a size for ${item.name}`, 'BAD_LINE');
    } else if (line.variantId) {
      throw badRequest(`${item.name} has no sizes`, 'BAD_LINE');
    }

    // Add-ons: each must belong to a group offered with this dish, within the group's limits.
    const picked = new Set(line.modifierIds ?? []);
    const modifiers: PricedLine['modifiers'] = [];
    for (const { modifierGroup: g } of item.modifierGroups) {
      const chosen = g.modifiers
        .filter((m) => picked.has(m.id))
        .sort((a, b) => a.sortOrder - b.sortOrder);
      for (const m of chosen) {
        if (!m.isAvailable) throw conflict(`${m.name} is not available`, 'SOLD_OUT');
        picked.delete(m.id);
        modifiers.push({
          modifierId: m.id,
          groupName: g.name,
          name: m.name,
          pricePaisa: m.pricePaisa,
        });
      }
      if (chosen.length < g.minSelect)
        throw badRequest(`${item.name}: pick ${g.minSelect} from ${g.name}`, 'BAD_LINE');
      if (chosen.length > g.maxSelect)
        throw badRequest(`${item.name}: at most ${g.maxSelect} from ${g.name}`, 'BAD_LINE');
    }
    if (picked.size) throw badRequest(`An add-on does not go with ${item.name}`, 'BAD_LINE');

    return {
      kind: 'ITEM',
      menuItemId: item.id,
      comboId: null,
      variantId: variant?.id ?? null,
      name: item.name,
      variantName: variant?.name ?? null,
      contents: [],
      unitPaisa:
        (variant?.pricePaisa ?? item.pricePaisa) + modifiers.reduce((a, m) => a + m.pricePaisa, 0),
      quantity: line.quantity,
      note,
      taxInclusive: item.taxInclusive,
      modifiers,
    };
  });
}

/** Saves priced lines on an order, with their add-ons. */
export async function insertLines(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  orderId: string,
  userId: string,
  lines: PricedLine[],
) {
  for (const { modifiers, ...line } of lines) {
    await tx.orderItem.create({
      data: {
        ...line,
        restaurantId,
        orderId,
        addedById: userId,
        modifiers: { create: modifiers.map((m) => ({ ...m, restaurantId })) },
      },
    });
  }
}

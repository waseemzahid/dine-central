import {
  UNIT_INFO,
  amountBeforeTax,
  fromBase,
  ingredientSchema,
  marginBp,
  recipeCost,
  recipeSchema,
  sameKind,
  toBase,
  updateIngredientSchema,
  type Unit,
} from '@dine/shared';
import { Router, type Request } from 'express';
import type { Prisma } from '../generated/prisma/client.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { loadSettings } from '../lib/order-shape.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { requireFeature } from '../lib/subscription.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Ingredients, recipes and food cost (Day 23). Owners and managers only: costs and margins
 * are nobody else's business.
 *
 *   GET/POST/PATCH/DELETE /api/inventory/ingredients
 *   GET  /api/inventory/costs              every dish and size: cost, price, margin
 *   GET  /api/inventory/recipes/:dishId    the dish's recipe, one per size
 *   PUT  /api/inventory/recipes/:dishId    replaces the recipe of the dish or of one size
 */
export const inventoryRouter = Router();
inventoryRouter.use(
  requireAuth,
  requirePermission('inventory.manage'),
  requireFeature('inventory'),
);
const param = (req: Request, name: string) => String(req.params[name]);

// ───────────────────────── Ingredients ─────────────────────────

const ingredientFields = { id: true, name: true, unit: true, costPaisa: true } as const;
const fields = { ...ingredientFields, lowStock: true } as const;
/** The warning level is kept in g, ml or pieces and shown in the unit it is bought in. */
const shape = <T extends { unit: Unit; lowStock: Prisma.Decimal | null }>(i: T) => ({
  ...i,
  lowStock: i.lowStock === null ? null : fromBase(Number(i.lowStock), i.unit),
});
const lowBase = (low: number | null | undefined, unit: Unit) =>
  low === undefined ? undefined : low === null ? null : toBase(low, unit);

inventoryRouter.get('/ingredients', async (req, res) => {
  const { restaurantId } = tenant(req);
  const rows = await prisma.ingredient.findMany({
    where: { restaurantId, isActive: true },
    orderBy: { name: 'asc' },
    select: { ...fields, _count: { select: { recipes: true } } },
  });
  res.json(rows.map(({ _count, ...i }) => ({ ...shape(i), usedIn: _count.recipes })));
});

async function nameFree(restaurantId: string, name: string, except?: string) {
  const same = await prisma.ingredient.findFirst({
    where: {
      restaurantId,
      isActive: true,
      name: { equals: name, mode: 'insensitive' },
      id: { not: except },
    },
  });
  if (same) throw conflict(`${same.name} is already on the list`, 'NAME_TAKEN');
}

async function ownIngredient(restaurantId: string, id: string) {
  const row = await prisma.ingredient.findFirst({ where: { id, restaurantId, isActive: true } });
  if (!row) throw notFound('Ingredient not found');
  return row;
}

/** Stock movements or purchases: an ingredient with a past is hidden, never deleted. */
async function hasHistory(id: string) {
  const row = await prisma.ingredient.findUniqueOrThrow({
    where: { id },
    select: { _count: { select: { movements: true, ordered: true, received: true } } },
  });
  return Object.values(row._count).some((n) => n > 0);
}

inventoryRouter.post('/ingredients', async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = ingredientSchema.parse(req.body);
  await nameFree(restaurantId, input.name);
  const row = await prisma.ingredient.create({
    data: { ...input, lowStock: lowBase(input.lowStock, input.unit), restaurantId },
    select: fields,
  });
  res.status(201).json({ ...shape(row), usedIn: 0 });
});

inventoryRouter.patch('/ingredients/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = updateIngredientSchema.parse(req.body);
  const now = await ownIngredient(restaurantId, id);
  if (input.name) await nameFree(restaurantId, input.name, id);
  if (input.unit && !sameKind(input.unit, now.unit)) {
    const used = await prisma.recipeLine.count({ where: { ingredientId: id } });
    if (used)
      throw conflict(
        `${now.name} is measured in ${UNIT_INFO[now.unit].label} in ${used} recipe${used === 1 ? '' : 's'}. Take it out of them first, or add it as a new ingredient.`,
        'UNIT_IN_USE',
      );
    if (await hasHistory(id))
      throw conflict(
        `${now.name} already has stock in ${UNIT_INFO[now.unit].label}. Add it as a new ingredient instead.`,
        'UNIT_IN_USE',
      );
  }
  const unit = input.unit ?? now.unit;
  // "2 kg" is no warning level for something now bought by the piece.
  const lowStock =
    input.lowStock === undefined && !sameKind(unit, now.unit)
      ? null
      : lowBase(input.lowStock, unit);
  const row = await prisma.ingredient.update({
    where: { id },
    data: { ...input, lowStock },
    select: fields,
  });
  res.json(shape(row));
});

inventoryRouter.delete('/ingredients/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const row = await ownIngredient(restaurantId, id);
  const used = await prisma.recipeLine.findMany({
    where: { ingredientId: id },
    distinct: ['menuItemId'],
    select: { menuItem: { select: { name: true } } },
    take: 4,
  });
  if (used.length)
    throw conflict(
      `${row.name} is in the recipe of ${used
        .slice(0, 3)
        .map((u) => u.menuItem.name)
        .join(', ')}${used.length > 3 ? ' and more' : ''}`,
      'IN_USE',
    );
  const coming = await prisma.purchaseLine.findFirst({
    where: { ingredientId: id, order: { status: { in: ['ORDERED', 'PARTIAL'] } } },
    select: { order: { select: { poNo: true } } },
  });
  if (coming) throw conflict(`${row.name} is on purchase order PO-${coming.order.poNo}`, 'IN_USE');
  if (await hasHistory(id))
    await prisma.ingredient.update({ where: { id }, data: { isActive: false } });
  else await prisma.ingredient.delete({ where: { id } });
  res.status(204).end();
});

// ───────────────────────── Recipes ─────────────────────────

const recipeInclude = {
  orderBy: { sortOrder: 'asc' as const },
  include: { ingredient: { select: ingredientFields } },
};

async function ownDish(restaurantId: string, id: string) {
  const dish = await prisma.menuItem.findFirst({
    where: { id, restaurantId, isActive: true },
    include: { variants: { orderBy: { sortOrder: 'asc' } }, recipe: recipeInclude },
  });
  if (!dish) throw notFound('Dish not found');
  return dish;
}
type Dish = Awaited<ReturnType<typeof ownDish>>;

/** A dish without sizes has one "size" without a name. */
const sizesOf = (d: Dish) =>
  d.variants.length
    ? d.variants.map((v) => ({ variantId: v.id, name: v.name, pricePaisa: v.pricePaisa }))
    : [{ variantId: null, name: null, pricePaisa: d.pricePaisa }];

const costOf = (lines: Dish['recipe']) =>
  lines.length
    ? recipeCost(
        lines.map((l) => ({
          baseQuantity: Number(l.quantity),
          unit: l.ingredient.unit,
          costPaisa: l.ingredient.costPaisa,
        })),
      )
    : null;

function recipes(dish: Dish) {
  return {
    id: dish.id,
    name: dish.name,
    sizes: sizesOf(dish).map((s) => {
      const lines = dish.recipe.filter((l) => l.variantId === s.variantId);
      return {
        ...s,
        costPaisa: costOf(lines),
        lines: lines.map((l) => ({
          ingredientId: l.ingredientId,
          name: l.ingredient.name,
          quantity: Number(l.quantity) / UNIT_INFO[l.unit].factor,
          unit: l.unit,
        })),
      };
    }),
  };
}

inventoryRouter.get('/recipes/:id', async (req, res) => {
  res.json(recipes(await ownDish(tenant(req).restaurantId, param(req, 'id'))));
});

inventoryRouter.put('/recipes/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const { variantId, lines } = recipeSchema.parse(req.body);
  const dish = await ownDish(restaurantId, id);
  if (!sizesOf(dish).some((s) => s.variantId === variantId))
    throw badRequest(
      dish.variants.length ? 'Pick which size this recipe is for' : 'This dish has no sizes',
      'BAD_SIZE',
    );
  const ingredients = await prisma.ingredient.findMany({
    where: { restaurantId, isActive: true, id: { in: lines.map((l) => l.ingredientId) } },
  });
  const data = lines.map((l, sortOrder) => {
    const ing = ingredients.find((i) => i.id === l.ingredientId);
    if (!ing) throw notFound('One of the ingredients is no longer on the list', 'GONE');
    if (!sameKind(l.unit, ing.unit))
      throw badRequest(
        `${ing.name} is bought by the ${UNIT_INFO[ing.unit].label}, so it cannot be measured in ${UNIT_INFO[l.unit].label}`,
        'BAD_UNIT',
      );
    const quantity = toBase(l.quantity, l.unit);
    if (quantity <= 0) throw badRequest(`The amount of ${ing.name} is too small`, 'BAD_QUANTITY');
    return {
      restaurantId,
      menuItemId: id,
      variantId,
      ingredientId: ing.id,
      quantity,
      unit: l.unit,
      sortOrder,
    };
  });
  await prisma.$transaction(async (tx) => {
    // Two people saving the same recipe follow each other instead of mixing their lines.
    await tx.$queryRaw`SELECT id FROM menu_items WHERE id = ${id} FOR UPDATE`;
    await tx.recipeLine.deleteMany({
      // A recipe from before the dish had sizes is no longer anyone's: it goes too.
      where: {
        menuItemId: id,
        OR: [{ variantId }, ...(dish.variants.length ? [{ variantId: null }] : [])],
      },
    });
    await tx.recipeLine.createMany({ data });
  });
  res.json(recipes(await ownDish(restaurantId, id)));
});

// ───────────────────────── Food cost and margin ─────────────────────────

/** Every dish and size, and every deal: what it costs to make and what is left of the price. */
inventoryRouter.get('/costs', async (req, res) => {
  const { restaurantId } = tenant(req);
  const [dishes, combos, settings] = await Promise.all([
    prisma.menuItem.findMany({
      where: { restaurantId, isActive: true, category: { isActive: true } },
      orderBy: [{ category: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { name: 'asc' }],
      include: {
        category: { select: { name: true } },
        variants: { orderBy: { sortOrder: 'asc' } },
        recipe: recipeInclude,
      },
    }),
    prisma.combo.findMany({
      where: { restaurantId, isActive: true },
      orderBy: { name: 'asc' },
      include: { items: true },
    }),
    loadSettings(restaurantId),
  ]);
  // The tax in a price is not the restaurant's money, so margins are worked out without it.
  const row = (price: number, inclusive: boolean | null, costPaisa: number | null) => {
    const netPaisa =
      (inclusive ?? settings.pricesIncludeTax) ? amountBeforeTax(price, settings.taxRateBp) : price;
    return {
      pricePaisa: price,
      netPaisa,
      costPaisa,
      marginBp: costPaisa === null ? null : marginBp(netPaisa, costPaisa),
    };
  };

  const list = dishes.map((d) => ({
    id: d.id,
    name: d.name,
    category: d.category.name,
    sizes: sizesOf(d).map((s) => ({
      variantId: s.variantId,
      name: s.name,
      ...row(
        s.pricePaisa,
        d.taxInclusive,
        costOf(d.recipe.filter((l) => l.variantId === s.variantId)),
      ),
    })),
  }));
  const costs = new Map(
    list.flatMap((d) => d.sizes.map((s) => [`${d.id}|${s.variantId ?? ''}`, s.costPaisa] as const)),
  );
  res.json({
    dishes: list,
    combos: combos.map((c) => {
      const parts = c.items.map((i) => ({
        quantity: i.quantity,
        cost: costs.get(`${i.menuItemId}|${i.variantId ?? ''}`) ?? null,
      }));
      const known = parts.length > 0 && parts.every((p) => p.cost !== null);
      return {
        id: c.id,
        name: c.name,
        ...row(
          c.pricePaisa,
          null,
          known ? parts.reduce((a, p) => a + p.cost! * p.quantity, 0) : null,
        ),
      };
    }),
  });
});

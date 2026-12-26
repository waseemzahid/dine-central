import { MAX_LOCATIONS, type Role } from '@dine/shared';
import { conflict, forbidden, notFound } from './errors.js';
import { prisma, type Prisma } from './prisma.js';
import { randomSuffix, slugify } from './slug.js';

/**
 * Multi-location (Premium). A second or third location is its own restaurant (menu, tables,
 * staff, stock) whose parentId points at the first one. The first location's owner signs in
 * once and switches between them; the first location's plan covers them all.
 */

/** The first location of a group: the one whose plan and owner count. */
export async function rootOf(restaurantId: string, tx: Prisma.TransactionClient = prisma) {
  const r = await tx.restaurant.findUnique({
    where: { id: restaurantId },
    select: { id: true, parentId: true },
  });
  if (!r) throw notFound('Restaurant not found');
  return r.parentId ?? r.id;
}

/** Every location of the group, the first one first. */
export async function locationsOf(rootId: string) {
  return prisma.restaurant.findMany({
    where: { OR: [{ id: rootId }, { parentId: rootId }] },
    orderBy: [{ parentId: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }],
    select: { id: true, name: true, slug: true, city: true, address: true, parentId: true },
  });
}

/**
 * Whether this user may work in that location: their own restaurant always, and for the owner
 * of a first location, every location of its group.
 */
export async function mayOpen(
  user: { restaurantId: string; role: Role },
  targetId: string,
): Promise<boolean> {
  if (targetId === user.restaurantId) return true;
  if (user.role !== 'OWNER') return false;
  const target = await prisma.restaurant.findUnique({
    where: { id: targetId },
    select: { parentId: true },
  });
  return target?.parentId === user.restaurantId;
}

export async function assertMayOpen(user: { restaurantId: string; role: Role }, targetId: string) {
  if (!(await mayOpen(user, targetId)))
    throw forbidden('You do not have access to that location', 'LOCATION_FORBIDDEN');
}

// Copied rows keep everything but their own id, tenant and timestamps.
type Own = 'id' | 'restaurantId' | 'createdAt' | 'updatedAt';
function strip<T extends { id: string; restaurantId: string }>(r: T): Omit<T, Own> {
  const copy: Record<string, unknown> = { ...r };
  for (const k of ['id', 'restaurantId', 'createdAt', 'updatedAt']) delete copy[k];
  return copy as Omit<T, Own>;
}

/**
 * Opens another location for the group: same settings as the first one (currency, tax,
 * payment methods, receipts, loyalty), and if asked, a copy of its menu. Tables, staff and
 * stock start empty: every location sets up its own floor and team.
 */
export async function addLocation(input: {
  rootId: string;
  name: string;
  city?: string | null;
  address?: string | null;
  phone?: string | null;
  copyMenu: boolean;
}) {
  const root = await prisma.restaurant.findUniqueOrThrow({
    where: { id: input.rootId },
    include: { settings: true, _count: { select: { locations: true } } },
  });
  if (root.parentId) throw conflict('Add locations from the first location', 'NOT_FIRST_LOCATION');
  if (root._count.locations + 1 >= MAX_LOCATIONS)
    throw conflict(`A group can have up to ${MAX_LOCATIONS} locations`, 'LOCATION_LIMIT');

  let slug = slugify(input.name);
  if (await prisma.restaurant.findUnique({ where: { slug } })) slug = `${slug}-${randomSuffix()}`;

  return prisma.$transaction(
    async (tx) => {
      const settings = root.settings
        ? (() => {
            const {
              id: _i,
              restaurantId: _r,
              updatedAt: _u,
              jobsCheckedAt: _j,
              sweptOn: _s,
              ...rest
            } = root.settings;
            return rest;
          })()
        : {};
      const loc = await tx.restaurant.create({
        data: {
          name: input.name,
          slug,
          parentId: root.id,
          businessType: root.businessType,
          country: root.country,
          city: input.city || root.city,
          address: input.address || null,
          phone: input.phone || root.phone,
          email: root.email,
          logoUrl: root.logoUrl,
          onboardedAt: new Date(),
          settings: { create: settings },
        },
      });
      if (input.copyMenu) await copyMenu(tx, root.id, loc.id);
      return loc;
    },
    { timeout: 60_000 },
  );
}

/** Categories, dishes, sizes, tags, add-ons and combos, with every link pointing at the copies. */
async function copyMenu(tx: Prisma.TransactionClient, from: string, to: string) {
  const where = { restaurantId: from };
  const [cats, items, variants, tags, groups, mods, links, combos, comboItems] = await Promise.all([
    tx.category.findMany({ where: { ...where, isActive: true } }),
    tx.menuItem.findMany({ where: { ...where, isActive: true } }),
    tx.itemVariant.findMany({ where }),
    tx.itemTag.findMany({ where }),
    tx.modifierGroup.findMany({ where }),
    tx.modifier.findMany({ where }),
    tx.menuItemModifierGroup.findMany({ where }),
    tx.combo.findMany({ where: { ...where, isActive: true } }),
    tx.comboItem.findMany({ where }),
  ]);
  const ids = new Map<string, string>();
  const fresh = (old: string) => {
    const id = crypto.randomUUID();
    ids.set(old, id);
    return id;
  };
  const json = (v: Prisma.JsonValue) => (v ?? undefined) as Prisma.InputJsonValue | undefined;
  const map = (old: string | null) => (old ? (ids.get(old) ?? null) : null);

  await tx.category.createMany({
    data: cats.map((c) => ({
      ...strip(c),
      translations: json(c.translations),
      id: fresh(c.id),
      restaurantId: to,
    })),
  });
  const keptItems = items.filter((i) => ids.has(i.categoryId));
  await tx.menuItem.createMany({
    data: keptItems.map((i) => ({
      ...strip(i),
      translations: json(i.translations),
      id: fresh(i.id),
      restaurantId: to,
      categoryId: map(i.categoryId)!,
      isAvailable: true,
    })),
  });
  await tx.itemVariant.createMany({
    data: variants
      .filter((v) => ids.has(v.menuItemId))
      .map((v) => ({
        ...strip(v),
        id: fresh(v.id),
        restaurantId: to,
        menuItemId: map(v.menuItemId)!,
      })),
  });
  await tx.itemTag.createMany({
    data: tags
      .filter((t) => ids.has(t.menuItemId))
      .map((t) => ({ ...strip(t), restaurantId: to, menuItemId: map(t.menuItemId)! })),
  });
  await tx.modifierGroup.createMany({
    data: groups.map((g) => ({ ...strip(g), id: fresh(g.id), restaurantId: to })),
  });
  await tx.modifier.createMany({
    data: mods
      .filter((m) => ids.has(m.groupId))
      .map((m) => ({ ...strip(m), id: fresh(m.id), restaurantId: to, groupId: map(m.groupId)! })),
  });
  await tx.menuItemModifierGroup.createMany({
    data: links
      .filter((l) => ids.has(l.menuItemId) && ids.has(l.modifierGroupId))
      .map((l) => ({
        ...strip(l),
        restaurantId: to,
        menuItemId: map(l.menuItemId)!,
        modifierGroupId: map(l.modifierGroupId)!,
      })),
  });
  await tx.combo.createMany({
    data: combos.map((c) => ({ ...strip(c), id: fresh(c.id), restaurantId: to })),
  });
  await tx.comboItem.createMany({
    data: comboItems
      .filter((ci) => ids.has(ci.comboId) && ids.has(ci.menuItemId))
      .map((ci) => ({
        ...strip(ci),
        restaurantId: to,
        comboId: map(ci.comboId)!,
        menuItemId: map(ci.menuItemId)!,
        variantId: map(ci.variantId),
      })),
  });
}

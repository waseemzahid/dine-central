/**
 * List or delete restaurants in whichever database DATABASE_URL points at.
 *
 *   npm run restaurants -w server                          list every restaurant
 *   npm run restaurants -w server -- --delete a,b --yes    delete restaurants by slug
 *   npm run restaurants -w server -- --delete all --yes    delete every restaurant
 *
 * Deleting a restaurant removes everything it owns (staff, menu, orders, guests, stock).
 * Without --yes it only shows what would be deleted. Plans and platform settings stay.
 * Afterwards `npm run seed -w server` creates the UK sample restaurant "Demo Kitchen".
 */
import { prisma } from '../src/lib/prisma.js';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : (args[i + 1] ?? '');
};
const toDelete = flag('--delete');
const confirmed = args.includes('--yes');

async function main() {
  const host = (process.env.DATABASE_URL ?? '').replace(/^.*@/, '').replace(/[/?].*$/, '');
  console.log(`Database: ${host || '(not set)'}\n`);

  const all = await prisma.restaurant.findMany({
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      slug: true,
      name: true,
      city: true,
      createdAt: true,
      settings: { select: { currencySymbol: true } },
      users: { where: { role: 'OWNER' }, select: { email: true }, take: 1 },
      _count: { select: { orders: true } },
    },
  });

  const rows = all.map((r) => ({
    slug: r.slug,
    name: r.name,
    city: r.city ?? '',
    currency: r.settings?.currencySymbol ?? '',
    orders: r._count.orders,
    owner: r.users[0]?.email ?? '',
    created: r.createdAt.toISOString().slice(0, 10),
  }));
  if (!rows.length) console.log('No restaurants.');
  else console.table(rows);

  if (toDelete === undefined) return;
  const slugs =
    toDelete === 'all'
      ? all.map((r) => r.slug)
      : toDelete
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
  const unknown = slugs.filter((s) => !all.some((r) => r.slug === s));
  if (unknown.length)
    throw new Error(`No restaurant with slug: ${unknown.join(', ')}. Nothing deleted.`);
  if (!slugs.length)
    throw new Error('Name the restaurants to delete: --delete slug1,slug2 (or --delete all).');

  console.log(`\nTo delete (${slugs.length}): ${slugs.join(', ')}`);
  if (!confirmed) {
    console.log('Nothing deleted. Add --yes to delete them.');
    return;
  }
  const { count } = await prisma.restaurant.deleteMany({ where: { slug: { in: slugs } } });
  console.log(`Deleted ${count} restaurant(s) and everything they owned.`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

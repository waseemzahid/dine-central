import { prisma } from './prisma.js';

/**
 * Cash riders are carrying (Day 22): collected at the door and not handed in yet. It is a
 * payment on the guest's bill, but it has no shift until it reaches the drawer.
 *
 * `at` looks back: a closed shift keeps showing what was out when it closed, even after the
 * rider has settled into the next one.
 */
export async function riderCash(restaurantId: string, at?: Date) {
  const rows = await prisma.payment.groupBy({
    by: ['riderId'],
    where: {
      restaurantId,
      riderId: { not: null },
      ...(at && { createdAt: { lte: at } }),
      OR: [{ settledAt: null }, ...(at ? [{ settledAt: { gt: at } }] : [])],
    },
    _sum: { amount: true },
    _count: { _all: true },
  });
  const names = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: rows.map((r) => r.riderId!) } },
        select: { id: true, name: true },
      })
    ).map((u) => [u.id, u.name]),
  );
  return rows
    .map((r) => ({
      riderId: r.riderId!,
      name: names.get(r.riderId!) ?? 'Rider',
      held: r._sum.amount ?? 0,
      orders: r._count._all,
    }))
    .sort((a, b) => b.held - a.held);
}

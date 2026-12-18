import { guestPhone, guestTags, type GuestSource } from '@dine/shared';
import { Prisma } from '../generated/prisma/client.js';
import { loadKot } from './order-shape.js';
import { prisma } from './prisma.js';
import { broadcast } from './realtime.js';

type Tx = Prisma.TransactionClient;

/**
 * The guest behind a phone number, created the first time it is used (Day 20). A name that is
 * already on the profile is never replaced: a family member ordering on the same number, or a
 * typo at the till, should not rename a regular. Returns null without a full number.
 */
export async function linkGuest(
  tx: Tx,
  restaurantId: string,
  who: {
    phone?: string | null;
    name?: string | null;
    address?: string | null;
    source: GuestSource;
  },
): Promise<string | null> {
  const phone = guestPhone(who.phone);
  if (!phone) return null;
  // One atomic upsert: two tills using a new number at the same moment share one profile.
  const [guest] = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO guests (id, restaurant_id, phone, name, source)
    VALUES (gen_random_uuid()::text, ${restaurantId}, ${phone}, ${who.name?.trim() || null},
            ${who.source}::"GuestSource")
    ON CONFLICT (restaurant_id, phone) DO UPDATE SET name = COALESCE(guests.name, EXCLUDED.name)
    RETURNING id`;
  const address = who.address?.trim();
  if (address) await rememberAddress(tx, restaurantId, guest.id, address);
  return guest.id;
}

/** Adds an address to the guest's address book, or moves it to the top if it is there. */
async function rememberAddress(tx: Tx, restaurantId: string, guestId: string, address: string) {
  const known = await tx.guestAddress.findFirst({
    where: { guestId, address: { equals: address, mode: 'insensitive' } },
    select: { id: true },
  });
  if (known)
    await tx.guestAddress.update({ where: { id: known.id }, data: { lastUsedAt: new Date() } });
  else await tx.guestAddress.create({ data: { restaurantId, guestId, address } });
}

export interface GuestStats {
  visits: number;
  lastVisitAt: Date | null;
  /** Money received from them, refunds taken off. */
  spentPaisa: number;
}

/** One row per guest: paid orders count as visits. */
export const guestStatsSql = (restaurantId: string) => Prisma.sql`
  SELECT o.guest_id, COUNT(*)::int AS visits, MAX(o.created_at) AS last_visit,
         COALESCE(SUM(m.net), 0)::float8 AS spent
  FROM orders o
  LEFT JOIN LATERAL (
    SELECT SUM(CASE WHEN p.kind = 'REFUND' THEN -p.amount ELSE p.amount END) AS net
    FROM payments p JOIN invoices i ON i.id = p.invoice_id
    WHERE i.order_id = o.id
  ) m ON true
  WHERE o.restaurant_id = ${restaurantId} AND o.status = 'PAID' AND o.guest_id IS NOT NULL
  GROUP BY o.guest_id`;

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

export const guestInclude = {
  addresses: { orderBy: { lastUsedAt: 'desc' }, take: 20 },
} satisfies Prisma.GuestInclude;
type GuestRow = Prisma.GuestGetPayload<{ include: typeof guestInclude }>;

export function serializeGuest(g: GuestRow, stats: GuestStats | undefined) {
  const s = stats ?? { visits: 0, lastVisitAt: null, spentPaisa: 0 };
  return {
    id: g.id,
    phone: g.phone,
    name: g.name,
    birthday: day(g.birthday),
    anniversary: day(g.anniversary),
    source: g.source,
    allergies: g.allergies,
    seatingPreference: g.seatingPreference,
    notes: g.notes,
    isVip: g.isVip,
    tags: guestTags({ isVip: g.isVip, ...s }),
    /** Loyalty (Day 31): null until they join. The tier follows lifetime points. */
    loyalty: g.loyaltyJoinedAt
      ? { joinedAt: g.loyaltyJoinedAt, points: g.points, lifetimePoints: g.lifetimePoints }
      : null,
    marketingOptOut: g.marketingOptOut,
    ...s,
    addresses: g.addresses.map((a) => ({ id: a.id, label: a.label, address: a.address })),
    createdAt: g.createdAt,
  };
}
export type GuestView = ReturnType<typeof serializeGuest>;

/** Loads guests with their visit numbers, in the order of `ids`. */
export async function loadGuests(restaurantId: string, ids: string[]): Promise<GuestView[]> {
  if (ids.length === 0) return [];
  const [rows, stats] = await Promise.all([
    prisma.guest.findMany({ where: { id: { in: ids }, restaurantId }, include: guestInclude }),
    prisma.$queryRaw<{ guest_id: string; visits: number; last_visit: Date; spent: number }[]>`
      SELECT * FROM (${guestStatsSql(restaurantId)}) s
      WHERE s.guest_id IN (${Prisma.join(ids)})`,
  ]);
  const statOf = new Map(
    stats.map((s) => [
      s.guest_id,
      { visits: s.visits, lastVisitAt: s.last_visit, spentPaisa: s.spent },
    ]),
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    return r ? [serializeGuest(r, statOf.get(id))] : [];
  });
}

/** Tickets of an order the kitchen is still working on. */
export async function activeKots(orderIds: string[]) {
  const kots = await prisma.kot.findMany({
    where: { orderId: { in: orderIds }, status: { in: ['NEW', 'PREPARING', 'READY'] } },
    select: { id: true },
  });
  return kots.map((k) => k.id);
}

/**
 * A profile changed. If the guest has an order open right now, its tills and the kitchen's
 * tickets are told at once: an allergy noted late still reaches the cook.
 */
export async function announceGuest(restaurantId: string, guestId: string) {
  await broadcast(restaurantId, 'guest:changed', { id: guestId });
  const open = await prisma.order.findMany({
    where: { guestId, restaurantId, status: { in: ['OPEN', 'HELD', 'BILLED'] } },
    select: { id: true, orderNo: true, tableId: true, status: true },
  });
  for (const o of open)
    await broadcast(restaurantId, 'order:changed', {
      orderId: o.id,
      orderNo: o.orderNo,
      tableId: o.tableId,
      status: o.status,
    });
  for (const id of await activeKots(open.map((o) => o.id))) {
    const kot = await loadKot(restaurantId, id);
    if (kot) await broadcast(restaurantId, 'kot:changed', kot);
  }
}

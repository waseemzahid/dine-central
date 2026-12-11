import {
  AT_RISK_DAYS,
  GUEST_TAGS,
  ORDER_ROLES,
  REGULAR_VISITS,
  createGuestSchema,
  guestAddressSchema,
  guestPhone,
  normalizePhone,
  updateGuestSchema,
  type GuestTag,
  type Role,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { announceGuest, guestStatsSql, loadGuests } from '../lib/guests.js';
import { orderInclude, loadSettings, serializeOrder } from '../lib/order-shape.js';
import { prisma } from '../lib/prisma.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Guest profiles (Day 20). Profiles appear by themselves when a phone number is used on an
 * order or a booking (lib/guests.ts); here they are looked up, filled in and read back with
 * their full history. Everyone who takes orders can read them and note an allergy.
 */
export const guestRouter = Router();
guestRouter.use(requireAuth, requireRole(...ORDER_ROLES));
const param = (req: Request, name: string) => String(req.params[name]);
const PAGE = 50;

/** Spaces and dashes in a typed number do not matter; a name is matched as typed. */
function matches(q: string) {
  const digits = /^[+\d][\d\s-]*$/.test(q) ? normalizePhone(q) : null;
  return digits
    ? Prisma.sql`g.phone LIKE ${`%${digits}%`}`
    : Prisma.sql`(g.name ILIKE ${`%${q}%`} OR g.allergies ILIKE ${`%${q}%`} OR g.notes ILIKE ${`%${q}%`})`;
}
// Times are stored in UTC without a zone, so "now" must be read the same way.
const away = Prisma.sql`(s.last_visit < (now() AT TIME ZONE 'UTC') - make_interval(days => ${AT_RISK_DAYS}::int))`;
const TAG_SQL: Record<GuestTag, Prisma.Sql> = {
  VIP: Prisma.sql`g.is_vip`,
  AT_RISK: away,
  REGULAR: Prisma.sql`(s.visits >= ${REGULAR_VISITS} AND NOT ${away})`,
  NEW: Prisma.sql`(COALESCE(s.visits, 0) < ${REGULAR_VISITS} AND NOT COALESCE(${away}, false))`,
};

/** The guest book: ?q=&tag=VIP|REGULAR|NEW|AT_RISK&page=1. Most recent visit first. */
guestRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { q, tag, page } = z
    .object({
      q: z.string().trim().max(80).default(''),
      tag: z.enum(GUEST_TAGS).optional(),
      page: z.coerce.number().int().min(1).max(10_000).default(1),
    })
    .parse(req.query);
  const rows = await prisma.$queryRaw<{ id: string; total: number }[]>`
    SELECT g.id, COUNT(*) OVER ()::int AS total
    FROM guests g LEFT JOIN (${guestStatsSql(restaurantId)}) s ON s.guest_id = g.id
    WHERE g.restaurant_id = ${restaurantId}
      AND ${q ? matches(q) : Prisma.sql`true`}
      AND ${tag ? TAG_SQL[tag] : Prisma.sql`true`}
    ORDER BY s.last_visit DESC NULLS LAST, g.created_at DESC, g.id
    LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`;
  res.json({
    total: rows[0]?.total ?? 0,
    page,
    pages: Math.max(1, Math.ceil((rows[0]?.total ?? 0) / PAGE)),
    guests: await loadGuests(
      restaurantId,
      rows.map((r) => r.id),
    ),
  });
});

/**
 * For the till while a number (or name) is being typed: the exact guest when the number is
 * complete, and a few suggestions until then.
 */
guestRouter.get('/lookup', async (req, res) => {
  const { restaurantId } = tenant(req);
  const q = String(req.query.q ?? '').trim();
  const phone = guestPhone(q);
  const exact = phone
    ? await prisma.guest.findUnique({
        where: { restaurantId_phone: { restaurantId, phone } },
        select: { id: true },
      })
    : null;
  const similar =
    !exact && q.length >= 3
      ? await prisma.$queryRaw<{ id: string }[]>`
          SELECT g.id FROM guests g WHERE g.restaurant_id = ${restaurantId} AND ${matches(q)}
          ORDER BY g.updated_at DESC LIMIT 5`
      : [];
  res.json({
    guest: exact ? (await loadGuests(restaurantId, [exact.id]))[0] : null,
    suggestions: await loadGuests(
      restaurantId,
      similar.map((r) => r.id),
    ),
  });
});

const taken = (err: unknown): never => {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
    throw conflict('Another guest already has this phone number', 'PHONE_TAKEN');
  throw err;
};

/** Turns the checked input into columns. Only an owner or manager hands out VIP. */
function columns(input: z.output<typeof updateGuestSchema>, role: Role) {
  if (input.isVip !== undefined && role !== 'OWNER' && role !== 'MANAGER')
    throw forbidden('Only an owner or manager can mark a guest as VIP');
  const date = (d: string | null | undefined) =>
    d === undefined ? undefined : d ? new Date(`${d}T00:00:00Z`) : null;
  // An emptied box means "nothing", not an empty allergy.
  const text = (t: string | null | undefined) => (t === undefined ? undefined : t || null);
  return {
    phone: input.phone === undefined ? undefined : guestPhone(input.phone)!,
    name: text(input.name),
    birthday: date(input.birthday),
    anniversary: date(input.anniversary),
    source: input.source,
    allergies: text(input.allergies),
    seatingPreference: text(input.seatingPreference),
    notes: text(input.notes),
    isVip: input.isVip,
  };
}

guestRouter.post('/', async (req, res) => {
  const { restaurantId, role } = tenant(req);
  const input = createGuestSchema.parse(req.body);
  const guest = await prisma.guest
    .create({ data: { ...columns(input, role), phone: guestPhone(input.phone)!, restaurantId } })
    .catch(taken);
  await announceGuest(restaurantId, guest.id);
  res.status(201).json((await loadGuests(restaurantId, [guest.id]))[0]);
});

/** A profile with everything they ever ordered and booked, newest first. */
guestRouter.get('/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const [guest] = await loadGuests(restaurantId, [id]);
  if (!guest) throw notFound('Guest not found');
  const [orders, reservations, settings, favourites] = await Promise.all([
    prisma.order.findMany({
      where: { guestId: id, restaurantId },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: orderInclude,
    }),
    prisma.reservation.findMany({
      where: { guestId: id, restaurantId },
      orderBy: { startsAt: 'desc' },
      take: 100,
      include: { table: { select: { label: true } } },
    }),
    loadSettings(restaurantId),
    prisma.orderItem.groupBy({
      by: ['name'],
      where: { restaurantId, status: { not: 'VOIDED' }, order: { guestId: id, status: 'PAID' } },
      _sum: { quantity: true },
      orderBy: { _sum: { quantity: 'desc' } },
      take: 3,
    }),
  ]);
  res.json({
    ...guest,
    favourites: favourites.map((f) => ({ name: f.name, quantity: f._sum.quantity ?? 0 })),
    orders: orders.map((row) => {
      const o = serializeOrder(row, settings);
      return {
        id: o.id,
        orderNo: o.orderNo,
        type: o.type,
        status: o.status,
        table: o.table?.label ?? null,
        createdAt: o.createdAt,
        items: o.items
          .filter((i) => i.status !== 'VOIDED')
          .map((i) => `${i.quantity}× ${i.name}${i.variantName ? ` (${i.variantName})` : ''}`),
        // What was billed, not today's tax rate on old food.
        total: o.bill?.total ?? o.totals.total,
        bill: o.bill?.number ?? null,
      };
    }),
    reservations: reservations.map((r) => ({
      id: r.id,
      startsAt: r.startsAt,
      partySize: r.partySize,
      status: r.status,
      table: r.table?.label ?? null,
    })),
  });
});

guestRouter.patch('/:id', async (req, res) => {
  const { restaurantId, role } = tenant(req);
  const id = param(req, 'id');
  const input = updateGuestSchema.parse(req.body);
  const { count } = await prisma.guest
    .updateMany({ where: { id, restaurantId }, data: columns(input, role) })
    .catch(taken);
  if (!count) throw notFound('Guest not found');
  await announceGuest(restaurantId, id);
  res.json((await loadGuests(restaurantId, [id]))[0]);
});

// ───────────────────────── Address book ─────────────────────────

guestRouter.post('/:id/addresses', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = guestAddressSchema.parse(req.body);
  if (!(await prisma.guest.count({ where: { id, restaurantId } })))
    throw notFound('Guest not found');
  await prisma.guestAddress.create({ data: { ...input, guestId: id, restaurantId } });
  res.status(201).json((await loadGuests(restaurantId, [id]))[0]);
});

guestRouter.delete('/:id/addresses/:addressId', async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const { count } = await prisma.guestAddress.deleteMany({
    where: { id: param(req, 'addressId'), guestId: id, restaurantId },
  });
  if (!count) throw notFound('Address not found');
  res.json((await loadGuests(restaurantId, [id]))[0]);
});

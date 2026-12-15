import bcrypt from 'bcryptjs';
import { Router, type Request } from 'express';
import {
  PASSWORD_ROLES,
  PERMISSIONS,
  ROLES,
  addDays,
  copyRosterSchema,
  createStaffSchema,
  isoDateSchema,
  managerPinSchema,
  minToTime,
  permissionChangeSchema,
  roleCan,
  rosterShiftSchema,
  updateStaffSchema,
  type Role,
} from '@dine/shared';
import { audit } from '../lib/audit.js';
import { timezoneOf, today } from '../lib/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { requirePermission } from '../lib/permissions.js';
import { Prisma, prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { riderCash } from '../lib/riders.js';
import { hashPin } from '../lib/tokens.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Staff (Day 26).
 *
 *   GET/POST/PATCH /api/staff              profiles: role, contact, PIN or password, status
 *   PUT  /api/staff/me/pin                 an owner's or manager's own approval PIN
 *   GET/PUT /api/staff/permissions         the matrix; only the owner changes it
 *   GET/POST/PUT/DELETE /api/staff/roster  a week of planned shifts; /roster/copy repeats one
 *
 * Only the owner touches managers; nobody touches the owner.
 */
export const staffRouter = Router();
staffRouter.use(requireAuth);
const manage = requirePermission('staff.manage');
const param = (req: Request, name: string) => String(req.params[name]);
const title = (role: string) => role[0] + role.slice(1).toLowerCase();

const publicFields = {
  id: true,
  name: true,
  role: true,
  email: true,
  phone: true,
  status: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

/** The PIN and the email must be nobody else's; says which one is taken. */
function takenError(err: unknown) {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return err;
  const email = JSON.stringify(err.meta ?? '').includes('email');
  return conflict(
    email ? 'This email is already in use' : 'Another staff member already uses this PIN',
    email ? 'EMAIL_TAKEN' : 'PIN_TAKEN',
  );
}

staffRouter.get('/', manage, async (req, res) => {
  const { restaurantId } = tenant(req);
  const staff = await prisma.user.findMany({
    where: { restaurantId },
    select: { ...publicFields, pinHash: true, passwordHash: true },
    orderBy: [{ status: 'asc' }, { role: 'asc' }, { name: 'asc' }],
  });
  // Never send the hashes; only whether they are set.
  res.json(
    staff.map(({ pinHash, passwordHash, ...s }) => ({
      ...s,
      hasPin: Boolean(pinHash),
      hasPassword: Boolean(passwordHash),
    })),
  );
});

staffRouter.post('/', manage, async (req, res) => {
  const { restaurantId, role, userId } = tenant(req);
  const input = createStaffSchema.parse(req.body);
  if (input.role === 'MANAGER') {
    if (role !== 'OWNER') throw forbidden('Only the owner can add managers');
    if (!input.email || !input.password)
      throw badRequest('A manager signs in with an email and a password', 'NEEDS_PASSWORD');
  }
  const passwordHash = input.password ? await bcrypt.hash(input.password, 12) : undefined;

  try {
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          restaurantId,
          name: input.name,
          role: input.role,
          phone: input.phone,
          email: input.email,
          passwordHash,
          pinHash: input.pin ? hashPin(restaurantId, input.pin) : undefined,
        },
        select: publicFields,
      });
      await audit(tx, restaurantId, {
        action: 'STAFF',
        byId: userId,
        summary: `${created.name} added as ${title(created.role)}`,
      });
      return created;
    });
    await broadcast(restaurantId, 'staff:changed', {});
    res.status(201).json(user);
  } catch (err) {
    throw takenError(err);
  }
});

/**
 * An owner's or manager's own approval PIN (Day 11). It approves discounts, reopened bills and
 * refunds on a till; it does not sign anyone in. The password is asked again to set it.
 */
staffRouter.put('/me/pin', requireRole(...PASSWORD_ROLES), async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = managerPinSchema.parse(req.body);
  const me = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (!me.passwordHash || !(await bcrypt.compare(input.password, me.passwordHash)))
    throw forbidden('That password is not right', 'BAD_PASSWORD');
  try {
    await prisma.user.update({
      where: { id: userId },
      data: { pinHash: hashPin(restaurantId, input.pin) },
    });
  } catch (err) {
    throw takenError(err);
  }
  res.json({ hasPin: true });
});

// ───────────────────────── Permission matrix ─────────────────────────

const EDITABLE = ROLES.filter((r) => r !== 'OWNER');

async function matrix(restaurantId: string) {
  const rules = await prisma.rolePermission.findMany({ where: { restaurantId } });
  return PERMISSIONS.map((p) => ({
    ...p,
    allowed: EDITABLE.filter((r) => roleCan(r, p.key, rules)),
  }));
}

staffRouter.get('/permissions', manage, async (req, res) => {
  res.json(await matrix(tenant(req).restaurantId));
});

staffRouter.put('/permissions', requireRole('OWNER'), async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const { role, permission, allowed } = permissionChangeSchema.parse(req.body);
  const p = PERMISSIONS.find((x) => x.key === permission)!;
  if (!(p.roles as readonly Role[]).includes(role))
    throw badRequest(`${title(role)}s never do this`, 'NOT_FOR_ROLE');
  await prisma.$transaction(async (tx) => {
    const key = { restaurantId_role_permission: { restaurantId, role, permission } };
    const rule = await tx.rolePermission.findUnique({ where: key });
    if (roleCan(role, permission, rule ? [rule] : []) === allowed) return; // already so
    await tx.rolePermission.upsert({
      where: key,
      create: { restaurantId, role, permission, allowed },
      update: { allowed },
    });
    await audit(tx, restaurantId, {
      action: 'PERMISSION',
      byId: userId,
      summary: `${title(role)}s ${allowed ? 'may now' : 'may no longer'}: ${p.label}`,
    });
  });
  // Every till asks again what it may show.
  await broadcast(restaurantId, 'staff:changed', {});
  res.json(await matrix(restaurantId));
});

// ───────────────────────── Roster ─────────────────────────

const shiftShape = {
  id: true,
  userId: true,
  date: true,
  startMin: true,
  endMin: true,
  note: true,
} as const;
type Plan = { userId: string; date: string; startMin: number; endMin: number };

/** Seven days from ?from=, whoever is working plus everyone who could be. */
staffRouter.get('/roster', manage, async (req, res) => {
  const { restaurantId } = tenant(req);
  const from = isoDateSchema.parse(req.query.from);
  const shifts = await prisma.rosterShift.findMany({
    where: { restaurantId, date: { gte: from, lte: addDays(from, 6) } },
    orderBy: [{ date: 'asc' }, { startMin: 'asc' }],
    select: shiftShape,
  });
  const people = await prisma.user.findMany({
    where: {
      restaurantId,
      OR: [
        { status: 'ACTIVE', role: { not: 'OWNER' } },
        { id: { in: shifts.map((s) => s.userId) } },
      ],
    },
    orderBy: [{ role: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true, role: true, phone: true },
  });
  res.json({ from, people, shifts });
});

/** The person must work here, and nobody is planned in two places at once. */
async function checkShift(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  s: Plan,
  except?: string,
) {
  // Two people planning the same person take turns, so the overlap check is never out of date.
  const rows = await tx.$queryRaw<{ name: string; status: string }[]>`
    SELECT name, status::text AS status FROM users
    WHERE id = ${s.userId} AND restaurant_id = ${restaurantId} FOR UPDATE`;
  if (!rows[0]) throw notFound('That person does not work here');
  if (rows[0].status !== 'ACTIVE')
    throw conflict(`${rows[0].name} no longer works here`, 'INACTIVE');
  const near = await tx.rosterShift.findMany({
    where: {
      userId: s.userId,
      date: { in: [addDays(s.date, -1), s.date, addDays(s.date, 1)] },
      id: { not: except },
    },
  });
  const shift = (d: string) => (d < s.date ? -1440 : d > s.date ? 1440 : 0);
  const clash = near.find(
    (n) => n.startMin + shift(n.date) < s.endMin && n.endMin + shift(n.date) > s.startMin,
  );
  if (clash)
    throw conflict(
      `${rows[0].name} already works ${minToTime(clash.startMin)} to ${minToTime(clash.endMin)}`,
      'SHIFT_OVERLAP',
    );
}

staffRouter.post('/roster', manage, async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = rosterShiftSchema.parse(req.body);
  const shift = await prisma.$transaction(async (tx) => {
    await checkShift(tx, restaurantId, input);
    return tx.rosterShift.create({
      data: { ...input, note: input.note || null, restaurantId },
      select: shiftShape,
    });
  });
  res.status(201).json(shift);
});

/** Repeats the week of `from` in the week of `to`, leaving days that are already planned. */
staffRouter.post('/roster/copy', manage, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { from, to } = copyRosterSchema.parse(req.body);
  const week = await prisma.rosterShift.findMany({
    where: {
      restaurantId,
      date: { gte: from, lte: addDays(from, 6) },
      user: { status: 'ACTIVE' },
    },
  });
  if (!week.length) throw conflict('Nobody is planned in that week', 'EMPTY_WEEK');
  const planned = await prisma.rosterShift.findMany({
    where: { restaurantId, date: { gte: to, lte: addDays(to, 6) } },
  });
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 864e5);
  const data = week
    .map((s) => ({
      restaurantId,
      userId: s.userId,
      date: addDays(s.date, days),
      startMin: s.startMin,
      endMin: s.endMin,
      note: s.note,
    }))
    .filter((s) => !planned.some((p) => p.userId === s.userId && p.date === s.date));
  const { count } = await prisma.rosterShift.createMany({ data, skipDuplicates: true });
  res.status(201).json({ copied: count });
});

staffRouter.put('/roster/:id', manage, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = rosterShiftSchema.parse(req.body);
  const shift = await prisma.$transaction(async (tx) => {
    if (!(await tx.rosterShift.findFirst({ where: { id, restaurantId } })))
      throw notFound('That shift was removed');
    await checkShift(tx, restaurantId, input, id);
    return tx.rosterShift.update({
      where: { id },
      data: { ...input, note: input.note || null },
      select: shiftShape,
    });
  });
  res.json(shift);
});

staffRouter.delete('/roster/:id', manage, async (req, res) => {
  const { restaurantId } = tenant(req);
  await prisma.rosterShift.deleteMany({ where: { id: param(req, 'id'), restaurantId } });
  res.status(204).end();
});

// ───────────────────────── Changing a profile ─────────────────────────

/**
 * Name, role, contact, PIN, password or status. Someone who leaves is made inactive, never
 * deleted: their orders and voids keep their name. They are signed out of every screen.
 */
staffRouter.patch('/:id', manage, async (req, res) => {
  const actor = tenant(req);
  const { restaurantId } = actor;
  const id = param(req, 'id');
  const input = updateStaffSchema.parse(req.body);
  const hash = input.password ? await bcrypt.hash(input.password, 12) : undefined;
  const now = new Date();
  const date = today(await timezoneOf(restaurantId), now);

  const before = await prisma.user.findFirst({ where: { id, restaurantId } });
  if (!before) throw notFound('That person does not work here');
  if (before.role === 'OWNER') {
    const { name: _n, phone: _p, ...more } = input;
    if (actor.userId !== id) throw forbidden("Nobody else can change the owner's profile");
    if (Object.keys(more).length)
      throw badRequest('Only your name and phone can be changed here', 'OWNER_PROFILE');
  } else if (actor.role !== 'OWNER' && (before.role === 'MANAGER' || input.role === 'MANAGER'))
    throw forbidden('Only the owner can change managers');

  const role = input.role ?? before.role;
  const email = input.email === undefined ? before.email : input.email;
  const password = hash ?? before.passwordHash;
  const pin = input.pin ? hashPin(restaurantId, input.pin) : before.pinHash;
  if (PASSWORD_ROLES.includes(role) && !(email && password))
    throw badRequest('A manager signs in with an email and a password', 'NEEDS_PASSWORD');
  if (!PASSWORD_ROLES.includes(role) && !pin && !(email && password))
    throw badRequest('Give them a 4-digit PIN to sign in with', 'NEEDS_PIN');

  const leaves = input.status === 'INACTIVE' && before.status === 'ACTIVE';
  if (before.role === 'RIDER' && (leaves || role !== 'RIDER')) {
    const held = (await riderCash(restaurantId)).find((r) => r.riderId === id)?.held ?? 0;
    if (held > 0)
      throw conflict(`${before.name} still holds cash. Settle it on the till first.`, 'HOLDS_CASH');
    const out = await prisma.order.count({
      where: { riderId: id, deliveredAt: null, status: { in: ['OPEN', 'BILLED', 'PAID'] } },
    });
    if (out)
      throw conflict(`${before.name} still has ${out} order(s) to deliver`, 'HAS_DELIVERIES');
  }

  const changed = [
    input.name && input.name !== before.name && `now called ${input.name}`,
    role !== before.role && `${title(before.role)} to ${title(role)}`,
    input.phone !== undefined && (input.phone || null) !== before.phone && 'new phone',
    input.email !== undefined && input.email !== before.email && 'new email',
    input.pin && 'new PIN',
    input.password && 'new password',
    leaves && 'no longer works here',
    input.status === 'ACTIVE' && before.status === 'INACTIVE' && 'works here again',
  ].filter(Boolean);

  try {
    const user = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: {
          name: input.name,
          role: input.role,
          phone: input.phone === undefined ? undefined : input.phone || null,
          email: input.email,
          passwordHash: hash,
          pinHash: input.pin ? pin : undefined,
          status: input.status,
        },
        select: publicFields,
      });
      // A new role, PIN or password, or leaving, ends every session they have open.
      if (leaves || role !== before.role || input.pin || hash)
        await tx.refreshToken.updateMany({
          where: { userId: id, revokedAt: null },
          data: { revokedAt: now },
        });
      if (leaves) {
        await tx.attendance.updateMany({
          where: { userId: id, clockOut: null },
          data: { clockOut: now, corrected: true },
        });
        await tx.rosterShift.deleteMany({ where: { userId: id, date: { gt: date } } });
      }
      if (changed.length)
        await audit(tx, restaurantId, {
          action: 'STAFF',
          byId: actor.userId,
          summary: `${before.name}: ${changed.join(', ')}`,
        });
      return updated;
    });
    await broadcast(restaurantId, 'staff:changed', {});
    res.json(user);
  } catch (err) {
    throw takenError(err);
  }
});

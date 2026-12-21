import { randomBytes } from 'node:crypto';
import { pointsFor, tierFor, nextTier, type LoyaltyKind, type TierThresholds } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { conflict } from './errors.js';
import { accessFor } from './subscription.js';

type Tx = Prisma.TransactionClient;

/**
 * Loyalty (Days 31-32). A guest is a member from the moment they join (by the restaurant's QR
 * code, or staff sign them up). Points move only through `addEntry`, which writes the ledger
 * and the balance together, so the two can never disagree.
 */

export interface LoyaltySettings extends TierThresholds {
  loyaltyEnabled: boolean;
  earnPaisaPerPoint: number;
  pointValuePaisa: number;
  minRedeemPoints: number;
}

export async function loyaltySettings(tx: Tx, restaurantId: string): Promise<LoyaltySettings> {
  const s = await tx.restaurantSettings.upsert({
    where: { restaurantId },
    create: { restaurantId },
    update: {},
  });
  return {
    // Off as well when the plan has no loyalty (Day 36); the points themselves are kept.
    loyaltyEnabled:
      s.loyaltyEnabled && (await accessFor(restaurantId, tx)).features.includes('loyalty'),
    earnPaisaPerPoint: s.earnPaisaPerPoint,
    pointValuePaisa: s.pointValuePaisa,
    minRedeemPoints: s.minRedeemPoints,
    silverAt: s.silverAt,
    goldAt: s.goldAt,
    platinumAt: s.platinumAt,
  };
}

export const newCardToken = () => randomBytes(15).toString('base64url');

/** Makes a guest a member. Returns true if they were not one already. */
export async function enrol(tx: Tx, restaurantId: string, guestId: string): Promise<boolean> {
  const { count } = await tx.guest.updateMany({
    where: { id: guestId, restaurantId, loyaltyJoinedAt: null },
    data: { loyaltyJoinedAt: new Date(), cardToken: newCardToken() },
  });
  return count > 0;
}

/**
 * Adds one line to the guest's points ledger and moves the balance with it, in one UPDATE.
 *  - EARN and REVERSE also move lifetime points, which decide the tier.
 *  - A negative entry never takes the balance below zero: REDEEM refuses, REVERSE and ADJUST
 *    take what is there (a guest who already spent the points keeps the meal).
 * Returns the points actually moved.
 */
export async function addEntry(
  tx: Tx,
  e: {
    restaurantId: string;
    guestId: string;
    kind: LoyaltyKind;
    points: number;
    invoiceId?: string | null;
    note?: string | null;
    byId?: string | null;
  },
): Promise<number> {
  if (e.points === 0) return 0;
  let moved = e.points;
  if (e.points < 0) {
    const [g] = await tx.$queryRaw<{ points: number }[]>`
      SELECT points FROM guests WHERE id = ${e.guestId} AND restaurant_id = ${e.restaurantId}
      FOR UPDATE`;
    if (!g) throw conflict('That guest is not a member', 'NOT_A_MEMBER');
    if (e.kind === 'REDEEM' && g.points < -e.points)
      throw conflict(`The guest has only ${g.points} points`, 'NOT_ENOUGH_POINTS');
    moved = -Math.min(-e.points, g.points);
    if (moved === 0) return 0;
  }
  const lifetime = e.kind === 'EARN' || e.kind === 'REVERSE' ? moved : 0;
  const [row] = await tx.$queryRaw<{ points: number }[]>`
    UPDATE guests
    SET points = points + ${moved},
        lifetime_points = GREATEST(0, lifetime_points + ${lifetime})
    WHERE id = ${e.guestId} AND restaurant_id = ${e.restaurantId}
    RETURNING points`;
  await tx.loyaltyEntry.create({
    data: {
      restaurantId: e.restaurantId,
      guestId: e.guestId,
      kind: e.kind,
      points: moved,
      balance: row.points,
      invoiceId: e.invoiceId ?? null,
      note: e.note ?? null,
      byId: e.byId ?? null,
    },
  });
  return moved;
}

/**
 * Points for a bill that has just been paid in full (called from `settle`). Only members earn,
 * on what they paid for food and service: the delivery charge does not count. A bill earns once.
 */
export async function earnPoints(tx: Tx, restaurantId: string, invoiceId: string) {
  const inv = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: {
      id: true,
      total: true,
      deliveryCharge: true,
      number: true,
      pointsEarned: true,
      order: { select: { guestId: true } },
    },
  });
  const guestId = inv.order.guestId;
  if (!guestId || inv.pointsEarned > 0) return 0;
  const s = await loyaltySettings(tx, restaurantId);
  if (!s.loyaltyEnabled) return 0;
  const guest = await tx.guest.findFirst({
    where: { id: guestId, restaurantId, loyaltyJoinedAt: { not: null } },
    select: { id: true },
  });
  if (!guest) return 0;
  const points = pointsFor(inv.total - inv.deliveryCharge, s.earnPaisaPerPoint);
  if (points === 0) return 0;
  await addEntry(tx, { restaurantId, guestId, kind: 'EARN', points, invoiceId, note: inv.number });
  await tx.invoice.update({ where: { id: invoiceId }, data: { pointsEarned: points } });
  return points;
}

/** A printed bill was cancelled (reopened): the points spent on it go back to the guest. */
export async function restoreRedeemed(tx: Tx, restaurantId: string, invoiceId: string) {
  const inv = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { pointsRedeemed: true, number: true, order: { select: { guestId: true } } },
  });
  if (!inv.pointsRedeemed || !inv.order.guestId) return;
  await addEntry(tx, {
    restaurantId,
    guestId: inv.order.guestId,
    kind: 'RESTORE',
    points: inv.pointsRedeemed,
    invoiceId,
    note: `${inv.number} reopened`,
  });
}

/**
 * Money went back on a paid bill: earned points are taken back and spent points given back,
 * in proportion to how much of the bill has been refunded so far. Running totals per bill
 * mean two half refunds end exactly where one full refund would.
 */
export async function refundPoints(tx: Tx, restaurantId: string, invoiceId: string, byId: string) {
  const inv = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: {
      total: true,
      number: true,
      pointsEarned: true,
      pointsRedeemed: true,
      order: { select: { guestId: true } },
      payments: { select: { kind: true, amount: true } },
      loyalty: { select: { kind: true, points: true } },
    },
  });
  const guestId = inv.order.guestId;
  if (!guestId || inv.total <= 0) return;
  const refunded = inv.payments
    .filter((p) => p.kind === 'REFUND')
    .reduce((a, p) => a + p.amount, 0);
  const share = Math.min(1, refunded / inv.total);
  const done = (kind: LoyaltyKind) =>
    Math.abs(inv.loyalty.filter((l) => l.kind === kind).reduce((a, l) => a + l.points, 0));

  const takeBack = Math.floor(inv.pointsEarned * share) - done('REVERSE');
  if (takeBack > 0)
    await addEntry(tx, {
      restaurantId,
      guestId,
      kind: 'REVERSE',
      points: -takeBack,
      invoiceId,
      note: `Refund on ${inv.number}`,
      byId,
    });
  const giveBack = Math.floor(inv.pointsRedeemed * share) - done('RESTORE');
  if (giveBack > 0)
    await addEntry(tx, {
      restaurantId,
      guestId,
      kind: 'RESTORE',
      points: giveBack,
      invoiceId,
      note: `Refund on ${inv.number}`,
      byId,
    });
}

/** What screens show about a member. */
export function memberView(
  g: { loyaltyJoinedAt: Date | null; points: number; lifetimePoints: number },
  s: TierThresholds & { pointValuePaisa: number },
) {
  if (!g.loyaltyJoinedAt) return null;
  return {
    joinedAt: g.loyaltyJoinedAt,
    points: g.points,
    lifetimePoints: g.lifetimePoints,
    /** What the balance takes off a bill, in paisa. */
    worthPaisa: g.points * s.pointValuePaisa,
    tier: tierFor(g.lifetimePoints, s),
    next: nextTier(g.lifetimePoints, s),
  };
}

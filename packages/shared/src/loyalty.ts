import { z } from 'zod';
import { calculateTotals, type Discount, type Totals, type TotalsInput } from './cart.js';

// ───────────────────────── Points (Day 31) ─────────────────────────

/** Defaults: 1 point for every £1 paid, and 1 point is worth 5p off a later bill (5% back). */
export const DEFAULT_EARN_PAISA = 100;
export const DEFAULT_POINT_VALUE_PAISA = 5;

/** Points a paid bill earns: whole points only, so £25.99 at £1 a point earns 25. */
export function pointsFor(totalPaisa: number, earnPaisaPerPoint: number): number {
  if (earnPaisaPerPoint <= 0 || totalPaisa <= 0) return 0;
  return Math.floor(totalPaisa / earnPaisaPerPoint);
}

export const LOYALTY_KINDS = ['EARN', 'REDEEM', 'RESTORE', 'REVERSE', 'ADJUST'] as const;
export type LoyaltyKind = (typeof LOYALTY_KINDS)[number];
export const LOYALTY_KIND_LABEL: Record<LoyaltyKind, string> = {
  EARN: 'Earned on a bill',
  REDEEM: 'Spent on a bill',
  RESTORE: 'Given back (bill reopened or refunded)',
  REVERSE: 'Taken back (refund)',
  ADJUST: 'Changed by staff',
};

// ───────────────────────── Tiers (Day 32) ─────────────────────────

export const TIERS = ['BRONZE', 'SILVER', 'GOLD', 'PLATINUM'] as const;
export type Tier = (typeof TIERS)[number];
export const TIER_LABEL: Record<Tier, string> = {
  BRONZE: 'Bronze',
  SILVER: 'Silver',
  GOLD: 'Gold',
  PLATINUM: 'Platinum',
};

export interface TierThresholds {
  silverAt: number;
  goldAt: number;
  platinumAt: number;
}
export const DEFAULT_TIERS: TierThresholds = { silverAt: 500, goldAt: 2000, platinumAt: 5000 };

/**
 * A member's tier follows the points they have ever earned, not their balance: spending points
 * on a meal never drops a guest a tier.
 */
export function tierFor(lifetimePoints: number, t: TierThresholds): Tier {
  if (lifetimePoints >= t.platinumAt) return 'PLATINUM';
  if (lifetimePoints >= t.goldAt) return 'GOLD';
  if (lifetimePoints >= t.silverAt) return 'SILVER';
  return 'BRONZE';
}

/** The next tier and how many lifetime points are still missing, or null at the top. */
export function nextTier(
  lifetimePoints: number,
  t: TierThresholds,
): { tier: Tier; pointsToGo: number } | null {
  const steps: [Tier, number][] = [
    ['SILVER', t.silverAt],
    ['GOLD', t.goldAt],
    ['PLATINUM', t.platinumAt],
  ];
  const next = steps.find(([, at]) => lifetimePoints < at);
  return next ? { tier: next[0], pointsToGo: next[1] - lifetimePoints } : null;
}

// ───────────────────────── Redeeming at the till (Day 32) ─────────────────────────

export interface PointsTotals {
  totals: Totals;
  /** The discount actually used: the till's own discount plus the points, as one amount. */
  discount: Discount | null;
  /** Points used: never more than the bill has room for. */
  points: number;
  pointsValue: number;
}

/**
 * Totals with points taken off as money. The staff discount comes off first; points then pay
 * for what is left of the food, never more, so a guest is never charged points for nothing.
 * Points pay for food only: service charge and tax are worked out on what remains.
 */
export function totalsWithPoints(
  input: TotalsInput,
  points: number,
  pointValuePaisa: number,
): PointsTotals {
  const base = calculateTotals(input);
  const room = base.subtotal - base.discount;
  const used =
    pointValuePaisa > 0 ? Math.max(0, Math.min(points, Math.floor(room / pointValuePaisa))) : 0;
  if (used === 0)
    return { totals: base, discount: input.discount ?? null, points: 0, pointsValue: 0 };
  const pointsValue = used * pointValuePaisa;
  const discount: Discount = { kind: 'flat', paisa: base.discount + pointsValue };
  return { totals: calculateTotals({ ...input, discount }), discount, points: used, pointsValue };
}

// ───────────────────────── Schemas ─────────────────────────

const points = z.number().int().min(0).max(10_000_000);

export const loyaltySettingsSchema = z
  .object({
    loyaltyEnabled: z.boolean(),
    /** Pence a guest pays for one point: 100 = 1 point per £1. */
    earnPaisaPerPoint: z.number().int().min(100).max(10_000_000),
    /** What one point takes off a bill, in pence: 5 = 5p. */
    pointValuePaisa: z.number().int().min(1).max(1_000_000),
    /** The fewest points a guest may use at once. */
    minRedeemPoints: points,
    silverAt: points,
    goldAt: points,
    platinumAt: points,
  })
  .partial()
  .strict();
export type LoyaltySettingsInput = z.infer<typeof loyaltySettingsSchema>;

const phone = z.string().trim().min(7, 'Enter your full phone number').max(25);

/** The public join page behind the restaurant's QR code. */
export const joinLoyaltySchema = z
  .object({
    name: z.string().trim().min(2, 'Enter your name').max(80),
    phone,
    birthday: z.iso.date().nullable().optional(),
    /** Asked on the page: may we send offers on WhatsApp. */
    offers: z.boolean().default(true),
  })
  .strict();
export type JoinLoyaltyInput = z.input<typeof joinLoyaltySchema>;

/** Staff signing a guest up from the till or the back office. */
export const enrolGuestSchema = z
  .object({ phone, name: z.string().trim().max(80).nullable().optional() })
  .strict();

export const adjustPointsSchema = z
  .object({
    /** Positive adds, negative takes away. */
    points: z
      .number()
      .int()
      .min(-1_000_000)
      .max(1_000_000)
      .refine((p) => p !== 0, 'Enter points'),
    note: z.string().trim().min(3, 'Say why').max(200),
  })
  .strict();

/** Points the guest wants off this order's bill; 0 takes them off again. */
export const redeemPointsSchema = z.object({ points }).strict();

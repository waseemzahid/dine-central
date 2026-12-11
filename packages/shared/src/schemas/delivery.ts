import { z } from 'zod';
import type { OrderType } from '../cart.js';
import { approvalPinSchema } from './billing.js';
import type { ItemStatus } from './orders.js';

// ───────────────────────── Live order board (Day 21) ─────────────────────────

export const BOARD_STAGES = ['NEW', 'PREPARING', 'READY', 'ON_THE_WAY', 'DELIVERED'] as const;
export type BoardStage = (typeof BOARD_STAGES)[number];

/**
 * Where a takeaway or delivery order is. Nobody moves it through the first three by hand: they
 * follow the kitchen's own ticket. After that the rider leaving and the hand-over count.
 */
export function boardStage(o: {
  type: OrderType;
  dispatchedAt: Date | string | null;
  deliveredAt: Date | string | null;
  items: { status: ItemStatus }[];
}): BoardStage {
  if (o.deliveredAt) return 'DELIVERED';
  if (o.dispatchedAt) return 'ON_THE_WAY';
  const live = o.items.filter((i) => i.status !== 'VOIDED');
  const cooked = (i: { status: ItemStatus }) => i.status === 'READY' || i.status === 'SERVED';
  if (live.length && live.every(cooked)) return 'READY';
  return live.some((i) => i.status === 'PREPARING' || cooked(i)) ? 'PREPARING' : 'NEW';
}

// ───────────────────────── Riders (Day 22) ─────────────────────────

export const assignRiderSchema = z.object({ riderId: z.uuid().nullable() }).strict();
export const dispatchSchema = z.object({ riderId: z.uuid().optional() }).strict();
export const deliverSchema = z
  .object({
    /** The rider took the rest of the bill in cash at the door. */
    collectedCash: z.boolean().default(false),
  })
  .strict();

const paisa = z.number().int().min(0).max(1_000_000_000);
/** A rider hands in the cash from their deliveries. */
export const settleRiderSchema = z
  .object({
    /** What the till showed, so a delivery finished meanwhile is not settled unseen. */
    expected: paisa,
    counted: paisa,
    /** A manager's PIN when the cash is short. */
    approvalPin: approvalPinSchema,
  })
  .strict();

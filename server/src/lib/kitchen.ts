import type { KitchenStep } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { nextNumber } from './counters.js';
import { sellStock } from './stock.js';

const STEP_RANK: Record<KitchenStep, number> = { NEW: 0, PREPARING: 1, READY: 2, SERVED: 3 };
const STEPS: KitchenStep[] = ['NEW', 'PREPARING', 'READY', 'SERVED'];

/** Locks an order row until the transaction ends, so its changes happen one after another. */
export async function lockOrder(tx: Prisma.TransactionClient, restaurantId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: string; status: string }[]>`
    SELECT id, status::text AS status FROM orders
    WHERE id = ${id} AND restaurant_id = ${restaurantId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Puts every line of the order that the kitchen has not seen yet on a new KOT.
 * Returns null when there is nothing new, so a second tap never re-sends old food.
 * This is the moment of sale for the stock: every dish passes here once, before its bill.
 * Call it with the order row already locked.
 */
export async function sendPendingToKitchen(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  orderId: string,
  userId: string,
): Promise<string | null> {
  const pending = await tx.orderItem.findMany({
    where: { orderId, restaurantId, status: 'PENDING' },
    select: { id: true },
  });
  if (pending.length === 0) return null;
  const kotNo = await nextNumber(tx, restaurantId, 'kot');
  const kot = await tx.kot.create({
    data: { restaurantId, orderId, kotNo, createdById: userId },
  });
  await tx.orderItem.updateMany({
    where: { id: { in: pending.map((p) => p.id) }, status: 'PENDING' },
    data: { status: 'NEW', kotId: kot.id },
  });
  await sellStock(
    tx,
    restaurantId,
    userId,
    pending.map((p) => p.id),
  );
  return kot.id;
}

/**
 * The food left with a rider or a guest: everything still on a ticket counts as served, so the
 * kitchen screen clears. Returns the tickets that changed.
 */
export async function foodLeft(tx: Prisma.TransactionClient, orderId: string): Promise<string[]> {
  await tx.orderItem.updateMany({
    where: { orderId, status: { in: ['NEW', 'PREPARING', 'READY'] } },
    data: { status: 'SERVED' },
  });
  const kots = await tx.kot.findMany({
    where: { orderId, status: { in: ['NEW', 'PREPARING', 'READY'] } },
    select: { id: true },
  });
  for (const k of kots) await refreshKotStatus(tx, k.id);
  return kots.map((k) => k.id);
}

/**
 * Works a ticket's status out from its lines: the slowest line decides, except that a ticket
 * with any line started counts as Preparing. A ticket whose lines were all voided is Voided.
 */
export async function refreshKotStatus(tx: Prisma.TransactionClient, kotId: string) {
  // One after the other: a transaction has a single connection.
  const kot = await tx.kot.findUniqueOrThrow({ where: { id: kotId } });
  const lines = await tx.orderItem.findMany({ where: { kotId }, select: { status: true } });
  const ranks = lines
    .filter((l) => l.status !== 'VOIDED' && l.status !== 'PENDING')
    .map((l) => STEP_RANK[l.status as KitchenStep]);

  if (ranks.length === 0) {
    return tx.kot.update({ where: { id: kotId }, data: { status: 'VOIDED' } });
  }
  const min = Math.min(...ranks);
  const max = Math.max(...ranks);
  const rank = min === 0 && max > 0 ? 1 : min;
  const now = new Date();
  return tx.kot.update({
    where: { id: kotId },
    data: {
      status: STEPS[rank],
      startedAt: rank >= 1 ? (kot.startedAt ?? now) : kot.startedAt,
      readyAt: rank >= 2 ? (kot.readyAt ?? now) : null,
      servedAt: rank >= 3 ? (kot.servedAt ?? now) : null,
    },
  });
}

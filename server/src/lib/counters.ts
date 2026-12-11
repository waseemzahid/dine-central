import type { Prisma } from '../generated/prisma/client.js';

/** Where each series starts. Order numbers start at 1001 so a first-day bill doesn't say #1. */
const FIRST: Record<string, number> = {
  order: 1001,
  kot: 1,
  invoice: 1,
  reservation: 1,
  purchase: 1,
  receipt: 1,
};

/**
 * The next number in a restaurant's series, taken with one atomic upsert. The counter row stays
 * locked until the transaction ends, so numbers never repeat, and a rolled-back transaction
 * gives its number back, so they never skip either.
 */
export async function nextNumber(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  name: keyof typeof FIRST,
): Promise<number> {
  const first = FIRST[name];
  const rows = await tx.$queryRaw<{ value: number }[]>`
    INSERT INTO counters (restaurant_id, name, value)
    VALUES (${restaurantId}, ${name}, ${first})
    ON CONFLICT (restaurant_id, name) DO UPDATE SET value = counters.value + 1
    RETURNING value`;
  return Number(rows[0].value);
}

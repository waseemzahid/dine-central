import type { Prisma } from '../generated/prisma/client.js';
import { conflict } from './errors.js';

/**
 * The open cash drawer, held (FOR SHARE) for the rest of the transaction so the shift cannot
 * close while money is being taken. Closing takes the row FOR UPDATE and waits for us.
 */
export async function openShift(tx: Prisma.TransactionClient, restaurantId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM shifts WHERE restaurant_id = ${restaurantId} AND status = 'OPEN' FOR SHARE`;
  return rows[0]?.id ?? null;
}

export const NO_SHIFT = () =>
  conflict('Open the cash drawer (start a shift) before taking money', 'NO_SHIFT');

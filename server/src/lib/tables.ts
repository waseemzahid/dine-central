import type { OrderStatus } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';

type Tx = Prisma.TransactionClient;

/** Orders that can still change. */
export const ACTIVE: OrderStatus[] = ['OPEN', 'HELD'];
/** Orders that keep their table taken: still changing, or bill printed but not yet paid. */
export const ON_TABLE: OrderStatus[] = ['OPEN', 'HELD', 'BILLED'];

/** Marks a table free once nothing is left on it. */
export async function releaseTable(tx: Tx, restaurantId: string, tableId: string | null) {
  if (!tableId) return;
  const busy = await tx.order.count({ where: { restaurantId, tableId, status: { in: ON_TABLE } } });
  if (!busy) await tx.diningTable.update({ where: { id: tableId }, data: { status: 'FREE' } });
}

/** Locks a table row; returns false if it is not this restaurant's active table. */
export async function lockTable(tx: Tx, restaurantId: string, tableId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM tables
    WHERE id = ${tableId} AND restaurant_id = ${restaurantId} AND is_active = true
    FOR UPDATE`;
  return rows.length > 0;
}

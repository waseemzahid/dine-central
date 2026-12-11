import type { OrderStatus } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';
import { conflict } from './errors.js';
import { applyDeposit, issueInvoice, settle } from './invoice.js';
import { ACTIVE } from './tables.js';

/**
 * Bills a locked order, or returns the bill it already has. Used by "Print bill" and when a
 * delivery leaves with a rider, who needs the amount to collect.
 */
export async function billOrder(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  order: { id: string; status: string },
  userId: string,
): Promise<{ invoiceId: string; created: boolean }> {
  if (order.status === 'BILLED' || order.status === 'PAID') {
    const current = await tx.invoice.findFirst({
      where: { orderId: order.id, status: { not: 'CANCELLED' } },
      select: { id: true },
    });
    if (current) return { invoiceId: current.id, created: false };
  }
  if (!ACTIVE.includes(order.status as OrderStatus))
    throw conflict('This order is closed and cannot be billed', 'ORDER_CLOSED');

  const invoice = await issueInvoice(tx, restaurantId, order.id, userId);
  const saved = await tx.order.update({
    where: { id: order.id },
    data: { status: 'BILLED', heldAt: null },
  });
  if (saved.tableId)
    await tx.diningTable.update({
      where: { id: saved.tableId },
      data: { status: 'BILL_PRINTED' },
    });
  // A booking deposit counts towards the bill; if it covers it all, the bill is settled.
  if (await applyDeposit(tx, order.id, invoice.id, invoice.total))
    await settle(tx, restaurantId, invoice.id);
  return { invoiceId: invoice.id, created: true };
}

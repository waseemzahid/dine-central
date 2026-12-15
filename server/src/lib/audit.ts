import type { AuditAction } from '@dine/shared';
import type { Prisma } from '../generated/prisma/client.js';

export interface AuditEntry {
  action: AuditAction;
  byId: string;
  /** Whose PIN approved it. Their own say-so is not an approval and is left out. */
  approvedById?: string | null;
  order?: { id: string; orderNo: number } | null;
  invoiceNo?: string | null;
  summary: string;
  amountPaisa?: number | null;
  reason?: string | null;
}

/**
 * Writes one line of the activity log (Day 27). Always inside the transaction of the change
 * itself: either both happened or neither did.
 */
export async function audit(tx: Prisma.TransactionClient, restaurantId: string, e: AuditEntry) {
  await tx.auditLog.create({
    data: {
      restaurantId,
      action: e.action,
      byId: e.byId,
      approvedById: e.approvedById && e.approvedById !== e.byId ? e.approvedById : null,
      orderId: e.order?.id ?? null,
      orderNo: e.order?.orderNo ?? null,
      invoiceNo: e.invoiceNo ?? null,
      summary: e.summary.slice(0, 300),
      amountPaisa: e.amountPaisa ?? null,
      reason: e.reason || null,
    },
  });
}

import { qrOrderSchema, type QrOrderInput } from '@dine/shared';
import { randomBytes } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';
import { nextNumber } from './counters.js';
import { conflict, notFound } from './errors.js';
import { lockOrder, sendPendingToKitchen } from './kitchen.js';
import { insertLines, priceLines } from './pricing.js';
import { prisma } from './prisma.js';
import { assertCanOrder } from './subscription.js';
import { ON_TABLE, lockTable } from './tables.js';

/**
 * Orders from the table's QR code (Day 35). A guest's order waits in the till's inbox; only
 * when a member of staff accepts it does it become a real order and reach the kitchen.
 */

export const newQrToken = () => randomBytes(15).toString('base64url');

type Line = QrOrderInput['items'][number];
const asOrderLine = (l: Line) =>
  l.kind === 'ITEM'
    ? {
        kind: 'ITEM' as const,
        menuItemId: l.menuItemId,
        variantId: l.variantId ?? null,
        modifierIds: l.modifierIds ?? [],
        quantity: l.quantity,
        note: l.note ?? undefined,
      }
    : {
        kind: 'COMBO' as const,
        comboId: l.comboId,
        quantity: l.quantity,
        note: l.note ?? undefined,
      };

/** Checks the guest's order against the live menu and saves it for the staff to decide. */
export async function createQrOrder(restaurantId: string, raw: unknown) {
  const input = qrOrderSchema.parse(raw);
  const table = await prisma.diningTable.findFirst({
    where: { qrToken: input.tableToken, restaurantId, isActive: true },
    select: { id: true, label: true },
  });
  if (!table)
    throw notFound('This table code is no longer in use. Ask a member of staff.', 'BAD_TABLE');
  const lines = input.items.map(asOrderLine);
  // Prices, sold-out dishes and add-on rules are checked exactly as at the till.
  const priced = await prisma.$transaction((tx) => priceLines(tx, restaurantId, lines));
  const summary = priced.map((p) => ({
    name: p.variantName ? `${p.name} (${p.variantName})` : p.name,
    extras: p.contents.length ? p.contents : p.modifiers.map((m) => m.name),
    note: p.note,
    quantity: p.quantity,
    amountPaisa: p.unitPaisa * p.quantity,
  }));
  return prisma.qrOrder.create({
    data: {
      restaurantId,
      tableId: table.id,
      items: lines as unknown as Prisma.InputJsonValue,
      summary: summary as unknown as Prisma.InputJsonValue,
      totalPaisa: summary.reduce((a, s) => a + s.amountPaisa, 0),
      name: input.name?.trim() || null,
      note: input.note?.trim() || null,
      token: newQrToken(),
    },
    include: { table: { select: { label: true } } },
  });
}

async function lockQr(tx: Prisma.TransactionClient, restaurantId: string, id: string) {
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT status FROM qr_orders WHERE id = ${id} AND restaurant_id = ${restaurantId} FOR UPDATE`;
  if (!rows[0]) throw notFound('That QR order is gone');
  if (rows[0].status !== 'PENDING')
    throw conflict(`Someone already ${rows[0].status.toLowerCase()} this order`, 'QR_DECIDED');
}

/**
 * Accepts a QR order: its lines join the table's open order (or start one) and go straight to
 * the kitchen. Returns the order and the new kitchen ticket.
 */
export async function acceptQrOrder(restaurantId: string, id: string, userId: string) {
  return prisma.$transaction(async (tx) => {
    await lockQr(tx, restaurantId, id);
    const qr = await tx.qrOrder.findUniqueOrThrow({ where: { id } });
    // Priced again now: a dish may have sold out while the order waited.
    const lines = await priceLines(
      tx,
      restaurantId,
      (qr.items as unknown as Line[]).map(asOrderLine),
    );
    if (!(await lockTable(tx, restaurantId, qr.tableId)))
      throw notFound('That table is gone', 'TABLE_NOT_FOUND');
    const open = await tx.order.findFirst({
      where: { restaurantId, tableId: qr.tableId, status: { in: ON_TABLE } },
      select: { id: true, status: true },
    });
    if (open?.status === 'BILLED')
      throw conflict("This table's bill is printed. Reopen it to add the order.", 'TABLE_BILLED');
    let orderId = open?.id;
    if (orderId) await lockOrder(tx, restaurantId, orderId);
    else {
      await assertCanOrder(tx, restaurantId);
      const order = await tx.order.create({
        data: {
          restaurantId,
          orderNo: await nextNumber(tx, restaurantId, 'order'),
          type: 'DINE_IN',
          tableId: qr.tableId,
          customerName: qr.name,
          createdById: userId,
        },
      });
      orderId = order.id;
      await tx.diningTable.update({ where: { id: qr.tableId }, data: { status: 'OCCUPIED' } });
    }
    const withNote = qr.note
      ? lines.map((l, i) =>
          i === 0 ? { ...l, note: [l.note, `Guest: ${qr.note}`].filter(Boolean).join(' · ') } : l,
        )
      : lines;
    await insertLines(tx, restaurantId, orderId, userId, withNote);
    const kotId = await sendPendingToKitchen(tx, restaurantId, orderId, userId);
    await tx.order.update({ where: { id: orderId }, data: { status: 'OPEN', heldAt: null } });
    await tx.qrOrder.update({
      where: { id },
      data: { status: 'ACCEPTED', orderId, decidedById: userId, decidedAt: new Date() },
    });
    return { orderId, kotId, tableId: qr.tableId };
  });
}

export async function rejectQrOrder(
  restaurantId: string,
  id: string,
  userId: string,
  reason: string,
) {
  await prisma.$transaction(async (tx) => {
    await lockQr(tx, restaurantId, id);
    await tx.qrOrder.update({
      where: { id },
      data: {
        status: 'REJECTED',
        rejectReason: reason,
        decidedById: userId,
        decidedAt: new Date(),
      },
    });
  });
}

export const qrOrderInclude = {
  table: { select: { id: true, label: true } },
  decidedBy: { select: { name: true } },
} satisfies Prisma.QrOrderInclude;
type QrRow = Prisma.QrOrderGetPayload<{ include: typeof qrOrderInclude }>;

export function serializeQrOrder(q: QrRow) {
  return {
    id: q.id,
    table: q.table,
    lines: q.summary as {
      name: string;
      extras: string[];
      note: string | null;
      quantity: number;
      amountPaisa: number;
    }[],
    totalPaisa: q.totalPaisa,
    name: q.name,
    note: q.note,
    status: q.status,
    orderId: q.orderId,
    decidedBy: q.decidedBy?.name ?? null,
    decidedAt: q.decidedAt,
    rejectReason: q.rejectReason,
    createdAt: q.createdAt,
  };
}
export type QrOrderView = ReturnType<typeof serializeQrOrder>;

import {
  ORDER_ROLES,
  PAYMENT_METHOD_LABEL,
  allocate,
  boardStage,
  paymentSchema,
  refundSchema,
  shareLines,
  splitEvenly,
  splitSchema,
} from '@dine/shared';
import { Router, type Request } from 'express';
import type { Prisma } from '../generated/prisma/client.js';
import { approvedBy, limitApprovals } from '../lib/approval.js';
import { audit } from '../lib/audit.js';
import { dayRange, today } from '../lib/dates.js';
import { NO_SHIFT, openShift } from '../lib/drawer.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { loadInvoice, lockInvoice, settle, type InvoiceLine } from '../lib/invoice.js';
import { refundPoints } from '../lib/loyalty.js';
import { foodLeft } from '../lib/kitchen.js';
import { loadKot } from '../lib/order-shape.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { broadcast } from '../lib/realtime.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Bills after they are printed (Days 12–14): payments, split bills, refunds and reprints.
 * The bill itself is issued by POST /api/orders/:id/bill.
 */
export const invoiceRouter = Router();
invoiceRouter.use(requireAuth);
const canPay = requirePermission('payment.take');
const takeOrders = requireRole(...ORDER_ROLES);

const param = (req: Request, name: string) => String(req.params[name]);

/** After a change: tell every screen about the order and the drawer, return the fresh bill. */
async function announce(restaurantId: string, invoiceId: string) {
  const invoice = await loadInvoice(restaurantId, invoiceId);
  if (!invoice) throw notFound('Bill not found');
  const order = await prisma.order.findUnique({
    where: { id: invoice.orderId },
    select: { id: true, orderNo: true, status: true, tableId: true },
  });
  if (order)
    await broadcast(restaurantId, 'order:changed', {
      orderId: order.id,
      orderNo: order.orderNo,
      tableId: order.tableId,
      status: order.status,
    });
  await broadcast(restaurantId, 'shift:changed', {});
  return invoice;
}

// ───────────────────────── Read ─────────────────────────

/** Bills of one day (restaurant time), newest first. ?date=2026-12-05&status=PAID */
invoiceRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const settings = await prisma.restaurantSettings.findUnique({ where: { restaurantId } });
  const tz = settings?.timezone ?? 'Asia/Karachi';
  const date = String(req.query.date ?? today(tz));
  const { from, to } = dayRange(date, tz);
  const status = req.query.status ? String(req.query.status) : undefined;
  if (status && !['ISSUED', 'PAID', 'CANCELLED'].includes(status))
    throw badRequest('Unknown status');

  const rows = await prisma.invoice.findMany({
    where: {
      restaurantId,
      createdAt: { gte: from, lt: to },
      ...(status && { status: status as 'ISSUED' | 'PAID' | 'CANCELLED' }),
    },
    orderBy: { createdAt: 'desc' },
    take: 500,
    include: {
      billedBy: { select: { name: true } },
      payments: { select: { kind: true, method: true, amount: true } },
    },
  });
  res.json({
    date,
    invoices: rows.map((i) => {
      const paid = i.payments.filter((p) => p.kind === 'PAYMENT');
      return {
        id: i.id,
        number: i.number,
        status: i.status,
        orderId: i.orderId,
        orderNo: i.orderNo,
        orderType: i.orderType,
        table: i.tableLabel,
        customerName: i.customerName,
        total: i.total,
        paid: paid.reduce((a, p) => a + p.amount, 0),
        refunded: i.payments.filter((p) => p.kind === 'REFUND').reduce((a, p) => a + p.amount, 0),
        methods: [...new Set(paid.map((p) => p.method))],
        billedBy: i.billedBy.name,
        createdAt: i.createdAt,
        paidAt: i.paidAt,
      };
    }),
  });
});

invoiceRouter.get('/:id', async (req, res) => {
  const invoice = await loadInvoice(tenant(req).restaurantId, param(req, 'id'));
  if (!invoice) throw notFound('Bill not found');
  res.json(invoice);
});

// ───────────────────────── Payments (Day 12) ─────────────────────────

/**
 * Takes money for a bill, or for one share of a split bill. Several payments in different
 * modes settle one bill (Rs 2,000 cash + Rs 1,000 JazzCash). Cash may be more than what is
 * owed: the rest is change, or a tip for the staff (Day 27). Once everything is paid the order closes and the table is freed.
 */
invoiceRouter.post('/:id/payments', canPay, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = paymentSchema.parse(req.body);

  const { change, kots } = await prisma.$transaction(async (tx) => {
    if (!(await lockInvoice(tx, restaurantId, id))) throw notFound('Bill not found');
    const shiftId = await openShift(tx, restaurantId);
    if (!shiftId) throw NO_SHIFT();
    const inv = await tx.invoice.findUniqueOrThrow({
      where: { id },
      include: { splits: true, payments: { where: { kind: 'PAYMENT' } } },
    });
    if (inv.status === 'CANCELLED') throw conflict('This bill was reopened', 'BILL_CANCELLED');
    if (inv.status === 'PAID') throw conflict('This bill is already paid', 'ALREADY_PAID');

    const paid = inv.payments.reduce((a, p) => a + p.amount, 0);
    let owed = inv.total - paid;
    if (inv.splits.length && !input.splitId)
      throw badRequest('This bill is split: choose which share is paying', 'PICK_SHARE');
    if (input.splitId) {
      const split = inv.splits.find((s) => s.id === input.splitId);
      if (!split) throw notFound('That share is not on this bill');
      const splitPaid = inv.payments
        .filter((p) => p.splitId === split.id)
        .reduce((a, p) => a + p.amount, 0);
      owed = Math.min(owed, split.amount - splitPaid);
      if (owed <= 0) throw conflict('That share is already paid', 'SHARE_PAID');
    }

    const tip = input.tip ?? 0;
    let applied = input.amount;
    let tendered: number | null = null;
    let changeDue = 0;
    if (input.method === 'CASH') {
      // Cash can be more than owed: the extra goes back as change.
      tendered = input.tendered ?? input.amount;
      applied = Math.min(input.amount, owed);
      changeDue = tendered - applied - tip;
      if (changeDue < 0)
        throw badRequest('The cash given does not cover the bill and the tip', 'TIP_TOO_MUCH');
    } else if (input.amount > owed) {
      throw badRequest(`Only ${(owed / 100).toFixed(2)} is left to pay`, 'OVERPAY');
    }

    await tx.payment.create({
      data: {
        restaurantId,
        invoiceId: id,
        splitId: input.splitId ?? null,
        shiftId,
        method: input.method,
        amount: applied,
        tip,
        tendered,
        change: input.method === 'CASH' ? changeDue : null,
        reference: input.reference || null,
        takenById: userId,
      },
    });

    let kots: string[] = [];
    if (paid + applied >= inv.total) {
      await settle(tx, restaurantId, id);
      // Cash and cards are paid by someone standing here: if their takeaway is ready, they
      // leave with it. Paid from a phone, it waits on the board until it is picked up.
      if (input.method === 'CASH' || input.method === 'CARD') {
        const order = await tx.order.findUniqueOrThrow({
          where: { id: inv.orderId },
          include: { items: { select: { status: true } } },
        });
        if (order.type === 'TAKEAWAY' && boardStage(order) === 'READY') {
          kots = await foodLeft(tx, order.id);
          await tx.order.update({ where: { id: order.id }, data: { deliveredAt: new Date() } });
        }
      }
    }
    return { change: changeDue, kots };
  });
  for (const k of kots) {
    const kot = await loadKot(restaurantId, k);
    if (kot) await broadcast(restaurantId, 'kot:changed', kot);
  }

  res.status(201).json({ ...(await announce(restaurantId, id)), change });
});

// ───────────────────────── Split bill (Day 13) ─────────────────────────

/**
 * Splits a bill before anyone pays: into n equal shares, or by item / by guest (each share
 * takes some of the lines). Shares always add back to the exact total, paisa included.
 */
invoiceRouter.post('/:id/split', takeOrders, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const input = splitSchema.parse(req.body);

  await prisma.$transaction(async (tx) => {
    if (!(await lockInvoice(tx, restaurantId, id))) throw notFound('Bill not found');
    const inv = await tx.invoice.findUniqueOrThrow({
      where: { id },
      include: { payments: { select: { id: true }, take: 1 } },
    });
    if (inv.status !== 'ISSUED') throw conflict('Only an unpaid bill can be split', 'NOT_OPEN');
    if (inv.payments.length)
      throw conflict('Money has already been taken on this bill', 'BILL_HAS_PAYMENTS');

    let shares: { label: string; amount: number; lines: Prisma.InputJsonValue | undefined }[];
    if (input.mode === 'EQUAL') {
      shares = splitEvenly(inv.total, input.parts).map((amount, i) => ({
        label: `Share ${i + 1} of ${input.parts}`,
        amount,
        lines: undefined,
      }));
    } else {
      const lines = inv.lines as unknown as InvoiceLine[];
      const { weights, problem } = shareLines(
        lines,
        input.groups.map((g) => g.lines),
      );
      if (problem) throw badRequest(problem, 'BAD_SPLIT');
      const amounts = allocate(inv.total, weights);
      shares = input.groups.map((g, i) => ({
        label: g.label,
        amount: amounts[i],
        lines: g.lines,
      }));
    }

    await tx.billSplit.deleteMany({ where: { invoiceId: id } });
    await tx.billSplit.createMany({
      data: shares.map((s, position) => ({
        restaurantId,
        invoiceId: id,
        position,
        label: s.label,
        amount: s.amount,
        lines: s.lines,
      })),
    });
    await tx.invoice.update({ where: { id }, data: { splitMode: input.mode } });
  });
  res.json(await announce(restaurantId, id));
});

/** Back to one bill, as long as nobody has paid yet. */
invoiceRouter.delete('/:id/split', takeOrders, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  await prisma.$transaction(async (tx) => {
    if (!(await lockInvoice(tx, restaurantId, id))) throw notFound('Bill not found');
    const paid = await tx.payment.count({ where: { invoiceId: id } });
    if (paid) throw conflict('Money has already been taken on this bill', 'BILL_HAS_PAYMENTS');
    await tx.billSplit.deleteMany({ where: { invoiceId: id } });
    await tx.invoice.update({ where: { id }, data: { splitMode: 'NONE' } });
  });
  res.json(await announce(restaurantId, id));
});

// ───────────────────────── Refunds and reprints (Day 13) ─────────────────────────

/**
 * Gives money back on a paid bill, in part or in full, with a reason and a manager's approval.
 * A cash refund comes out of the open drawer, so the day closing still balances.
 */
invoiceRouter.post('/:id/refunds', canPay, limitApprovals, async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const id = param(req, 'id');
  const input = refundSchema.parse(req.body);
  const approver = await approvedBy(tenant(req), input.approvalPin, 'bill.refund', 'A refund');

  await prisma.$transaction(async (tx) => {
    if (!(await lockInvoice(tx, restaurantId, id))) throw notFound('Bill not found');
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { payments: true } });
    if (inv.status !== 'PAID') throw conflict('Only a paid bill can be refunded', 'NOT_PAID');
    const sumOf = (kind: 'PAYMENT' | 'REFUND') =>
      inv.payments.filter((p) => p.kind === kind).reduce((a, p) => a + p.amount, 0);
    const refundable = sumOf('PAYMENT') - sumOf('REFUND');
    if (input.amount > refundable)
      throw badRequest(
        `At most ${(refundable / 100).toFixed(2)} can be refunded on this bill`,
        'OVER_REFUND',
      );
    const shiftId = await openShift(tx, restaurantId);
    if (input.method === 'CASH' && !shiftId) throw NO_SHIFT();
    await tx.payment.create({
      data: {
        restaurantId,
        invoiceId: id,
        shiftId,
        kind: 'REFUND',
        method: input.method,
        amount: input.amount,
        reason: input.reason,
        takenById: userId,
        approvedById: approver,
      },
    });
    await refundPoints(tx, restaurantId, id, userId);
    await audit(tx, restaurantId, {
      action: 'REFUND',
      byId: userId,
      approvedById: approver,
      order: { id: inv.orderId, orderNo: inv.orderNo },
      invoiceNo: inv.number,
      summary: `${PAYMENT_METHOD_LABEL[input.method]} back on ${inv.number}`,
      amountPaisa: input.amount,
      reason: input.reason,
    });
  });
  res.status(201).json(await announce(restaurantId, id));
});

/**
 * Counts a receipt print. Bills printed before payment are not counted; after payment the
 * first receipt is the original and every later one prints as a duplicate copy.
 */
invoiceRouter.post('/:id/print', takeOrders, async (req, res) => {
  const { restaurantId } = tenant(req);
  const id = param(req, 'id');
  const { count } = await prisma.invoice.updateMany({
    where: { id, restaurantId, status: 'PAID' },
    data: { printCount: { increment: 1 } },
  });
  const invoice = await loadInvoice(restaurantId, id);
  if (!invoice) throw notFound('Bill not found');
  res.json({ ...invoice, counted: count > 0 });
});

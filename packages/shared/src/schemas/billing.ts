import { z } from 'zod';
import type { Role } from '../roles.js';

/** Who may take payments, refunds and run the cash drawer. */
export const PAY_ROLES = ['OWNER', 'MANAGER', 'CASHIER'] as const satisfies readonly Role[];
/** Whose PIN approves discounts, reopened bills and refunds. */
export const APPROVER_ROLES = ['OWNER', 'MANAGER'] as const satisfies readonly Role[];

export const PAYMENT_METHODS = ['CASH', 'CARD', 'JAZZCASH', 'EASYPAISA', 'BANK_TRANSFER'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  JAZZCASH: 'JazzCash',
  EASYPAISA: 'EasyPaisa',
  BANK_TRANSFER: 'Bank transfer',
};

export const INVOICE_STATUSES = ['ISSUED', 'PAID', 'CANCELLED'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

const paisa = z.number().int().positive().max(1_000_000_000);
const paisaOrZero = z.number().int().min(0).max(1_000_000_000);
/** A manager's 4-digit PIN, sent along when the action needs approval (lib/approval.ts). */
export const approvalPinSchema = z
  .string()
  .regex(/^\d{4}$/, 'PIN is 4 digits')
  .optional();

export const reopenBillSchema = z
  .object({
    reason: z.string().trim().min(3, 'Say why, in a few words').max(200),
    approvalPin: approvalPinSchema,
  })
  .strict();

export const paymentSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS),
    /** Applied to the bill. */
    amount: paisa,
    /** Cash only: what the guest handed over, if more than the amount (change is given back). */
    tendered: paisa.optional(),
    reference: z.string().trim().max(60).optional(),
    /** Pay one share of a split bill. */
    splitId: z.uuid().optional(),
  })
  .strict()
  .refine((p) => p.tendered === undefined || p.method === 'CASH', {
    message: 'Only cash has change',
    path: ['tendered'],
  })
  .refine((p) => p.tendered === undefined || p.tendered >= p.amount, {
    message: 'Cash given is less than the amount',
    path: ['tendered'],
  });
export type PaymentInput = z.input<typeof paymentSchema>;

export const splitSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('EQUAL'), parts: z.number().int().min(2).max(20) }).strict(),
  z
    .object({
      mode: z.literal('ITEMS'),
      groups: z
        .array(
          z
            .object({
              label: z.string().trim().min(1).max(30),
              lines: z
                .array(
                  z
                    .object({ lineId: z.string().min(1), quantity: z.number().int().min(1) })
                    .strict(),
                )
                .min(1, 'Each share needs at least one item'),
            })
            .strict(),
        )
        .min(2, 'Split into at least two shares')
        .max(20),
    })
    .strict(),
]);
export type SplitInput = z.input<typeof splitSchema>;

export const refundSchema = z
  .object({
    amount: paisa,
    method: z.enum(PAYMENT_METHODS),
    reason: z.string().trim().min(3, 'Say why, in a few words').max(200),
    approvalPin: approvalPinSchema,
  })
  .strict();

export const openShiftSchema = z.object({ openingFloat: paisaOrZero }).strict();
export const cashMovementSchema = z
  .object({
    kind: z.enum(['PAY_IN', 'PAY_OUT']),
    amount: paisa,
    reason: z.string().trim().min(3, 'Say what it was for').max(200),
  })
  .strict();
export const closeShiftSchema = z
  .object({ countedCash: paisaOrZero, note: z.string().trim().max(300).optional() })
  .strict();

export const managerPinSchema = z
  .object({
    pin: z.string().regex(/^\d{4}$/, 'PIN is 4 digits'),
    password: z.string().min(1, 'Enter your password'),
  })
  .strict();

// ───────────────────────── Split maths ─────────────────────────

export interface BillLine {
  id: string;
  quantity: number;
  amountPaisa: number;
}

/**
 * The share of the bill each group pays, given the billed lines it takes. Shares are in
 * proportion to the menu value of each group's items (discount, tax and service charge are
 * all charged in that proportion), and always add back to `total` exactly.
 * Every unit of every line must go to exactly one group.
 */
export function shareLines(
  lines: BillLine[],
  groups: { lineId: string; quantity: number }[][],
): { weights: number[]; problem: string | null } {
  const left = new Map(lines.map((l) => [l.id, l.quantity]));
  const unit = new Map(lines.map((l) => [l.id, l.amountPaisa / l.quantity]));
  let unknown = false;
  const weights = groups.map((g) =>
    g.reduce((sum, pick) => {
      const remaining = left.get(pick.lineId);
      if (remaining === undefined) {
        unknown = true;
        return sum;
      }
      left.set(pick.lineId, remaining - pick.quantity);
      return sum + (unit.get(pick.lineId) ?? 0) * pick.quantity;
    }, 0),
  );
  if (unknown) return { weights, problem: 'An item in the split is not on this bill' };
  for (const n of left.values()) {
    if (n < 0) return { weights, problem: 'An item is shared out more than once' };
    if (n > 0) return { weights, problem: 'Every item must go to a share' };
  }
  if (weights.some((w) => w === 0)) return { weights, problem: 'A share has nothing to pay' };
  // Unit prices are whole paisa (amount = unit × quantity), so the weights are integers.
  return { weights: weights.map((w) => Math.round(w)), problem: null };
}

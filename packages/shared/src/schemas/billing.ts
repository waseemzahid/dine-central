import { z } from 'zod';

/**
 * The ways a UK guest pays, in the order the till shows them. Wallets are listed on their own so
 * the day closing and reports show how much came in by each, even though most are taken on the
 * card machine.
 */
export const PAYMENT_METHODS = [
  'CASH',
  'CARD',
  'AMEX',
  'APPLE_PAY',
  'GOOGLE_PAY',
  'SAMSUNG_PAY',
  'PAYPAL',
  'KLARNA',
  'CLEARPAY',
  'PAY_BY_BANK',
  'BANK_TRANSFER',
  'GIFT_CARD',
] as const;
export type TillPaymentMethod = (typeof PAYMENT_METHODS)[number];
/** Still on bills taken before DineLume moved to the UK; never offered for a new payment. */
export const LEGACY_PAYMENT_METHODS = ['JAZZCASH', 'EASYPAISA'] as const;
export type PaymentMethod = TillPaymentMethod | (typeof LEGACY_PAYMENT_METHODS)[number];
/** Every value a stored payment can hold, for reports over old and new bills. */
export const ALL_PAYMENT_METHODS: readonly PaymentMethod[] = [
  ...PAYMENT_METHODS,
  ...LEGACY_PAYMENT_METHODS,
];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  AMEX: 'Amex',
  APPLE_PAY: 'Apple Pay',
  GOOGLE_PAY: 'Google Pay',
  SAMSUNG_PAY: 'Samsung Pay',
  PAYPAL: 'PayPal',
  KLARNA: 'Klarna',
  CLEARPAY: 'Clearpay',
  PAY_BY_BANK: 'Pay by Bank',
  BANK_TRANSFER: 'Bank transfer',
  GIFT_CARD: 'Gift card',
  JAZZCASH: 'JazzCash',
  EASYPAISA: 'EasyPaisa',
};
/** A line under each method in settings, so an owner knows what they are switching on. */
export const PAYMENT_METHOD_HINT: Record<TillPaymentMethod, string> = {
  CASH: 'Notes and coins, with change',
  CARD: 'Visa, Mastercard and Maestro: chip and PIN or contactless',
  AMEX: 'American Express, if your card machine takes it',
  APPLE_PAY: 'iPhone or Apple Watch on the card machine',
  GOOGLE_PAY: 'Android phone or watch on the card machine',
  SAMSUNG_PAY: 'Samsung phone or watch on the card machine',
  PAYPAL: 'The guest scans your PayPal QR code',
  KLARNA: 'Pay later or in 3, through Klarna',
  CLEARPAY: 'Pay in 4, through Clearpay',
  PAY_BY_BANK: 'Open Banking: the guest pays from their banking app',
  BANK_TRANSFER: 'Sort code and account number, for deposits and events',
  GIFT_CARD: 'Your own gift cards and vouchers',
};
/** What a new restaurant takes until the owner changes it in settings. */
export const DEFAULT_PAYMENT_METHODS: TillPaymentMethod[] = [
  'CASH',
  'CARD',
  'AMEX',
  'APPLE_PAY',
  'GOOGLE_PAY',
  'PAY_BY_BANK',
  'GIFT_CARD',
];

/** The methods a till offers from what settings store: known ones, in till order, cash always. */
export function tillMethods(stored: readonly string[] | null | undefined): TillPaymentMethod[] {
  const chosen = new Set<string>(stored?.length ? ['CASH', ...stored] : DEFAULT_PAYMENT_METHODS);
  return PAYMENT_METHODS.filter((m) => chosen.has(m));
}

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
    /**
     * For the staff, on top of the bill (Day 27). With cash it comes out of what was handed
     * over; by card or wallet it is charged as well as the amount.
     */
    tip: paisaOrZero.optional(),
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

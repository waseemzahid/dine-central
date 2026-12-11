import { z } from 'zod';
import { UNITS, UNIT_INFO, type Unit } from './inventory.js';

// ───────────────────────── Amounts and values (Day 24) ─────────────────────────

/** Amounts are added up in thousandths of a g, ml or piece: whole numbers never drift. */
export const toMilli = (base: number) => Math.round(base * 1000);
export const fromMilli = (milli: number) => milli / 1000;

const divide = (a: bigint, b: bigint) => (a < 0n ? -((-a + b / 2n) / b) : (a + b / 2n) / b);

/** What an amount (g, ml, pieces) is worth when one `unit` costs `costPaisa`. Rounded once. */
export const valueOf = (base: number, unit: Unit, costPaisa: number) =>
  Number(divide(BigInt(toMilli(base)) * BigInt(costPaisa), BigInt(UNIT_INFO[unit].factor) * 1000n));

/**
 * The new price of one unit after goods come in: 4 kg at Rs 800 plus 6 kg at Rs 900 is Rs 860.
 * Stock at or below zero has no price to average with, so the new price is used as it is.
 */
export function averageCost(
  have: { base: number; costPaisa: number },
  came: { base: number; costPaisa: number },
): number {
  const a = BigInt(Math.max(0, toMilli(have.base)));
  const b = BigInt(toMilli(came.base));
  if (a + b <= 0n) return have.costPaisa;
  return Number(divide(a * BigInt(have.costPaisa) + b * BigInt(came.costPaisa), a + b));
}

/** 2400 g of something bought by the kg -> "2.4 kg". */
export const showAmount = (base: number, unit: Unit) =>
  `${Number((base / UNIT_INFO[unit].factor).toFixed(3)).toLocaleString('en-US', {
    maximumFractionDigits: 3,
  })} ${UNIT_INFO[unit].label}`;

export type StockState = 'OK' | 'LOW' | 'OUT' | 'BELOW_ZERO';
/** Below zero means more was sold than was ever entered: it needs a count. */
export const stockState = (stock: number, lowStock: number | null): StockState =>
  stock < 0
    ? 'BELOW_ZERO'
    : lowStock === null
      ? 'OK'
      : stock === 0
        ? 'OUT'
        : stock <= lowStock
          ? 'LOW'
          : 'OK';

// ───────────────────────── Expiry ─────────────────────────

export const EXPIRY_WARN_DAYS = 3;

export interface Lot {
  id: string;
  quantity: number;
  /** YYYY-MM-DD */
  expiresOn: string;
}
/**
 * How much of each dated delivery is still in the house. The oldest date is used first, so
 * what is left is counted back from the latest date until the stock is accounted for.
 */
export function lotsLeft<T extends Lot>(lots: T[], stock: number): (T & { left: number })[] {
  let rest = Math.max(0, toMilli(stock));
  return [...lots]
    .sort((a, b) => b.expiresOn.localeCompare(a.expiresOn))
    .map((l) => {
      const left = Math.min(rest, toMilli(l.quantity));
      rest -= left;
      return { ...l, left: fromMilli(left) };
    })
    .filter((l) => l.left > 0)
    .reverse();
}
/** Whole days from one YYYY-MM-DD to another; negative when it has passed. */
export const daysUntil = (date: string, today: string) =>
  Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);

// ───────────────────────── Input ─────────────────────────

/** What a person may pick. VOIDED is written by the server for food cooked and then voided. */
export const WASTE_REASONS = [
  'SPOILED',
  'EXPIRED',
  'BURNT',
  'DROPPED',
  'STAFF_MEAL',
  'OTHER',
] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];
export const WASTE_LABEL: Record<WasteReason | 'VOIDED', string> = {
  SPOILED: 'Spoiled',
  EXPIRED: 'Expired',
  BURNT: 'Burnt or overcooked',
  DROPPED: 'Dropped or spilled',
  STAFF_MEAL: 'Staff meal',
  OTHER: 'Other',
  VOIDED: 'Cooked, then voided',
};

const date = z.iso.date('Pick a date');
const note = z.string().trim().max(300).nullish();
const amount = z.number().positive('Enter how much').max(100_000);
const price = z.number().int().min(0).max(100_000_000);
const once = <T extends { ingredientId: string }>(ls: T[]) =>
  new Set(ls.map((l) => l.ingredientId)).size === ls.length;

export const wasteSchema = z
  .object({
    ingredientId: z.uuid(),
    quantity: amount,
    unit: z.enum(UNITS),
    reason: z.enum(WASTE_REASONS),
    note,
    /** The dated delivery it came from, so its reminder goes away. */
    lotId: z.uuid().nullish(),
  })
  .strict()
  .refine((w) => w.reason !== 'OTHER' || w.note, { message: 'Say what happened', path: ['note'] });

export const stockCountSchema = z
  .object({
    note,
    lines: z
      .array(
        z
          .object({
            ingredientId: z.uuid(),
            quantity: z.number().min(0).max(100_000),
            unit: z.enum(UNITS),
          })
          .strict(),
      )
      .min(1, 'Count at least one ingredient')
      .max(500)
      .refine(once, 'An ingredient is counted twice'),
  })
  .strict();

export const supplierSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the supplier').max(120),
    phone: z.string().trim().max(30).nullish(),
    address: z.string().trim().max(300).nullish(),
    notes: note,
  })
  .strict();
export const updateSupplierSchema = supplierSchema.partial().strict();

/** Amounts and prices are in the unit the ingredient is bought in. */
const buyLine = z.object({ ingredientId: z.uuid(), quantity: amount, costPaisa: price }).strict();

export const purchaseOrderSchema = z
  .object({
    supplierId: z.uuid('Pick a supplier'),
    expectedOn: date.nullish(),
    note,
    lines: z
      .array(buyLine)
      .min(1, 'Add at least one ingredient')
      .max(100)
      .refine(once, 'An ingredient is listed twice'),
  })
  .strict();

export const goodsReceiptSchema = z
  .object({
    orderId: z.uuid().nullish(),
    /** Only for goods without an order; with one, the supplier is the order's. */
    supplierId: z.uuid().nullish(),
    billNo: z.string().trim().max(60).nullish(),
    note,
    /** The same ingredient may come twice, with two expiry dates. */
    lines: z
      .array(buyLine.extend({ expiresOn: date.nullish() }))
      .min(1, 'Enter what came in')
      .max(100),
  })
  .strict();

export const PURCHASE_STATUSES = ['ORDERED', 'PARTIAL', 'RECEIVED', 'CANCELLED'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

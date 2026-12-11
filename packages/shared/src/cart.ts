import { assertPaisa, percentOf, type Paisa } from './money.js';

export const ORDER_TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

/** One cart line as far as money is concerned. */
export interface PricedLine {
  /** Price of one unit including its size and add-ons, in paisa. */
  unitPaisa: Paisa;
  quantity: number;
  /** true / false from the dish; null follows the restaurant's pricesIncludeTax. */
  taxInclusive: boolean | null;
}

export type Discount = { kind: 'flat'; paisa: Paisa } | { kind: 'percent'; bp: number };

export interface TotalsInput {
  lines: PricedLine[];
  discount?: Discount | null;
  taxRateBp: number;
  /** Pass 0 for takeaway and delivery: service charge is a dine-in charge. */
  serviceChargeBp: number;
  pricesIncludeTax: boolean;
  /** Delivery only: added at the very end, so it carries no discount, service charge or tax. */
  deliveryCharge?: Paisa;
}

export interface Totals {
  itemCount: number;
  /** Sum of menu prices × quantity, as printed on the menu. */
  subtotal: Paisa;
  discount: Paisa;
  /** Value of the food after discount, without tax. Service charge is worked out on this. */
  netBeforeTax: Paisa;
  serviceCharge: Paisa;
  /** Tax added on top for exclusive prices plus tax already inside inclusive prices. */
  tax: Paisa;
  deliveryCharge: Paisa;
  total: Paisa;
}

/**
 * Shares `amount` out in proportion to `weights`, to the paisa, always adding back to `amount`.
 * Leftover paisa go to the largest fractional parts (ties: earlier entries first).
 */
export function allocate(amount: Paisa, weights: number[]): Paisa[] {
  assertPaisa(amount);
  const total = weights.reduce((a, w) => a + w, 0);
  if (total === 0) {
    if (amount !== 0) throw new Error('Cannot share an amount over zero weights');
    return weights.map(() => 0);
  }
  // BigInt: amount × weight can pass 2^53 for big bills.
  const A = BigInt(amount);
  const W = BigInt(total);
  const parts = weights.map((w, i) => {
    const raw = A * BigInt(w);
    return { i, share: raw / W, rest: raw % W };
  });
  let left = amount - parts.reduce((a, p) => a + Number(p.share), 0);
  const byRest = [...parts].sort((a, b) =>
    b.rest > a.rest ? 1 : b.rest < a.rest ? -1 : a.i - b.i,
  );
  for (const p of byRest) {
    if (left <= 0) break;
    p.share += 1n;
    left -= 1;
  }
  return parts.map((p) => Number(p.share));
}

/** The pre-tax part of a tax-inclusive amount, rounded half-up: 11600 at 16% -> 10000. */
export function amountBeforeTax(inclusive: Paisa, taxRateBp: number): Paisa {
  assertPaisa(inclusive);
  const d = 10000 + taxRateBp;
  return Math.floor((2 * inclusive * 10000 + d) / (2 * d));
}

/**
 * Bill totals, all in integer paisa.
 *
 *  1. subtotal       = Σ unit price × quantity
 *  2. discount       = flat amount or % of subtotal, never more than the subtotal; shared across
 *                      lines in proportion to their value so tax is charged on what is paid
 *  3. tax            = rate × discounted exclusive lines + tax inside discounted inclusive lines
 *  4. service charge = rate × food value after discount, before tax
 *  5. total          = discounted lines + tax on exclusive lines + service charge + delivery
 *
 * Tax is rounded once per group (exclusive / inclusive), not per line, so it matches
 * working the bill out by hand.
 */
export function calculateTotals(input: TotalsInput): Totals {
  const gross = input.lines.map((l) => {
    assertPaisa(l.unitPaisa);
    if (!Number.isInteger(l.quantity) || l.quantity < 1)
      throw new Error('Quantity must be 1 or more');
    return l.unitPaisa * l.quantity;
  });
  const subtotal = gross.reduce((a, g) => a + g, 0);

  let discount = 0;
  if (input.discount?.kind === 'flat') discount = input.discount.paisa;
  if (input.discount?.kind === 'percent') discount = percentOf(subtotal, input.discount.bp);
  assertPaisa(discount);
  discount = Math.max(0, Math.min(discount, subtotal));

  const shares = allocate(discount, gross);
  let exclusiveNet = 0;
  let inclusiveNet = 0;
  input.lines.forEach((l, i) => {
    const net = gross[i] - shares[i];
    if (l.taxInclusive ?? input.pricesIncludeTax) inclusiveNet += net;
    else exclusiveNet += net;
  });

  const exclusiveTax = percentOf(exclusiveNet, input.taxRateBp);
  const inclusiveTax = inclusiveNet - amountBeforeTax(inclusiveNet, input.taxRateBp);
  const netBeforeTax = exclusiveNet + inclusiveNet - inclusiveTax;
  const serviceCharge = percentOf(netBeforeTax, input.serviceChargeBp);
  const deliveryCharge = input.deliveryCharge ?? 0;
  assertPaisa(deliveryCharge);

  return {
    itemCount: input.lines.reduce((a, l) => a + l.quantity, 0),
    subtotal,
    discount,
    netBeforeTax,
    serviceCharge,
    tax: exclusiveTax + inclusiveTax,
    deliveryCharge,
    total: exclusiveNet + inclusiveNet + exclusiveTax + serviceCharge + deliveryCharge,
  };
}

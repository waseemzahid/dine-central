import {
  totalsWithPoints,
  type Discount,
  type OrderType,
  type PricedLine,
  type Totals,
} from '@dine/shared';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { PosSettings } from './menu';

export interface CartModifier {
  id: string;
  groupId: string;
  name: string;
  pricePaisa: number;
}

export interface CartLine {
  key: string;
  kind: 'item' | 'combo';
  /** Menu item id or combo id. */
  refId: string;
  name: string;
  variantId: string | null;
  variantName: string | null;
  modifiers: CartModifier[];
  /** One unit with its size and add-ons, in paisa. */
  unitPaisa: number;
  quantity: number;
  note: string;
  taxInclusive: boolean | null;
  /** For combos: what is inside, for the cart and later the KOT. */
  contents?: string[];
}

export interface Customer {
  name: string;
  phone: string;
  address: string;
}

/** The parts of a saved order that the till mirrors. */
export interface AttachedOrder {
  id: string;
  orderNo: number;
  type: OrderType;
  table: { id: string; label: string } | null;
  guests: number | null;
  customerName: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  dueAt: string | null;
  deliveryChargePaisa: number;
  discount: Discount | null;
}

interface CartState {
  /** The saved order on this till, if any. `lines` are then the new items not yet saved. */
  orderId: string | null;
  orderNo: number | null;
  orderType: OrderType;
  table: { id: string; label: string } | null;
  guests: number;
  customer: Customer;
  /** Pickup or promised time; null is as soon as possible. */
  dueAt: string | null;
  /** Null: the restaurant's usual delivery charge. */
  deliveryCharge: number | null;
  lines: CartLine[];
  discount: Discount | null;
  /** Key of the line touched last, so the cart can flash it. */
  lastKey: string | null;

  add: (line: Omit<CartLine, 'key'>) => void;
  replace: (key: string, line: Omit<CartLine, 'key'>) => void;
  setQuantity: (key: string, quantity: number) => void;
  setOrderType: (t: OrderType) => void;
  setTable: (table: CartState['table'], guests: number) => void;
  setCustomer: (c: Partial<Customer>) => void;
  setDelivery: (d: { dueAt?: string | null; deliveryCharge?: number }) => void;
  setDiscount: (d: Discount | null) => void;
  /** Open a saved order on the till (or refresh it). New items already in the cart stay. */
  attach: (o: AttachedOrder) => void;
  /** The new items were saved: empty the list, keep the order open. */
  clearDrafts: () => void;
  clear: () => void;
}

/** Two lines are "the same" when a second tap should just bump the quantity. */
const sameThing = (a: Omit<CartLine, 'key'>, b: Omit<CartLine, 'key'>) =>
  a.kind === b.kind &&
  a.refId === b.refId &&
  a.variantId === b.variantId &&
  a.note.trim() === b.note.trim() &&
  a.modifiers
    .map((m) => m.id)
    .sort()
    .join() ===
    b.modifiers
      .map((m) => m.id)
      .sort()
      .join();

const newKey = () => Math.random().toString(36).slice(2, 10);
const empty = {
  orderId: null,
  orderNo: null,
  orderType: 'DINE_IN' as OrderType,
  table: null,
  guests: 2,
  customer: { name: '', phone: '', address: '' },
  dueAt: null,
  deliveryCharge: null,
  lines: [],
  discount: null,
  lastKey: null,
};

/** The order being built on this till. Kept in the browser so a refresh loses nothing. */
export const useCart = create<CartState>()(
  persist(
    (set) => ({
      ...empty,
      add: (line) =>
        set((s) => {
          const same = s.lines.find((l) => sameThing(l, line));
          if (same) {
            return {
              lastKey: same.key,
              lines: s.lines.map((l) =>
                l.key === same.key
                  ? { ...l, quantity: Math.min(99, l.quantity + line.quantity) }
                  : l,
              ),
            };
          }
          const key = newKey();
          return { lastKey: key, lines: [...s.lines, { ...line, key }] };
        }),
      replace: (key, line) =>
        set((s) => ({
          lastKey: key,
          lines: s.lines.map((l) => (l.key === key ? { ...line, key } : l)),
        })),
      setQuantity: (key, quantity) =>
        set((s) => ({
          lastKey: key,
          lines:
            quantity <= 0
              ? s.lines.filter((l) => l.key !== key)
              : s.lines.map((l) =>
                  l.key === key ? { ...l, quantity: Math.min(99, quantity) } : l,
                ),
        })),
      setOrderType: (orderType) => set({ orderType }),
      setTable: (table, guests) => set({ table, guests }),
      setCustomer: (c) => set((s) => ({ customer: { ...s.customer, ...c } })),
      setDelivery: (d) => set(d),
      setDiscount: (discount) => set({ discount }),
      attach: (o) =>
        set({
          orderId: o.id,
          orderNo: o.orderNo,
          orderType: o.type,
          table: o.table,
          guests: o.guests ?? 2,
          customer: {
            name: o.customerName ?? '',
            phone: o.customerPhone ?? '',
            address: o.customerAddress ?? '',
          },
          dueAt: o.dueAt,
          deliveryCharge: o.type === 'DELIVERY' ? o.deliveryChargePaisa : null,
          discount: o.discount,
        }),
      clearDrafts: () => set({ lines: [], lastKey: null }),
      clear: () => set(empty),
    }),
    { name: 'dine-pos-cart' },
  ),
);

/**
 * Bill totals for the till: the saved order's lines (voids left out) plus the new ones.
 * Service charge applies to dine-in only, the delivery charge to deliveries only.
 */
export function cartTotals(
  lines: CartLine[],
  discount: Discount | null,
  orderType: OrderType,
  settings: PosSettings | undefined,
  saved: (PricedLine & { status: string })[] = [],
  deliveryCharge: number | null = null,
  /** Loyalty points on the bill and what one is worth (Day 32). */
  points: { asked: number; valuePaisa: number } = { asked: 0, valuePaisa: 0 },
): Totals & { points: number; pointsValue: number } {
  const input = {
    lines: [
      ...saved.filter((l) => l.status !== 'VOIDED'),
      ...lines.map((l) => ({
        unitPaisa: l.unitPaisa,
        quantity: l.quantity,
        taxInclusive: l.taxInclusive,
      })),
    ],
    discount,
    taxRateBp: settings?.taxRateBp ?? 0,
    serviceChargeBp: orderType === 'DINE_IN' ? (settings?.serviceChargeBp ?? 0) : 0,
    pricesIncludeTax: settings?.pricesIncludeTax ?? false,
    deliveryCharge:
      orderType === 'DELIVERY' ? (deliveryCharge ?? settings?.deliveryChargePaisa ?? 0) : 0,
  };
  // The same sum the server does when it prints the bill: points after the staff discount.
  const r = totalsWithPoints(input, points.asked, points.valuePaisa);
  return { ...r.totals, points: r.points, pointsValue: r.pointsValue };
}

import type {
  Discount,
  ItemStatus,
  KotStatus,
  OrderLineInput,
  OrderStatus,
  OrderType,
  Totals,
} from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { CartLine } from './cart';

/** GET /api/orders/:id */
export interface OrderLine {
  id: string;
  kind: 'ITEM' | 'COMBO';
  menuItemId: string | null;
  comboId: string | null;
  variantId: string | null;
  name: string;
  variantName: string | null;
  contents: string[];
  modifiers: { name: string; groupName: string; pricePaisa: number }[];
  unitPaisa: number;
  quantity: number;
  note: string | null;
  taxInclusive: boolean | null;
  status: ItemStatus;
  kotId: string | null;
  kotNo: number | null;
  addedBy: string;
  createdAt: string;
  voidReason: string | null;
  voidedBy: string | null;
}
export interface Order {
  id: string;
  orderNo: number;
  type: OrderType;
  status: OrderStatus;
  table: { id: string; label: string } | null;
  guests: number | null;
  customerName: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  guest: {
    id: string;
    allergies: string | null;
    isVip: boolean;
    /** Loyalty (Day 31): set once they joined. */
    loyaltyJoinedAt: string | null;
    points: number;
    lifetimePoints: number;
  } | null;
  /** Loyalty points asked for on this bill and what they take off (Day 32). */
  points: { asked: number; used: number; value: number };
  /** Pickup time, or when the delivery was promised. */
  dueAt: string | null;
  deliveryChargePaisa: number;
  rider: { id: string; name: string } | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  discount: Discount | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  heldAt: string | null;
  voidReason: string | null;
  items: OrderLine[];
  pendingCount: number;
  readyCount: number;
  /** The printed bill, if any (Day 11). */
  bill: OrderBill | null;
  totals: Totals;
  /** Only on create / add / send replies. */
  joined?: boolean;
  kotId?: string | null;
}

/** GET /api/orders */
export interface OrderSummary {
  id: string;
  orderNo: number;
  type: OrderType;
  status: OrderStatus;
  table: { id: string; label: string } | null;
  guests: number | null;
  customerName: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
  total: number;
  pendingCount: number;
  readyCount: number;
  bill: OrderBill | null;
}

export interface OrderBill {
  id: string;
  number: string;
  status: 'ISSUED' | 'PAID' | 'CANCELLED';
  total: number;
}

/** GET /api/kots */
export interface Kot {
  id: string;
  kotNo: number;
  status: KotStatus;
  orderId: string;
  orderNo: number;
  type: OrderType;
  table: string | null;
  guests: number | null;
  customerName: string | null;
  /** From the guest's profile (Day 20). */
  allergies: string | null;
  dueAt: string | null;
  sentBy: string;
  createdAt: string;
  startedAt: string | null;
  readyAt: string | null;
  servedAt: string | null;
  items: {
    id: string;
    name: string;
    variantName: string | null;
    quantity: number;
    note: string | null;
    contents: string[];
    modifiers: string[];
    status: ItemStatus;
    voidReason: string | null;
  }[];
}

export const ACTIVE_KOT: KotStatus[] = ['NEW', 'PREPARING', 'READY'];

/** Socket events keep these fresh; the interval is only a safety net if the socket drops. */
export const useOrder = (id: string | null) =>
  useQuery({
    queryKey: ['order', id],
    queryFn: () => api<Order>(`/orders/${id}`),
    enabled: !!id,
    refetchInterval: 60_000,
    retry: false,
  });

export const useOrders = () =>
  useQuery({
    queryKey: ['orders'],
    queryFn: () => api<OrderSummary[]>('/orders'),
    refetchInterval: 60_000,
  });

export const useKots = (scope: 'active' | 'done') =>
  useQuery({
    queryKey: ['kots', scope],
    queryFn: () => api<Kot[]>(`/kots${scope === 'done' ? '?scope=done' : ''}`),
    refetchInterval: 60_000,
  });

/** A cart line as the API wants it: ids only, the server prices it. */
export function toLineInput(l: CartLine): OrderLineInput {
  const note = l.note.trim() || undefined;
  return l.kind === 'combo'
    ? { kind: 'COMBO', comboId: l.refId, quantity: l.quantity, note }
    : {
        kind: 'ITEM',
        menuItemId: l.refId,
        variantId: l.variantId,
        modifierIds: l.modifiers.map((m) => m.id),
        quantity: l.quantity,
        note,
      };
}

/** How each kitchen status looks on the till, in the deck's "Live orders" colours. */
export const LINE_STATUS: Record<ItemStatus, { label: string; cls: string }> = {
  PENDING: { label: 'Not sent', cls: 'bg-sand text-muted' },
  NEW: { label: 'Sent', cls: 'bg-blue-50 text-blue-700' },
  PREPARING: { label: 'Cooking', cls: 'bg-amber-50 text-amber-700' },
  READY: { label: 'Ready', cls: 'bg-emerald-50 text-emerald-700' },
  SERVED: { label: 'Served', cls: 'bg-stone-100 text-stone-500' },
  VOIDED: { label: 'Void', cls: 'bg-red-50 text-red-600' },
};

/** "4 min", "1 h 05" since a time. */
export function since(iso: string, now = Date.now()) {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins} min`;
  return `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, '0')}`;
}

/** Where an order is: "Table T07", "Takeaway · Ayesha". */
export function orderPlace(o: {
  type: OrderType;
  table: { label: string } | string | null;
  customerName: string | null;
}) {
  if (o.type === 'DINE_IN') {
    const label = typeof o.table === 'string' ? o.table : o.table?.label;
    return label ? `Table ${label}` : 'Dine-in';
  }
  const kind = o.type === 'TAKEAWAY' ? 'Takeaway' : 'Delivery';
  return o.customerName ? `${kind} · ${o.customerName}` : kind;
}

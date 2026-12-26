import type { Access, InvoiceStatus, OrderType, PaymentMethod, Permission } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { create } from 'zustand';
import { ApiError, api } from './api';
import { setLanguagesAllowed } from './i18n';
import { useSession } from './session';

/** GET /api/invoices/:id */
export interface Invoice {
  id: string;
  number: string;
  invoiceNo: number;
  status: InvoiceStatus;
  orderId: string;
  orderNo: number;
  orderType: OrderType;
  table: string | null;
  guests: number | null;
  customerName: string | null;
  customerPhone: string | null;
  lines: {
    id: string;
    name: string;
    variantName: string | null;
    extras: string[];
    note: string | null;
    quantity: number;
    unitPaisa: number;
    amountPaisa: number;
  }[];
  itemCount: number;
  subtotal: number;
  discount: number;
  discountLabel: string | null;
  netBeforeTax: number;
  serviceCharge: number;
  serviceChargeBp: number;
  tax: number;
  deliveryCharge: number;
  address: string | null;
  taxRateBp: number;
  taxLabel: string;
  pricesIncludeTax: boolean;
  total: number;
  paid: number;
  refunded: number;
  balance: number;
  splitMode: 'NONE' | 'EQUAL' | 'ITEMS';
  splits: {
    id: string;
    position: number;
    label: string;
    amount: number;
    paid: number;
    balance: number;
    lines: { lineId: string; quantity: number; name: string }[];
  }[];
  payments: {
    id: string;
    kind: 'PAYMENT' | 'REFUND';
    method: PaymentMethod;
    amount: number;
    tip: number;
    tendered: number | null;
    change: number | null;
    reference: string | null;
    reason: string | null;
    splitId: string | null;
    takenBy: string;
    approvedBy: string | null;
    createdAt: string;
  }[];
  shareToken: string;
  printCount: number;
  billedBy: string;
  createdAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  restaurant: {
    name: string;
    phone: string | null;
    address: string | null;
    logoUrl: string | null;
    taxNumber: string | null;
    receiptHeader: string | null;
    receiptFooter: string | null;
    currencySymbol: string;
    timezone: string;
  };
  /** Only on a payment reply. */
  change?: number;
}

/** GET /api/invoices */
export interface InvoiceSummary {
  id: string;
  number: string;
  status: InvoiceStatus;
  orderId: string;
  orderNo: number;
  orderType: OrderType;
  table: string | null;
  customerName: string | null;
  total: number;
  paid: number;
  refunded: number;
  methods: PaymentMethod[];
  billedBy: string;
  createdAt: string;
  paidAt: string | null;
}

/** GET /api/shifts/:id and /current */
export interface ShiftReport {
  id: string;
  status: 'OPEN' | 'CLOSED';
  openedAt: string;
  openedBy: string;
  closedAt: string | null;
  closedBy: string | null;
  openingFloat: number;
  modes: {
    method: PaymentMethod;
    count: number;
    received: number;
    refunded: number;
    net: number;
    tips: number;
  }[];
  received: number;
  refunded: number;
  cash: {
    float: number;
    sales: number;
    refunds: number;
    /** Cash tips: in the drawer until they are paid out to the staff. */
    tips: number;
    payIns: number;
    payOuts: number;
    expected: number;
    counted: number | null;
    variance: number | null;
  };
  /** Cash riders have collected and not handed in (Day 22). */
  riders: { riderId: string; name: string; held: number; orders: number }[];
  movements: {
    id: string;
    kind: 'PAY_IN' | 'PAY_OUT';
    amount: number;
    reason: string;
    by: string;
    createdAt: string;
  }[];
  bills: {
    bills: number;
    subtotal: number;
    discount: number;
    serviceCharge: number;
    tax: number;
    deliveryCharge: number;
    total: number;
    unpaidBills: number;
    unpaidTotal: number;
    openOrders: number;
  };
  closeNote: string | null;
}

export const useInvoice = (id: string | null) =>
  useQuery({
    queryKey: ['invoice', id],
    queryFn: () => api<Invoice>(`/invoices/${id}`),
    enabled: !!id,
  });

export const usePaidToday = (enabled: boolean) =>
  useQuery({
    queryKey: ['invoices', 'paid'],
    queryFn: () => api<{ invoices: InvoiceSummary[] }>('/invoices?status=PAID'),
    enabled,
  });

/**
 * What the signed-in person may do, as the owner set it (Day 26). Asked again when the owner
 * changes something. The server decides in the end; this only hides what would be refused.
 */
export function useMe() {
  const userId = useSession((s) => s.session?.user.id);
  return useQuery({
    queryKey: ['me', userId],
    queryFn: async () => {
      const me = await api<{ permissions: Permission[]; access: Access }>('/auth/me');
      setLanguagesAllowed(me.access.features.includes('multiLanguage'));
      return me;
    },
    enabled: !!userId,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
}

export function useCan(permission: Permission) {
  const me = useMe();
  return me.data?.permissions.includes(permission) ?? false;
}

export const useCanPay = () => useCan('payment.take');

/** The open cash drawer, or null. Only staff who take money ask. */
export function useShift() {
  const canPay = useCanPay();
  const runsDrawer = useCan('drawer.manage');
  return useQuery({
    queryKey: ['shift'],
    queryFn: () => api<ShiftReport | null>('/shifts/current'),
    enabled: canPay || runsDrawer,
    refetchInterval: 60_000,
  });
}

/** Public link to the receipt PDF (served by the API at /api/public/receipts/:token). */
export const receiptLink = (token: string) => `${window.location.origin}/r/${token}`;

/** 07700 900123 -> 447700900123 for wa.me links. */
export { waNumber } from '@dine/shared';

// ───────────────────────── Manager approval ─────────────────────────

type PinRequest = {
  message: string;
  error: string | null;
  resolve: (pin: string | null) => void;
};

/** The PIN pad on screen (components/pos/ApprovalPad.tsx), if any. */
export const usePinRequest = create<{ request: PinRequest | null }>(() => ({ request: null }));

function askPin(message: string, error: string | null) {
  return new Promise<string | null>((resolve) =>
    usePinRequest.setState({ request: { message, error, resolve } }),
  );
}

/**
 * Runs an action that may need a manager's say-so. The first try goes without a PIN; if the
 * server answers APPROVAL_NEEDED (or the PIN was wrong) the PIN pad opens and the action is
 * tried again with the PIN. Returns null if the pad is cancelled.
 */
export async function withApproval<T>(run: (pin?: string) => Promise<T>): Promise<T | null> {
  let pin: string | undefined;
  for (;;) {
    try {
      return await run(pin);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.code !== 'APPROVAL_NEEDED' && e.code !== 'APPROVAL_PIN_WRONG') throw e;
      const next = await askPin(
        e.code === 'APPROVAL_NEEDED' ? e.message : 'Enter the PIN again',
        e.code === 'APPROVAL_PIN_WRONG' ? e.message : null,
      );
      if (next === null) return null;
      pin = next;
    }
  }
}

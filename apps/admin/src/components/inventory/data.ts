import {
  WASTE_LABEL,
  daysUntil,
  type PurchaseStatus,
  type StockState,
  type Unit,
  type WasteReason,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../lib/api';
import { dateLocale } from '../../lib/i18n';

/** Amounts here are in g, ml or pieces; `unit` is how the ingredient is bought. */
export interface StockItem {
  id: string;
  name: string;
  unit: Unit;
  costPaisa: number;
  stock: number;
  lowStock: number | null;
  state: StockState;
  started: boolean;
  valuePaisa: number;
}
export interface Lot {
  id: string;
  ingredientId: string;
  name: string;
  unit: Unit;
  left: number;
  valuePaisa: number;
  expiresOn: string;
  days: number;
  grnNo: number;
  supplier: string | null;
}
export interface Alerts {
  low: StockItem[];
  expiring: Lot[];
  warnDays: number;
  valuePaisa: number;
}
export interface Movement {
  id: string;
  name: string;
  unit: Unit;
  kind: 'OPENING' | 'SALE' | 'VOID' | 'RECEIVE' | 'WASTE' | 'COUNT';
  quantity: number;
  balance: number;
  valuePaisa: number;
  reason: WasteReason | 'VOIDED' | null;
  note: string | null;
  orderNo: number | null;
  dish: string | null;
  grnNo: number | null;
  supplier: string | null;
  by: string;
  createdAt: string;
}
export interface Report {
  from: string;
  to: string;
  valuePaisa: number;
  opening: number;
  bought: number;
  used: number;
  wasted: number;
  counted: number;
  reasons: { reason: WasteReason | 'VOIDED'; valuePaisa: number }[];
  items: (Pick<StockItem, 'id' | 'name' | 'unit' | 'stock' | 'costPaisa' | 'valuePaisa'> & {
    opening: number;
    bought: number;
    used: number;
    wasted: number;
    counted: number;
  })[];
}
export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  notes: string | null;
  boughtPaisa: number;
  lastAt: string | null;
}
export interface PurchaseOrder {
  id: string;
  poNo: number;
  supplier: { id: string; name: string; phone: string | null };
  status: PurchaseStatus;
  expectedOn: string | null;
  note: string | null;
  by: string;
  createdAt: string;
  totalPaisa: number;
  receivedPaisa: number;
  receipts: { grnNo: number; totalPaisa: number; createdAt: string }[];
  /** Amounts and prices in `unit`. */
  lines: {
    ingredientId: string;
    name: string;
    unit: Unit;
    quantity: number;
    received: number;
    costPaisa: number;
  }[];
}
export interface Receipt {
  id: string;
  grnNo: number;
  poNo: number | null;
  supplier: string | null;
  billNo: string | null;
  note: string | null;
  totalPaisa: number;
  by: string;
  createdAt: string;
  lines: {
    ingredientId: string;
    name: string;
    unit: Unit;
    quantity: number;
    costPaisa: number;
    expiresOn: string | null;
  }[];
}

// Stock moves with every sale, so these look again on their own.
const live = { refetchInterval: 30_000, staleTime: 0 } as const;
export const useStock = () =>
  useQuery({
    queryKey: ['inventory', 'stock'],
    queryFn: () => api<{ items: StockItem[]; valuePaisa: number }>('/stock'),
    ...live,
  });
export const useAlerts = () =>
  useQuery({
    queryKey: ['inventory', 'alerts'],
    queryFn: () => api<Alerts>('/stock/alerts'),
    ...live,
  });
export const useSuppliers = () =>
  useQuery({
    queryKey: ['inventory', 'suppliers'],
    queryFn: () => api<Supplier[]>('/purchasing/suppliers'),
  });

/** Runs a change, shows its error, and refreshes everything about inventory afterwards. */
export function useRun() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => unknown) {
    setError(null);
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['inventory'] });
    }
  }
  return { run, error, busy };
}

export const localToday = () => new Date().toLocaleDateString('en-CA');
/** "2026-12-11" or a time stamp -> "11 Dec 2026". */
export const showDate = (d: string) =>
  new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString(dateLocale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
export const showTime = (d: string) =>
  new Date(d).toLocaleString(dateLocale, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
export const expiryText = (days: number) =>
  days < -1
    ? `expired ${-days} days ago`
    : days === -1
      ? 'expired yesterday'
      : days === 0
        ? 'expires today'
        : days === 1
          ? 'expires tomorrow'
          : `expires in ${days} days`;
export const isLate = (o: PurchaseOrder) =>
  o.expectedOn !== null &&
  (o.status === 'ORDERED' || o.status === 'PARTIAL') &&
  daysUntil(o.expectedOn, localToday()) < 0;

export const wasteLabel = (r: WasteReason | 'VOIDED' | null) => (r ? WASTE_LABEL[r] : '');

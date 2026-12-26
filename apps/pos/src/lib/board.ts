import type { BoardStage } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { dateLocale } from './i18n';

/** One takeaway or delivery on the live board (GET /api/delivery/board, Day 21). */
export interface BoardOrder {
  id: string;
  orderNo: number;
  type: 'TAKEAWAY' | 'DELIVERY';
  stage: BoardStage;
  customerName: string | null;
  customerPhone: string | null;
  customerAddress: string | null;
  allergies: string | null;
  dueAt: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  rider: { id: string; name: string } | null;
  items: string[];
  total: number;
  /** Still to be paid. */
  balance: number;
  bill: { id: string; number: string; status: string; total: number } | null;
}
export interface Rider {
  id: string;
  name: string;
  phone: string | null;
  /** Deliveries on the way right now. */
  out: number;
  /** Cash collected and not handed in yet (Day 22). */
  held: number;
  heldOrders: number;
}

/** Order, kitchen and money events refetch it; the interval keeps the times honest. */
export const useBoard = () =>
  useQuery({
    queryKey: ['board'],
    queryFn: () => api<{ orders: BoardOrder[]; riders: Rider[] }>('/delivery/board'),
    refetchInterval: 60_000,
  });

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(dateLocale, { hour: 'numeric', minute: '2-digit' });

/** "8:30 pm" typed today; a time already past means tomorrow (an order just before midnight). */
export function dueFrom(hhmm: string): string | null {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (d.getTime() < Date.now() - 30 * 60_000) d.setDate(d.getDate() + 1);
  return d.toISOString();
}
export const timeValue = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

import type { PaymentMethod, ReservationSource, ReservationStatus } from '@dine/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, post } from './api';
import { useCart } from './cart';
import type { Order } from './orders';
import { dateLocale } from './i18n';

/** GET /api/reservations (Day 17) */
export interface Reservation {
  id: string;
  code: number;
  ref: string;
  guestName: string;
  guestPhone: string | null;
  partySize: number;
  startsAt: string;
  durationMin: number;
  endsAt: string;
  table: { id: string; label: string; capacity: number } | null;
  status: ReservationStatus;
  source: ReservationSource;
  notes: string | null;
  guest: { id: string; allergies: string | null; isVip: boolean } | null;
  order: { id: string; orderNo: number; status: string } | null;
  deposit: {
    paid: number;
    refunded: number;
    held: number;
    onBill: boolean;
    payments: {
      id: string;
      kind: 'PAYMENT' | 'REFUND';
      method: PaymentMethod;
      amount: number;
      reference: string | null;
      reason: string | null;
      takenBy: string;
      createdAt: string;
    }[];
  };
  next: ReservationStatus[];
  createdBy: string;
  createdAt: string;
  seatedAt: string | null;
  closedAt: string | null;
  cancelReason: string | null;
}

export interface BookingFilters {
  date: string;
  q: string;
  status: string;
  partyMin?: number;
  partyMax?: number;
}

export function useReservations(f: BookingFilters) {
  const qs = new URLSearchParams({ date: f.date });
  if (f.q.trim()) qs.set('q', f.q.trim());
  if (f.status) qs.set('status', f.status);
  if (f.partyMin) qs.set('partyMin', String(f.partyMin));
  if (f.partyMax) qs.set('partyMax', String(f.partyMax));
  return useQuery({
    queryKey: ['reservations', qs.toString()],
    queryFn: () => api<{ date: string; reservations: Reservation[] }>(`/reservations?${qs}`),
    refetchInterval: 60_000,
  });
}

/** Which tables are free for a stay (Day 19): the booking form warns before saving. */
export const useAvailability = (startsAt: string | null, durationMin?: number, except?: string) => {
  const qs = new URLSearchParams({
    startsAt: startsAt ?? '',
    ...(durationMin && { durationMin: String(durationMin) }),
    ...(except && { except }),
  }).toString();
  return useQuery({
    queryKey: ['reservations', 'availability', qs],
    queryFn: () =>
      api<{
        turnTimeMin: number;
        tables: { id: string; label: string; capacity: number; taken: string | null }[];
      }>(`/reservations/availability?${qs}`),
    enabled: !!startsAt,
    placeholderData: keepPreviousData,
    staleTime: 5_000,
  });
};

/** Today in the browser's time zone, as YYYY-MM-DD. */
export const localDay = (d = new Date()) => d.toLocaleDateString('en-CA');
export const shiftDay = (day: string, by: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + by);
  return localDay(d);
};
export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString(dateLocale, { hour: 'numeric', minute: '2-digit' });

export const STATUS_LOOK: Record<ReservationStatus, { label: string; cls: string }> = {
  PENDING: { label: 'Pending', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  CONFIRMED: { label: 'Confirmed', cls: 'bg-blue-50 text-blue-800 ring-blue-200' },
  SEATED: { label: 'Seated', cls: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  COMPLETED: { label: 'Completed', cls: 'bg-stone-100 text-stone-600 ring-stone-200' },
  NO_SHOW: { label: 'No-show', cls: 'bg-red-50 text-red-700 ring-red-200' },
  CANCELLED: { label: 'Cancelled', cls: 'bg-stone-100 text-stone-500 ring-stone-200' },
};

/**
 * Seats a booking (Day 17's one tap): the server opens an order on its table, and the till
 * takes that order straight into the order panel.
 */
export function useSeat() {
  const qc = useQueryClient();
  return async (booking: { id: string }, tableId?: string) => {
    const res = await post<{ reservation: Reservation; order: Order }>(
      `/reservations/${booking.id}/seat`,
      tableId ? { tableId } : {},
    );
    qc.setQueryData(['order', res.order.id], res.order);
    void qc.invalidateQueries({ queryKey: ['reservations'] });
    void qc.invalidateQueries({ queryKey: ['floor'] });
    void qc.invalidateQueries({ queryKey: ['orders'] });
    const cart = useCart.getState();
    if (!cart.lines.length) cart.clear();
    cart.attach(res.order);
    return res;
  };
}

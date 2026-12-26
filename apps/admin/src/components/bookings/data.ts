import type { Rect, ReservationSource, ReservationStatus, TableShape } from '@dine/shared';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { dateLocale } from '../../lib/i18n';

export interface TableRef {
  id: string;
  label: string;
  capacity: number;
}
/** What the list (GET /reservations) and the calendar (/reservations/calendar) both send. */
export interface BookingCore {
  id: string;
  ref: string;
  guestName: string;
  guestPhone: string | null;
  partySize: number;
  startsAt: string;
  durationMin: number;
  table: TableRef | null;
  status: ReservationStatus;
  source: ReservationSource;
  notes: string | null;
  guest: { id: string; allergies: string | null; isVip: boolean } | null;
  order: { orderNo: number } | null;
  next: ReservationStatus[];
  cancelReason: string | null;
}

/** The floor plan with every area and table (GET /floor/setup). */
export interface SetupTable extends TableRef, Rect {
  isActive: boolean;
  areaId: string;
  shape: TableShape;
  rotated: boolean;
}
/** A portion of a floor: a named box on its plan. */
export interface SetupZone extends Rect {
  id: string;
  name: string;
}
export interface SetupArea {
  id: string;
  name: string;
  sortOrder: number;
  planW: number;
  planH: number;
  zones: SetupZone[];
  tables: SetupTable[];
}
export const useFloorSetup = () =>
  useQuery({ queryKey: ['floor-setup'], queryFn: () => api<SetupArea[]>('/floor/setup') });

export const STATUS: Record<ReservationStatus, { label: string; pill: string; block: string }> = {
  PENDING: {
    label: 'Pending',
    pill: 'bg-amber-50 text-amber-800',
    block: 'border-amber-400 bg-amber-100 text-amber-950',
  },
  CONFIRMED: {
    label: 'Confirmed',
    pill: 'bg-blue-50 text-blue-800',
    block: 'border-blue-500 bg-blue-100 text-blue-950',
  },
  SEATED: {
    label: 'Seated',
    pill: 'bg-emerald-50 text-emerald-800',
    block: 'border-emerald-500 bg-emerald-100 text-emerald-950',
  },
  COMPLETED: {
    label: 'Completed',
    pill: 'bg-stone-100 text-stone-600',
    block: 'border-stone-400 bg-stone-100 text-stone-600',
  },
  NO_SHOW: {
    label: 'No-show',
    pill: 'bg-red-50 text-red-700',
    block: 'border-red-400 bg-red-50 text-red-700',
  },
  CANCELLED: {
    label: 'Cancelled',
    pill: 'bg-stone-100 text-stone-500',
    block: 'border-stone-300 bg-white text-stone-400 line-through',
  },
};
export const ACTION: Partial<Record<ReservationStatus, string>> = {
  CONFIRMED: 'Confirm',
  PENDING: 'Back to pending',
  CANCELLED: 'Cancel',
  NO_SHOW: 'No-show',
  COMPLETED: 'Complete',
};

export const isUpcoming = (b: { status: ReservationStatus }) =>
  b.status === 'PENDING' || b.status === 'CONFIRMED';

// Building a formatter is slow and a full calendar formats hundreds of dates: build once.
const DAY = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
const CLOCK = new Intl.DateTimeFormat(dateLocale, { hour: 'numeric', minute: '2-digit' });
/** YYYY-MM-DD in the browser's time zone. */
export const localDay = (d = new Date()) => DAY.format(d);
export const time = (d: string | number | Date) => CLOCK.format(new Date(d));
/** 90 -> "1 h 30 min" */
export const length = (min: number) =>
  [Math.floor(min / 60) && `${Math.floor(min / 60)} h`, min % 60 && `${min % 60} min`]
    .filter(Boolean)
    .join(' ');

/** After any change to a booking: the list, the calendar and the free-table check are stale. */
export function refreshBookings(qc: QueryClient) {
  for (const key of ['bookings', 'calendar', 'availability'])
    void qc.invalidateQueries({ queryKey: [key] });
}

import {
  formatPaisa,
  tillMethods,
  type Rect,
  type TableShape,
  type TableState,
  type Tag,
  type TillPaymentMethod,
} from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** GET /api/menu: what is on sale right now (sold-out dishes are already left out). */
export interface PosVariant {
  id: string;
  name: string;
  pricePaisa: number;
  isDefault: boolean;
}
export interface PosItem {
  id: string;
  /** Names typed in other languages (Premium). */
  translations?: unknown;
  categoryId: string;
  name: string;
  description: string | null;
  pricePaisa: number;
  imageUrl: string | null;
  taxInclusive: boolean | null;
  variants: PosVariant[];
  tags: Tag[];
  modifierGroupIds: string[];
}
export interface PosModifier {
  id: string;
  name: string;
  pricePaisa: number;
}
export interface PosModifierGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  modifiers: PosModifier[];
}
export interface PosCombo {
  id: string;
  name: string;
  description: string | null;
  pricePaisa: number;
  imageUrl: string | null;
  items: { name: string; imageUrl: string | null; variantName: string | null; quantity: number }[];
}
export interface PosSettings {
  currencySymbol: string;
  taxLabel: string;
  taxRateBp: number;
  serviceChargeBp: number;
  pricesIncludeTax: boolean;
  /** The usual delivery charge. */
  deliveryChargePaisa: number;
  /** The payment methods this restaurant takes, in till order. */
  paymentMethods: TillPaymentMethod[];
}
export interface PosMenu {
  settings: PosSettings;
  categories: { id: string; name: string; translations?: unknown; items: PosItem[] }[];
  modifierGroups: PosModifierGroup[];
  combos: PosCombo[];
}

/** Refetched every 30 s and on focus, so a dish marked sold out drops off the till quickly. */
export const useMenu = () =>
  useQuery({
    queryKey: ['pos-menu'],
    queryFn: () => api<PosMenu>('/menu'),
    refetchInterval: 30_000,
    staleTime: 10_000,
  });

/** GET /api/floor: the live table map (Day 16). */
export interface FloorTable extends Rect {
  id: string;
  label: string;
  capacity: number;
  shape: TableShape;
  rotated: boolean;
  /** Worked out by the server from the table's orders and bookings. */
  state: TableState;
  status: TableState;
  /** The order sitting at this table, if any. */
  order: {
    id: string;
    orderNo: number;
    status: 'OPEN' | 'HELD' | 'BILLED';
    guests: number | null;
    since: string;
    waiter: string;
    guestName: string | null;
    readyCount: number;
    billTotal: number | null;
  } | null;
  /** A booking starting within the hour (or up to half an hour late). */
  reservation: {
    id: string;
    code: number;
    guestName: string;
    partySize: number;
    startsAt: string;
    status: 'PENDING' | 'CONFIRMED';
    notes: string | null;
  } | null;
}
export interface FloorArea {
  id: string;
  name: string;
  /** The size of its plan in grid cells, and the portions drawn on it. */
  planW: number;
  planH: number;
  zones: (Rect & { id: string; name: string })[];
  tables: FloorTable[];
}
/** Live: order, booking and floor events refetch it; the interval is a safety net. */
export const useFloor = () =>
  useQuery({
    queryKey: ['floor'],
    queryFn: () => api<FloorArea[]>('/floor'),
    refetchInterval: 60_000,
  });

export function useMoney() {
  const symbol = useMenu().data?.settings.currencySymbol ?? '£';
  return (paisa: number) => formatPaisa(paisa, symbol);
}

/** The payment methods the till offers (settings → Payment methods in the back office). */
export function useTillMethods(): TillPaymentMethod[] {
  return tillMethods(useMenu().data?.settings.paymentMethods);
}

/** Rate in basis points as a label: 2000 -> "20%", 1250 -> "12.5%". */
export const pct = (bp: number) => `${bp / 100}%`;

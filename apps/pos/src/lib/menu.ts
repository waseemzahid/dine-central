import { formatPaisa, type Tag } from '@dine/shared';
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
  items: { name: string; variantName: string | null; quantity: number }[];
}
export interface PosSettings {
  currencySymbol: string;
  taxLabel: string;
  taxRateBp: number;
  serviceChargeBp: number;
  pricesIncludeTax: boolean;
}
export interface PosMenu {
  settings: PosSettings;
  categories: { id: string; name: string; items: PosItem[] }[];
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

export interface FloorArea {
  id: string;
  name: string;
  tables: {
    id: string;
    label: string;
    capacity: number;
    status: 'FREE' | 'OCCUPIED' | 'RESERVED' | 'BILL_PRINTED';
    /** The open order sitting at this table, if any. */
    order: {
      id: string;
      orderNo: number;
      guests: number | null;
      since: string;
      waiter: string;
      readyCount: number;
    } | null;
  }[];
}
export const useFloor = () =>
  useQuery({ queryKey: ['floor'], queryFn: () => api<FloorArea[]>('/floor') });

export function useMoney() {
  const symbol = useMenu().data?.settings.currencySymbol ?? 'Rs';
  return (paisa: number) => formatPaisa(paisa, symbol);
}

/** Rate in basis points as a label: 1600 -> "16%", 750 -> "7.5%". */
export const pct = (bp: number) => `${bp / 100}%`;

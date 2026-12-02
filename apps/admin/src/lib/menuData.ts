import { formatPaisa } from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import type { Category, Combo, MenuItem, ModifierGroup, Settings } from './types';

export const keys = {
  categories: ['categories'] as const,
  items: ['items'] as const,
  groups: ['modifier-groups'] as const,
  combos: ['combos'] as const,
  settings: ['settings'] as const,
};

export const useCategories = () =>
  useQuery({ queryKey: keys.categories, queryFn: () => api<Category[]>('/menu/categories') });
export const useItems = () =>
  useQuery({ queryKey: keys.items, queryFn: () => api<MenuItem[]>('/menu/items') });
export const useGroups = () =>
  useQuery({
    queryKey: keys.groups,
    queryFn: () => api<ModifierGroup[]>('/menu/modifier-groups'),
  });
export const useCombos = () =>
  useQuery({ queryKey: keys.combos, queryFn: () => api<Combo[]>('/menu/combos') });
export const useSettings = () =>
  useQuery({ queryKey: keys.settings, queryFn: () => api<Settings>('/settings') });

/** Refetch everything on the menu screen after a change. */
export function useRefreshMenu() {
  const qc = useQueryClient();
  return () =>
    Promise.all(
      [keys.categories, keys.items, keys.groups, keys.combos].map((queryKey) =>
        qc.invalidateQueries({ queryKey }),
      ),
    );
}

/** Formats paisa with the restaurant's currency symbol. */
export function useMoney() {
  const symbol = useSettings().data?.currencySymbol ?? 'Rs';
  return (paisa: number) => formatPaisa(paisa, symbol);
}

/** 45000 -> "450", 45050 -> "450.50": what a person types back into a price box. */
export const toRupeesText = (paisa: number) =>
  paisa % 100 === 0 ? String(paisa / 100) : (paisa / 100).toFixed(2);

export const matches = (q: string, ...texts: (string | null | undefined)[]) => {
  const needle = q.trim().toLowerCase();
  return !needle || texts.some((t) => t?.toLowerCase().includes(needle));
};

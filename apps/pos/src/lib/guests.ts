import type { GuestSource, GuestTag } from '@dine/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from './api';

/** A guest profile as GET /api/guests sends it (Day 20). */
export interface Guest {
  id: string;
  phone: string;
  name: string | null;
  birthday: string | null;
  anniversary: string | null;
  source: GuestSource;
  allergies: string | null;
  seatingPreference: string | null;
  notes: string | null;
  isVip: boolean;
  tags: GuestTag[];
  visits: number;
  lastVisitAt: string | null;
  spentPaisa: number;
  addresses: { id: string; label: string | null; address: string }[];
  /** Loyalty (Day 31): null until they join. */
  loyalty: { joinedAt: string; points: number; lifetimePoints: number } | null;
}

/** The value once it has stopped changing, so typing a number asks once, not eleven times. */
function useSettled<T>(value: T, ms = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** The guest behind a typed phone number, or a few suggestions while it is incomplete. */
export function useGuestLookup(typed: string) {
  const q = useSettled(typed.trim());
  const found = useQuery({
    queryKey: ['guests', 'lookup', q],
    queryFn: () =>
      api<{ guest: Guest | null; suggestions: Guest[] }>(
        `/guests/lookup?q=${encodeURIComponent(q)}`,
      ),
    enabled: q.length >= 3,
    placeholderData: keepPreviousData,
  });
  // An emptied box has no guest, whatever was found before.
  const on = typed.trim().length >= 3 && !found.isPlaceholderData;
  return {
    guest: on ? (found.data?.guest ?? null) : null,
    suggestions: typed.trim().length >= 3 ? (found.data?.suggestions ?? []) : [],
  };
}

export const TAG_LOOK: Record<GuestTag, string> = {
  VIP: 'bg-violet-100 text-violet-800',
  REGULAR: 'bg-emerald-50 text-emerald-800',
  NEW: 'bg-blue-50 text-blue-800',
  AT_RISK: 'bg-amber-100 text-amber-900',
};

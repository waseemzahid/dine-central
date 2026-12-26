import type { Access, Feature, Permission } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { setLanguagesAllowed } from './i18n';
import { useSession } from './session';

export interface Me {
  permissions: Permission[];
  /** What the restaurant's plan opens (Day 36). */
  access: Access;
  /** Whether the setup wizard was finished (Day 37). */
  onboarded: boolean;
}

export function useMe() {
  const userId = useSession((s) => s.session?.user.id);
  return useQuery({
    queryKey: ['me', userId],
    queryFn: async () => {
      const me = await api<Me>('/auth/me');
      setLanguagesAllowed(me.access.features.includes('multiLanguage'));
      return me;
    },
    enabled: !!userId,
    staleTime: 60_000,
  });
}

/**
 * What the signed-in person may do, as the owner set it (Day 26). The server decides in the end;
 * this only keeps screens out of sight that would answer "no".
 */
export function useCan() {
  const me = useMe();
  // Until the answer is here everything is shown, so the menu does not jump for the owner.
  return (...any: Permission[]) =>
    !me.data || any.length === 0 || any.some((p) => me.data.permissions.includes(p));
}

/** Whether the plan has a module. Shown as open until the answer is here. */
export function useHas() {
  const me = useMe();
  return (feature?: Feature) => !feature || !me.data || me.data.access.features.includes(feature);
}

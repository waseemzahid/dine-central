import type { Permission } from '@dine/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { useSession } from './session';

/**
 * What the signed-in person may do, as the owner set it (Day 26). The server decides in the end;
 * this only keeps screens out of sight that would answer "no".
 */
export function useCan() {
  const userId = useSession((s) => s.session?.user.id);
  const me = useQuery({
    queryKey: ['me', userId],
    queryFn: () => api<{ permissions: Permission[] }>('/auth/me'),
    enabled: !!userId,
    staleTime: 60_000,
  });
  // Until the answer is here everything is shown, so the menu does not jump for the owner.
  return (...any: Permission[]) =>
    !me.data || any.length === 0 || any.some((p) => me.data.permissions.includes(p));
}

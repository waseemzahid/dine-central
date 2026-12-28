import type { Role } from '@dine/shared';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface Session {
  user: { id: string; name: string; role: Role; email: string | null };
  restaurant: { id: string; name: string; slug: string };
  accessToken: string;
  refreshToken: string;
}

interface SessionState {
  session: Session | null;
  /** The till remembers its restaurant so staff only type a PIN. */
  tillSlug: string | null;
  setSession: (s: Session) => void;
  setTokens: (t: { accessToken: string; refreshToken: string }) => void;
  clear: () => void;
}

/**
 * The signed-in session, shared by the till (/pos) and the back office (/manage): both apps run on
 * the same address and read the same storage key, so signing in once covers both.
 * Keep this file identical in apps/pos and apps/admin.
 */
export const SESSION_KEY = 'dine-session';

export const useSession = create<SessionState>()(
  persist(
    (set) => ({
      session: null,
      tillSlug: null,
      setSession: (session) => set({ session, tillSlug: session.restaurant.slug }),
      setTokens: (tokens) =>
        set((state) => (state.session ? { session: { ...state.session, ...tokens } } : state)),
      clear: () => set({ session: null }),
    }),
    { name: SESSION_KEY },
  ),
);

// Another tab refreshed the tokens or signed out: pick that up, so this tab never sends a
// refresh token that has already been used (which would sign everyone out).
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === SESSION_KEY) void useSession.persist.rehydrate();
  });
}

import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { io, type Socket } from 'socket.io-client';
import { create } from 'zustand';
import { refreshTokens } from './api';
import { ACTIVE_KOT, type Kot, type Order } from './orders';
import { useSession } from './session';

/** Whether this screen is connected right now; drives the "Live" pill. */
export const useLive = create<{ online: boolean }>(() => ({ online: false }));

type Events = {
  'order:changed': { orderId: string; orderNo: number; tableId: string | null; status: string };
  'kot:new': Kot;
  'kot:changed': Kot;
  'menu:changed': Record<string, never>;
};
type Handler<E extends keyof Events> = (payload: Events[E]) => void;
const handlers = new Map<keyof Events, Set<Handler<never>>>();

/** Listen to a live event from a component (toasts, chimes). Returns the unsubscribe. */
export function onLive<E extends keyof Events>(event: E, fn: Handler<E>) {
  const set = handlers.get(event) ?? new Set();
  set.add(fn as Handler<never>);
  handlers.set(event, set);
  return () => void set.delete(fn as Handler<never>);
}
function emit<E extends keyof Events>(event: E, payload: Events[E]) {
  handlers.get(event)?.forEach((fn) => (fn as Handler<E>)(payload));
}

/** Puts a changed ticket into the kitchen board's cache, or takes it off when it's done. */
export function upsertKot(qc: QueryClient, kot: Kot) {
  qc.setQueryData<Kot[]>(['kots', 'active'], (old) => {
    if (!old) return old;
    const rest = old.filter((k) => k.id !== kot.id);
    if (!ACTIVE_KOT.includes(kot.status)) return rest;
    return [...rest, kot].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  });
  // The till showing this order flips its lines at once, before the full refetch lands.
  qc.setQueryData<Order>(['order', kot.orderId], (o) => {
    if (!o) return o;
    const byId = new Map(kot.items.map((i) => [i.id, i]));
    const items = o.items.map((i) => {
      const k = byId.get(i.id);
      return k ? { ...i, status: k.status, voidReason: k.voidReason } : i;
    });
    return { ...o, items, readyCount: items.filter((i) => i.status === 'READY').length };
  });
}

/**
 * One socket per signed-in screen. Events refresh the matching queries, so lists, the open
 * order and the kitchen board all update without anyone pressing refresh.
 */
export function useRealtime() {
  const qc = useQueryClient();
  const restaurantId = useSession((s) => s.session?.restaurant.id);

  useEffect(() => {
    if (!restaurantId) return;
    const options = {
      path: '/api/socket.io',
      transports: ['websocket'],
      auth: (cb: (data: object) => void) =>
        cb({ token: useSession.getState().session?.accessToken }),
    };
    // In development the socket goes through Vite's /api proxy. On Vercel, rewrites cannot
    // carry WebSockets, so the live connection goes straight to the API (VITE_SOCKET_URL).
    const url = import.meta.env.VITE_SOCKET_URL as string | undefined;
    const socket: Socket = url ? io(url, options) : io(options);

    socket.on('connect', () => {
      useLive.setState({ online: true });
      // Anything could have happened while we were away: catch up.
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['order'] });
      void qc.invalidateQueries({ queryKey: ['kots'] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
    });
    socket.on('disconnect', () => useLive.setState({ online: false }));
    // Network errors retry on their own (socket.active). A refused token does not: refresh
    // it and try again.
    socket.on('connect_error', async () => {
      useLive.setState({ online: false });
      if (!socket.active && (await refreshTokens())) socket.connect();
    });

    socket.on('order:changed', (p: Events['order:changed']) => {
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['order', p.orderId] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      emit('order:changed', p);
    });
    socket.on('kot:new', (kot: Kot) => {
      upsertKot(qc, kot);
      emit('kot:new', kot);
    });
    socket.on('kot:changed', (kot: Kot) => {
      upsertKot(qc, kot);
      void qc.invalidateQueries({ queryKey: ['kots', 'done'] });
      void qc.invalidateQueries({ queryKey: ['order', kot.orderId] });
      emit('kot:changed', kot);
    });
    socket.on('menu:changed', () => {
      void qc.invalidateQueries({ queryKey: ['pos-menu'] });
      emit('menu:changed', {});
    });

    return () => {
      socket.close();
      useLive.setState({ online: false });
    };
  }, [restaurantId, qc]);
}

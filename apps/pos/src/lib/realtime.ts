import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { io, type Socket } from 'socket.io-client';
import { create } from 'zustand';
import { api, refreshTokens } from './api';
import { ACTIVE_KOT, type Kot, type Order } from './orders';
import { useSession } from './session';

/** Whether this screen is connected right now; drives the "Live" pill. */
export const useLive = create<{ online: boolean }>(() => ({ online: false }));

type Events = {
  'order:changed': { orderId: string; orderNo: number; tableId: string | null; status: string };
  'shift:changed': Record<string, never>;
  'guest:changed': { id: string };
  'floor:changed': Record<string, never>;
  'reservation:changed': { id: string };
  'kot:new': Kot;
  'kot:changed': Kot;
  'menu:changed': Record<string, never>;
  'staff:changed': Record<string, never>;
  /** A guest sent an order from a table's QR code (Day 35). */
  'qr:new': { id: string; table: { id: string; label: string }; totalPaisa: number };
  'qr:decided': { id: string; status: string };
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

/** Applies one live event: refresh the matching queries, then tell listening components. */
function apply(qc: QueryClient, event: string, payload: unknown) {
  switch (event) {
    case 'order:changed': {
      const p = payload as Events['order:changed'];
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['order', p.orderId] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['board'] });
      emit('order:changed', p);
      break;
    }
    case 'kot:new': {
      const kot = payload as Kot;
      upsertKot(qc, kot);
      emit('kot:new', kot);
      break;
    }
    case 'kot:changed': {
      const kot = payload as Kot;
      upsertKot(qc, kot);
      void qc.invalidateQueries({ queryKey: ['kots', 'done'] });
      void qc.invalidateQueries({ queryKey: ['order', kot.orderId] });
      emit('kot:changed', kot);
      break;
    }
    case 'staff:changed':
      // The owner may have changed what this role can do.
      void qc.invalidateQueries({ queryKey: ['me'] });
      break;
    case 'menu:changed':
      void qc.invalidateQueries({ queryKey: ['pos-menu'] });
      void qc.invalidateQueries({ queryKey: ['sold-out'] });
      emit('menu:changed', {});
      break;
    case 'floor:changed':
      void qc.invalidateQueries({ queryKey: ['floor'] });
      break;
    case 'reservation:changed':
      // A booking changes what the map shows (reserved tables) as well as the list.
      void qc.invalidateQueries({ queryKey: ['reservations'] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      break;
    case 'shift:changed':
      // Money moved: the drawer totals and any open bill may have changed.
      void qc.invalidateQueries({ queryKey: ['shift'] });
      void qc.invalidateQueries({ queryKey: ['invoice'] });
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      void qc.invalidateQueries({ queryKey: ['board'] });
      break;
    case 'qr:new':
      void qc.invalidateQueries({ queryKey: ['qr-orders'] });
      emit('qr:new', payload as Events['qr:new']);
      break;
    case 'qr:decided':
      void qc.invalidateQueries({ queryKey: ['qr-orders'] });
      break;
    case 'guest:changed':
      void qc.invalidateQueries({ queryKey: ['guests'] });
      void qc.invalidateQueries({ queryKey: ['order'] });
      void qc.invalidateQueries({ queryKey: ['reservations'] });
      break;
  }
}

/** Anything could have happened while we were away: refetch what is on screen. */
function catchUp(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ['orders'] });
  void qc.invalidateQueries({ queryKey: ['order'] });
  void qc.invalidateQueries({ queryKey: ['kots'] });
  void qc.invalidateQueries({ queryKey: ['floor'] });
  void qc.invalidateQueries({ queryKey: ['board'] });
}

/**
 * Keeps a signed-in screen live. Events refresh the matching queries, so lists, the open
 * order and the kitchen board all update without anyone pressing refresh.
 *
 * Two transports, same events:
 *  - socket (default): one Socket.IO connection, for a long-lived API server (development).
 *  - poll (VITE_REALTIME=poll): asks GET /api/events every couple of seconds. Used on Vercel,
 *    where the API runs as serverless functions that cannot hold a socket open.
 */
export function useRealtime() {
  const qc = useQueryClient();
  const restaurantId = useSession((s) => s.session?.restaurant.id);

  useEffect(() => {
    if (!restaurantId) return;
    return import.meta.env.VITE_REALTIME === 'poll' ? startPolling(qc) : startSocket(qc);
  }, [restaurantId, qc]);
}

function startSocket(qc: QueryClient) {
  const socket: Socket = io({
    path: '/api/socket.io',
    transports: ['websocket'],
    auth: (cb: (data: object) => void) => cb({ token: useSession.getState().session?.accessToken }),
  });

  socket.on('connect', () => {
    useLive.setState({ online: true });
    catchUp(qc);
  });
  socket.on('disconnect', () => useLive.setState({ online: false }));
  // Network errors retry on their own (socket.active). A refused token does not: refresh
  // it and try again.
  socket.on('connect_error', async () => {
    useLive.setState({ online: false });
    if (!socket.active && (await refreshTokens())) socket.connect();
  });
  socket.onAny((event: string, payload: unknown) => apply(qc, event, payload));

  return () => {
    socket.close();
    useLive.setState({ online: false });
  };
}

/** How often to ask for news: quick while the screen is in view, slower in a background tab. */
const POLL_MS = 2000;
const POLL_HIDDEN_MS = 10000;
const POLL_RETRY_MS = 5000;

type Feed = {
  cursor: number;
  events: { id: number; event: string; payload: unknown }[];
  more?: boolean;
};

function startPolling(qc: QueryClient) {
  let cursor: number | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;

  const schedule = (ms: number) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => void tick(), ms);
  };

  async function tick() {
    if (stopped || busy) return;
    busy = true;
    let next = document.hidden ? POLL_HIDDEN_MS : POLL_MS;
    try {
      const feed = await api<Feed>(cursor === null ? '/events' : `/events?after=${cursor}`);
      if (stopped) return;
      const wasOffline = !useLive.getState().online;
      useLive.setState({ online: true });
      if (cursor === null || wasOffline) catchUp(qc);
      for (const e of feed.events) apply(qc, e.event, e.payload);
      cursor = feed.cursor;
      if (feed.more) next = 0; // a backlog: fetch the rest straight away
    } catch {
      useLive.setState({ online: false });
      next = POLL_RETRY_MS;
    } finally {
      busy = false;
    }
    schedule(next);
  }

  // Coming back to the tab: check at once instead of waiting out the slow interval.
  const onVisible = () => {
    if (!document.hidden) schedule(0);
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('online', onVisible);
  void tick();

  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('online', onVisible);
    useLive.setState({ online: false });
  };
}

import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { env } from '../env.js';
import { prisma } from './prisma.js';
import { verifyAccessToken } from './tokens.js';

/**
 * Live updates for tills and kitchen screens, two ways at once:
 *  - Socket.IO, one room per restaurant, when the API runs as a long-lived server (local dev).
 *  - The `realtime_events` table, read by GET /api/events. Serverless hosts (Vercel) cannot
 *    hold a socket open, so there the screens poll that endpoint every couple of seconds.
 *
 * Events (server -> clients):
 *   order:changed  { orderId, orderNo, tableId, status }   an order was created or changed
 *   kot:new        Kot                                     a ticket arrived in the kitchen
 *   kot:changed    Kot                                     a ticket or one of its lines moved
 *   menu:changed   {}                                      something was marked sold out / back
 */
export const SOCKET_PATH = '/api/socket.io';
export const roomFor = (restaurantId: string) => `restaurant:${restaurantId}`;

/** Events older than this are deleted; a screen that was away longer simply refetches. */
export const EVENT_TTL_MS = 60 * 60 * 1000;

let io: Server | null = null;

export function attachRealtime(http: HttpServer) {
  io = new Server(http, {
    path: SOCKET_PATH,
    cors: { origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()), credentials: true },
  });

  // The client sends its access token; an expired one is refused and the client refreshes.
  io.use((socket, next) => {
    try {
      const claims = verifyAccessToken(String(socket.handshake.auth?.token ?? ''));
      socket.data.restaurantId = claims.rid;
      socket.data.role = claims.role;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', (socket) => {
    void socket.join(roomFor(socket.data.restaurantId as string));
  });
  return io;
}

/** Tells every screen of one restaurant: sockets right away, polling screens on their next poll. */
export async function broadcast(restaurantId: string, event: string, payload: unknown) {
  io?.to(roomFor(restaurantId)).emit(event, payload);
  await prisma.realtimeEvent.create({
    data: { restaurantId, event, payload: (payload ?? {}) as object },
  });
  // Housekeeping now and then, so the table stays small without a scheduled job.
  if (Math.random() < 0.02) {
    await prisma.realtimeEvent.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - EVENT_TTL_MS) } },
    });
  }
}

export async function closeRealtime() {
  await io?.close();
  io = null;
}

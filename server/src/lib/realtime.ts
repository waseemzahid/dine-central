import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { env } from '../env.js';
import { verifyAccessToken } from './tokens.js';

/**
 * Socket.IO, one room per restaurant. Tills and kitchen screens join their restaurant's room
 * when they connect, and the API tells the room whenever an order or ticket changes.
 *
 * Events (server -> clients):
 *   order:changed  { orderId, orderNo, tableId, status }   an order was created or changed
 *   kot:new        Kot                                     a ticket arrived in the kitchen
 *   kot:changed    Kot                                     a ticket or one of its lines moved
 *   menu:changed   {}                                      something was marked sold out / back
 */
export const SOCKET_PATH = '/api/socket.io';
export const roomFor = (restaurantId: string) => `restaurant:${restaurantId}`;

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

/** Tells every screen of one restaurant. A no-op when sockets are not running (tests). */
export function broadcast(restaurantId: string, event: string, payload: unknown) {
  io?.to(roomFor(restaurantId)).emit(event, payload);
}

export async function closeRealtime() {
  await io?.close();
  io = null;
}

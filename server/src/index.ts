import { createServer } from 'node:http';
import { createApp } from './app.js';
import { env } from './env.js';
import { prisma } from './lib/prisma.js';
import { attachRealtime, closeRealtime } from './lib/realtime.js';

const server = createServer(createApp());
attachRealtime(server); // Socket.IO on /api/socket.io, one room per restaurant

server.listen(env.PORT, () => {
  console.log(`Dine Central API on http://localhost:${env.PORT}  (health: /api/health)`);
});

async function shutdown() {
  await closeRealtime();
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

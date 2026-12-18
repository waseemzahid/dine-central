import { createServer } from 'node:http';
import { createApp } from './app.js';
import { env } from './env.js';
import { fillSummaries } from './lib/daily.js';
import { runMessages } from './lib/message-jobs.js';
import { prisma } from './lib/prisma.js';
import { attachRealtime, closeRealtime } from './lib/realtime.js';

const server = createServer(createApp());
attachRealtime(server); // Socket.IO on /api/socket.io, one room per restaurant

server.listen(env.PORT, () => {
  console.log(`Dine Central API on http://localhost:${env.PORT}  (health: /api/health)`);
});

// The nightly job (Day 29), for a server that stays up. On Vercel a cron calls /api/cron. Every
// hour, because midnight is not the same moment for every restaurant; a full day costs nothing.
const nightly = setInterval(() => void fillSummaries().catch(console.error), 60 * 60_000);
nightly.unref();
// WhatsApp reminders, feedback and campaigns (Day 34): looked at every 30 seconds.
const messages = setInterval(() => void runMessages().catch(console.error), 30_000);
messages.unref();

async function shutdown() {
  clearInterval(nightly);
  clearInterval(messages);
  await closeRealtime();
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

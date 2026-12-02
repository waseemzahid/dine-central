import { Router } from 'express';
import { prisma } from '../lib/prisma.js';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  let database: 'ok' | 'down' = 'ok';
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    database = 'down';
  }
  res.status(database === 'ok' ? 200 : 503).json({
    status: database === 'ok' ? 'OK' : 'DEGRADED',
    database,
    uptime: Math.round(process.uptime()),
    time: new Date().toISOString(),
  });
});

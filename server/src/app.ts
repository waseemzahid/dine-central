import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './env.js';
import { storageRoot } from './lib/storage.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { authRouter } from './routes/auth.js';
import { healthRouter } from './routes/health.js';
import { comboRouter } from './routes/combos.js';
import { eventsRouter } from './routes/events.js';
import { floorRouter } from './routes/floor.js';
import { invoiceRouter } from './routes/invoices.js';
import { kotRouter } from './routes/kots.js';
import { menuRouter } from './routes/menu.js';
import { modifierRouter } from './routes/modifiers.js';
import { orderRouter } from './routes/orders.js';
import { publicRouter } from './routes/public.js';
import { reservationRouter } from './routes/reservations.js';
import { settingsRouter } from './routes/settings.js';
import { shiftRouter } from './routes/shifts.js';
import { staffRouter } from './routes/staff.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY); // see TRUST_PROXY in env.ts
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()), credentials: true }));
  app.use(express.json({ limit: '1mb' }));

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/staff', staffRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/menu/modifier-groups', modifierRouter);
  app.use('/api/menu/combos', comboRouter);
  app.use('/api/menu', menuRouter);
  app.use('/api/floor', floorRouter);
  app.use('/api/orders', orderRouter);
  app.use('/api/kots', kotRouter);
  app.use('/api/events', eventsRouter);
  app.use('/api/invoices', invoiceRouter);
  app.use('/api/shifts', shiftRouter);
  app.use('/api/reservations', reservationRouter);
  app.use('/api/public', publicRouter);
  // Dish photos stored on local disk (development). On Vercel they live in Vercel Blob. File names are random UUIDs, so a cached copy never goes stale.
  app.use(
    '/api/uploads',
    express.static(storageRoot, {
      index: false,
      fallthrough: false,
      immutable: true,
      maxAge: '365d',
    }),
  );

  app.use('/api', notFoundHandler);
  app.use(errorHandler);
  return app;
}

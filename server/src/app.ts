import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './env.js';
import { storageRoot } from './lib/storage.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { attendanceRouter } from './routes/attendance.js';
import { authRouter } from './routes/auth.js';
import { billingRouter } from './routes/billing.js';
import { cronRouter } from './routes/cron.js';
import { dashboardRouter } from './routes/dashboard.js';
import { healthRouter } from './routes/health.js';
import { comboRouter } from './routes/combos.js';
import { deliveryRouter } from './routes/delivery.js';
import { eventsRouter } from './routes/events.js';
import { floorRouter } from './routes/floor.js';
import { guestPublicRouter } from './routes/guest.js';
import { guestRouter } from './routes/guests.js';
import { loyaltyRouter } from './routes/loyalty.js';
import { marketingRouter } from './routes/marketing.js';
import { onboardingRouter } from './routes/onboarding.js';
import { platformRouter } from './routes/platform.js';
import { socialRouter } from './routes/social.js';
import { locationsRouter } from './routes/locations.js';
import { subscriptionRouter } from './routes/subscription.js';
import { qrRouter } from './routes/qr.js';
import { inventoryRouter } from './routes/inventory.js';
import { invoiceRouter } from './routes/invoices.js';
import { kotRouter } from './routes/kots.js';
import { menuRouter } from './routes/menu.js';
import { modifierRouter } from './routes/modifiers.js';
import { orderRouter } from './routes/orders.js';
import { purchasingRouter } from './routes/purchasing.js';
import { stockRouter } from './routes/stock.js';
import { publicRouter } from './routes/public.js';
import { reportRouter } from './routes/reports.js';
import { reservationRouter } from './routes/reservations.js';
import { settingsRouter } from './routes/settings.js';
import { shiftRouter } from './routes/shifts.js';
import { staffRouter } from './routes/staff.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY); // see TRUST_PROXY in env.ts
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()), credentials: true }));
  // The raw bytes are kept for checking the signature on WhatsApp's webhook calls (Day 33).
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as typeof req & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/staff', staffRouter);
  app.use('/api/attendance', attendanceRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/reports', reportRouter);
  app.use('/api/cron', cronRouter);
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
  app.use('/api/guests', guestRouter);
  app.use('/api/delivery', deliveryRouter);
  app.use('/api/inventory', inventoryRouter);
  app.use('/api/stock', stockRouter);
  app.use('/api/purchasing', purchasingRouter);
  app.use('/api/public', publicRouter);
  app.use('/api/public', guestPublicRouter);
  app.use('/api/loyalty', loyaltyRouter);
  app.use('/api/marketing', marketingRouter);
  app.use('/api/qr', qrRouter);
  app.use('/api/subscription', subscriptionRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/onboarding', onboardingRouter);
  app.use('/api/platform', platformRouter);
  app.use('/api/social', socialRouter);
  app.use('/api/locations', locationsRouter);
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

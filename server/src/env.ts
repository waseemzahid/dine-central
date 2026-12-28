import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  PIN_PEPPER: z.string().min(32, 'PIN_PEPPER must be at least 32 characters'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_DAYS: z.coerce.number().int().positive().default(30),
  CORS_ORIGIN: z.string().default('http://localhost:5173,http://localhost:5174'),
  /** Where dish photos are written when Vercel Blob (BLOB_READ_WRITE_TOKEN) is not set up. */
  UPLOAD_DIR: z.string().default('uploads'),
  /**
   * Vercel Cron sends this as a Bearer token to GET /api/cron/daily-summaries (Day 29).
   * Without it that address answers 404; reports then fill missing days themselves.
   */
  CRON_SECRET: z.string().min(16, 'CRON_SECRET must be at least 16 characters').optional(),
  /**
   * How many proxies sit in front of the API, so rate limits see the guest's real IP.
   * 1 = one proxy in front (Vercel, Nginx). 0 = none, the API is reached directly.
   */
  /**
   * Key for secrets saved in the database, such as a restaurant's WhatsApp token (Day 33).
   * Optional: PIN_PEPPER is used when it is not set. Changing it means pasting the tokens again.
   */
  SECRETS_KEY: z.string().min(32, 'SECRETS_KEY must be at least 32 characters').optional(),
  /**
   * The public address guests open (QR menu, loyalty card, feedback), used in WhatsApp links.
   * On Vercel it falls back to the deployment's own address.
   */
  PUBLIC_URL: z.string().url().optional(),
  /**
   * DineLume's own panel at /admin (Day 36). Both are needed, or it does not exist.
   * The password must be 12 characters or more; that is checked when signing in, so a short one
   * never stops the restaurants' tills from starting.
   */
  PLATFORM_ADMIN_EMAIL: z.string().optional(),
  PLATFORM_ADMIN_PASSWORD: z.string().optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
  /**
   * Card payments for DineLume plans (Stripe). With STRIPE_SECRET_KEY set, an owner's own
   * sign-up adds a card and pays £1 for the first month, then the chosen plan every month.
   * STRIPE_WEBHOOK_SECRET checks the calls Stripe makes to POST /api/billing/webhook.
   * Without them, sign-up starts the free trial as before.
   */
  STRIPE_SECRET_KEY: z.string().startsWith('sk_').optional(),
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_').optional(),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment variables (see server/.env.example):');
  console.error(z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;

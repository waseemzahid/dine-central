-- Payment methods set in DineLume's panel: bank transfer on or off, and Stripe keys (encrypted).
ALTER TABLE "platform_settings" ADD COLUMN "bank_transfer" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "stripe_secret_key" TEXT,
ADD COLUMN "stripe_webhook_secret" TEXT;

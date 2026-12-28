-- Card payments through Stripe: a first month for £1, then the chosen plan every month.
ALTER TYPE "SubscriptionStatus" ADD VALUE 'INCOMPLETE' BEFORE 'TRIAL';

ALTER TABLE "subscriptions" ADD COLUMN "stripe_customer_id" TEXT,
ADD COLUMN "stripe_subscription_id" TEXT;
CREATE UNIQUE INDEX "subscriptions_stripe_subscription_id_key" ON "subscriptions"("stripe_subscription_id");

ALTER TABLE "subscription_payments" ADD COLUMN "stripe_invoice_id" TEXT;
CREATE UNIQUE INDEX "subscription_payments_stripe_invoice_id_key" ON "subscription_payments"("stripe_invoice_id");

-- Inventory and food cost is in every plan.
UPDATE "plans" SET "features" = "features" || '{"inventory": true}'::jsonb WHERE "code" = 'BASIC';

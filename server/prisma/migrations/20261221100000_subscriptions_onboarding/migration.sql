-- CreateEnum
CREATE TYPE "SubPaymentMethod" AS ENUM ('BANK', 'JAZZCASH', 'EASYPAISA', 'CASH');

-- CreateEnum
CREATE TYPE "SubPaymentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "restaurants" ADD COLUMN     "onboarded_at" TIMESTAMP(3),
ADD COLUMN     "setup_step" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "subscription_payments" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "plan_id" TEXT NOT NULL,
    "months" INTEGER NOT NULL,
    "amount_paisa" INTEGER NOT NULL,
    "method" "SubPaymentMethod" NOT NULL,
    "reference" TEXT,
    "status" "SubPaymentStatus" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "submitted_by_id" TEXT,
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "period_start" TIMESTAMP(3),
    "period_end" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "payment_info" TEXT NOT NULL DEFAULT '',
    "support_phone" TEXT NOT NULL DEFAULT '',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "subscription_payments_restaurant_id_created_at_idx" ON "subscription_payments"("restaurant_id", "created_at");

-- CreateIndex
CREATE INDEX "subscription_payments_status_idx" ON "subscription_payments"("status");

-- AddForeignKey
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_payments" ADD CONSTRAINT "subscription_payments_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Restaurants that are already here do not need the setup wizard.
UPDATE "restaurants" SET "onboarded_at" = (now() AT TIME ZONE 'utc');

-- Trials start to count now. Everyone already here gets a fresh 14 days, so nobody is locked
-- out on the day this is released.
UPDATE "subscriptions" SET "trial_ends_at" = (now() AT TIME ZONE 'utc') + interval '14 days'
WHERE "status" = 'TRIAL';
INSERT INTO "subscriptions" ("id", "restaurant_id", "plan_id", "status", "trial_ends_at", "updated_at")
SELECT gen_random_uuid()::text, r."id", p."id", 'TRIAL',
       (now() AT TIME ZONE 'utc') + interval '14 days', (now() AT TIME ZONE 'utc')
FROM "restaurants" r JOIN "plans" p ON p."code" = 'BASIC'
WHERE NOT EXISTS (SELECT 1 FROM "subscriptions" s WHERE s."restaurant_id" = r."id");

-- Dine Central's own demo restaurant is shown to clients: Pro, with no end date.
UPDATE "subscriptions" s
SET "status" = 'ACTIVE', "plan_id" = p."id", "trial_ends_at" = NULL, "current_period_end" = NULL
FROM "restaurants" r, "plans" p
WHERE r."id" = s."restaurant_id" AND r."slug" = 'demo' AND p."code" = 'PRO';

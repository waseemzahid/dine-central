-- CreateEnum
CREATE TYPE "BusinessType" AS ENUM ('RESTAURANT', 'CAFE');

-- AlterTable
ALTER TABLE "restaurants" ADD COLUMN "business_type" "BusinessType" NOT NULL DEFAULT 'RESTAURANT';

-- AlterTable
ALTER TABLE "users" ADD COLUMN "setup_token_hash" TEXT,
ADD COLUMN "setup_token_expires_at" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "users_setup_token_hash_key" ON "users"("setup_token_hash");

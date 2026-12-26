-- CreateEnum
CREATE TYPE "SocialPostStatus" AS ENUM ('DRAFT', 'PLANNED', 'POSTED');

-- AlterTable
ALTER TABLE "restaurants" ADD COLUMN     "parent_id" TEXT;

-- CreateTable
CREATE TABLE "social_posts" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "platforms" TEXT[],
    "caption" TEXT NOT NULL,
    "image_url" TEXT,
    "menu_item_id" TEXT,
    "scheduled_at" TIMESTAMP(3) NOT NULL,
    "status" "SocialPostStatus" NOT NULL DEFAULT 'PLANNED',
    "posted_at" TIMESTAMP(3),
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_posts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "social_posts_restaurant_id_scheduled_at_idx" ON "social_posts"("restaurant_id", "scheduled_at");

-- AddForeignKey
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

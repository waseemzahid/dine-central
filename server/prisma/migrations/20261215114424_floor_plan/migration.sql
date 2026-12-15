-- CreateEnum
CREATE TYPE "TableShape" AS ENUM ('SQUARE', 'ROUND');

-- AlterTable
ALTER TABLE "floor_areas" ADD COLUMN     "plan_h" INTEGER NOT NULL DEFAULT 14,
ADD COLUMN     "plan_w" INTEGER NOT NULL DEFAULT 24;

-- AlterTable
ALTER TABLE "tables" ADD COLUMN     "pos_x" INTEGER,
ADD COLUMN     "pos_y" INTEGER,
ADD COLUMN     "rotated" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shape" "TableShape" NOT NULL DEFAULT 'SQUARE';

-- CreateTable
CREATE TABLE "floor_zones" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "area_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "pos_x" INTEGER NOT NULL,
    "pos_y" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "floor_zones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "floor_zones_restaurant_id_idx" ON "floor_zones"("restaurant_id");

-- CreateIndex
CREATE INDEX "floor_zones_area_id_idx" ON "floor_zones"("area_id");

-- AddForeignKey
ALTER TABLE "floor_zones" ADD CONSTRAINT "floor_zones_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "floor_zones" ADD CONSTRAINT "floor_zones_area_id_fkey" FOREIGN KEY ("area_id") REFERENCES "floor_areas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

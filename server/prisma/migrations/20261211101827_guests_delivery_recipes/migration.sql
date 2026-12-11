-- CreateEnum
CREATE TYPE "GuestSource" AS ENUM ('PHONE', 'WALK_IN', 'ONLINE', 'REFERRAL', 'SOCIAL');

-- CreateEnum
CREATE TYPE "Unit" AS ENUM ('KG', 'G', 'L', 'ML', 'PCS');

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "delivery_charge" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "delivered_at" TIMESTAMP(3),
ADD COLUMN     "delivery_charge_paisa" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "dispatched_at" TIMESTAMP(3),
ADD COLUMN     "due_at" TIMESTAMP(3),
ADD COLUMN     "guest_id" TEXT,
ADD COLUMN     "rider_id" TEXT;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "rider_id" TEXT,
ADD COLUMN     "settled_at" TIMESTAMP(3),
ADD COLUMN     "settled_by_id" TEXT;

-- AlterTable
ALTER TABLE "reservations" ADD COLUMN     "guest_id" TEXT;

-- AlterTable
ALTER TABLE "settings" ADD COLUMN     "delivery_charge_paisa" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "guests" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "birthday" DATE,
    "anniversary" DATE,
    "source" "GuestSource" NOT NULL DEFAULT 'WALK_IN',
    "allergies" TEXT,
    "seating_preference" TEXT,
    "notes" TEXT,
    "is_vip" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guest_addresses" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "guest_id" TEXT NOT NULL,
    "label" TEXT,
    "address" TEXT NOT NULL,
    "last_used_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guest_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingredients" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit" "Unit" NOT NULL,
    "cost_paisa" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ingredients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recipe_lines" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "menu_item_id" TEXT NOT NULL,
    "variant_id" TEXT,
    "ingredient_id" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "unit" "Unit" NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "recipe_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "guests_restaurant_id_phone_key" ON "guests"("restaurant_id", "phone");

-- CreateIndex
CREATE INDEX "guest_addresses_guest_id_idx" ON "guest_addresses"("guest_id");

-- CreateIndex
CREATE INDEX "ingredients_restaurant_id_idx" ON "ingredients"("restaurant_id");

-- CreateIndex
CREATE INDEX "recipe_lines_menu_item_id_idx" ON "recipe_lines"("menu_item_id");

-- CreateIndex
CREATE INDEX "recipe_lines_ingredient_id_idx" ON "recipe_lines"("ingredient_id");

-- CreateIndex
CREATE INDEX "orders_guest_id_idx" ON "orders"("guest_id");

-- CreateIndex
CREATE INDEX "orders_restaurant_id_type_created_at_idx" ON "orders"("restaurant_id", "type", "created_at");

-- CreateIndex
CREATE INDEX "payments_rider_id_settled_at_idx" ON "payments"("rider_id", "settled_at");

-- CreateIndex
CREATE INDEX "reservations_guest_id_idx" ON "reservations"("guest_id");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_settled_by_id_fkey" FOREIGN KEY ("settled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guests" ADD CONSTRAINT "guests_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_addresses" ADD CONSTRAINT "guest_addresses_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_addresses" ADD CONSTRAINT "guest_addresses_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "item_variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_ingredient_id_fkey" FOREIGN KEY ("ingredient_id") REFERENCES "ingredients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Guests for the orders and bookings taken before guest profiles existed
-- Same rules as normalizePhone() in packages/shared: digits only, +92 / 0092 / 92 become 0.
UPDATE "orders" SET "customer_phone" =
  regexp_replace(regexp_replace(regexp_replace("customer_phone", '[^0-9+]', '', 'g'), '^(\+92|0092)', '0'), '^92([0-9]{10})$', '0\1')
  WHERE "customer_phone" IS NOT NULL;
UPDATE "reservations" SET "guest_phone" =
  regexp_replace(regexp_replace(regexp_replace("guest_phone", '[^0-9+]', '', 'g'), '^(\+92|0092)', '0'), '^92([0-9]{10})$', '0\1')
  WHERE "guest_phone" IS NOT NULL;

INSERT INTO "guests" ("id", "restaurant_id", "phone", "name", "source", "created_at")
SELECT gen_random_uuid()::text, x.restaurant_id, x.phone,
       (array_agg(x.name ORDER BY x.at DESC) FILTER (WHERE x.name IS NOT NULL AND x.name <> ''))[1],
       (array_agg(x.source ORDER BY x.at))[1]::"GuestSource", MIN(x.at)
FROM (
  SELECT restaurant_id, customer_phone AS phone, customer_name AS name, created_at AS at,
         CASE WHEN type = 'DELIVERY' THEN 'PHONE' ELSE 'WALK_IN' END AS source FROM "orders"
  UNION ALL
  SELECT restaurant_id, guest_phone, guest_name, created_at, source::text FROM "reservations"
) x
WHERE length(x.phone) >= 7
GROUP BY x.restaurant_id, x.phone;

UPDATE "orders" o SET "guest_id" = g.id FROM "guests" g
  WHERE g.restaurant_id = o.restaurant_id AND g.phone = o.customer_phone;
UPDATE "reservations" r SET "guest_id" = g.id FROM "guests" g
  WHERE g.restaurant_id = r.restaurant_id AND g.phone = r.guest_phone;

INSERT INTO "guest_addresses" ("id", "restaurant_id", "guest_id", "address", "last_used_at")
SELECT gen_random_uuid()::text, restaurant_id, guest_id, MIN(customer_address), MAX(created_at)
FROM "orders"
WHERE guest_id IS NOT NULL AND type = 'DELIVERY' AND customer_address IS NOT NULL
GROUP BY restaurant_id, guest_id, lower(customer_address);

-- Old paid takeaways and deliveries are long gone: keep them off the new live board.
UPDATE "orders" SET "delivered_at" = "updated_at" WHERE "type" <> 'DINE_IN' AND "status" = 'PAID';

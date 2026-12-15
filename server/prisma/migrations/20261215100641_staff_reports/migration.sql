-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "tip" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "roster_shifts" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "start_min" INTEGER NOT NULL,
    "end_min" INTEGER NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roster_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "clock_in" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clock_out" TIMESTAMP(3),
    "corrected" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "attendance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "by_id" TEXT NOT NULL,
    "approved_by_id" TEXT,
    "order_id" TEXT,
    "order_no" INTEGER,
    "invoice_no" TEXT,
    "summary" TEXT NOT NULL,
    "amount_paisa" INTEGER,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_summaries" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "sales" INTEGER NOT NULL,
    "bills" INTEGER NOT NULL,
    "guests" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "version" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_summaries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "roster_shifts_restaurant_id_date_idx" ON "roster_shifts"("restaurant_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "roster_shifts_user_id_date_start_min_key" ON "roster_shifts"("user_id", "date", "start_min");

-- CreateIndex
CREATE INDEX "attendance_restaurant_id_clock_in_idx" ON "attendance"("restaurant_id", "clock_in");

-- CreateIndex
CREATE INDEX "attendance_user_id_clock_out_idx" ON "attendance"("user_id", "clock_out");

-- CreateIndex
CREATE INDEX "audit_logs_restaurant_id_created_at_idx" ON "audit_logs"("restaurant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "daily_summaries_restaurant_id_date_key" ON "daily_summaries"("restaurant_id", "date");

-- AddForeignKey
ALTER TABLE "roster_shifts" ADD CONSTRAINT "roster_shifts_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_shifts" ADD CONSTRAINT "roster_shifts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_by_id_fkey" FOREIGN KEY ("by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_summaries" ADD CONSTRAINT "daily_summaries_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The activity log starts with what earlier orders already remember: voids, discounts, refunds
-- and reopened bills. Who approved a void was not kept before this day.
INSERT INTO "audit_logs" ("id", "restaurant_id", "action", "by_id", "order_id", "order_no", "summary", "amount_paisa", "reason", "created_at")
SELECT gen_random_uuid()::text, i.restaurant_id, 'ITEM_VOID', i.voided_by_id, i.order_id, o.order_no,
       i.quantity || ' x ' || i.name || COALESCE(' (' || i.variant_name || ')', ''),
       i.unit_paisa * i.quantity, i.void_reason, i.voided_at
FROM "order_items" i JOIN "orders" o ON o.id = i.order_id
WHERE i.voided_by_id IS NOT NULL AND i.voided_at IS NOT NULL
  AND NOT (o.voided_at IS NOT NULL AND i.voided_at = o.voided_at);

INSERT INTO "audit_logs" ("id", "restaurant_id", "action", "by_id", "order_id", "order_no", "summary", "amount_paisa", "reason", "created_at")
SELECT gen_random_uuid()::text, o.restaurant_id, 'ORDER_VOID', o.voided_by_id, o.id, o.order_no,
       'Whole order',
       (SELECT SUM(i.unit_paisa * i.quantity)::int FROM "order_items" i WHERE i.order_id = o.id AND i.voided_at = o.voided_at),
       o.void_reason, o.voided_at
FROM "orders" o WHERE o.voided_by_id IS NOT NULL AND o.voided_at IS NOT NULL;

INSERT INTO "audit_logs" ("id", "restaurant_id", "action", "by_id", "approved_by_id", "order_id", "order_no", "invoice_no", "summary", "amount_paisa", "created_at")
SELECT gen_random_uuid()::text, v.restaurant_id, 'DISCOUNT', v.billed_by_id, NULLIF(v.discount_approved_by_id, v.billed_by_id),
       v.order_id, v.order_no, v.number, COALESCE(v.discount_label, 'Discount'), v.discount, v.created_at
FROM "invoices" v WHERE v.discount > 0 AND v.status <> 'CANCELLED';

INSERT INTO "audit_logs" ("id", "restaurant_id", "action", "by_id", "approved_by_id", "order_id", "order_no", "invoice_no", "summary", "amount_paisa", "reason", "created_at")
SELECT gen_random_uuid()::text, p.restaurant_id, CASE WHEN p.invoice_id IS NULL THEN 'DEPOSIT_REFUND' ELSE 'REFUND' END,
       p.taken_by_id, NULLIF(p.approved_by_id, p.taken_by_id), v.order_id, v.order_no, v.number,
       CASE WHEN p.invoice_id IS NULL THEN 'Booking deposit' ELSE 'Refund on ' || v.number END,
       p.amount, p.reason, p.created_at
FROM "payments" p LEFT JOIN "invoices" v ON v.id = p.invoice_id WHERE p.kind = 'REFUND';

INSERT INTO "audit_logs" ("id", "restaurant_id", "action", "by_id", "order_id", "order_no", "invoice_no", "summary", "amount_paisa", "reason", "created_at")
SELECT gen_random_uuid()::text, v.restaurant_id, 'BILL_REOPEN', v.cancelled_by_id, v.order_id, v.order_no, v.number,
       'Bill ' || v.number || ' cancelled', v.total, v.cancel_reason, v.cancelled_at
FROM "invoices" v WHERE v.status = 'CANCELLED' AND v.cancelled_by_id IS NOT NULL AND v.cancelled_at IS NOT NULL;

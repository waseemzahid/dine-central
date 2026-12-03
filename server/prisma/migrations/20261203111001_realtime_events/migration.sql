-- CreateTable
CREATE TABLE "realtime_events" (
    "id" SERIAL NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "realtime_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "realtime_events_restaurant_id_id_idx" ON "realtime_events"("restaurant_id", "id");

-- CreateIndex
CREATE INDEX "realtime_events_created_at_idx" ON "realtime_events"("created_at");

-- AddForeignKey
ALTER TABLE "realtime_events" ADD CONSTRAINT "realtime_events_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

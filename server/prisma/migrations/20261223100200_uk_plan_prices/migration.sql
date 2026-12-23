-- DineLume now charges in pounds. Plans still at the old rupee placeholders (Rs 5,000 and
-- Rs 12,000 a month) move to the pound placeholders; a price DineLume set by hand is left alone.
UPDATE "plans" SET "price_paisa" = 4900 WHERE "code" = 'BASIC' AND "price_paisa" = 500000;
UPDATE "plans" SET "price_paisa" = 9900 WHERE "code" = 'PRO' AND "price_paisa" = 1200000;

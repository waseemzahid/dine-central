-- New restaurants start in pounds, with 20% VAT included in menu prices, on London time.
-- Existing restaurants keep their own currency and tax settings.
ALTER TABLE "settings"
  ALTER COLUMN "currency" SET DEFAULT 'GBP',
  ALTER COLUMN "currency_symbol" SET DEFAULT '£',
  ALTER COLUMN "tax_label" SET DEFAULT 'VAT',
  ALTER COLUMN "tax_rate_bp" SET DEFAULT 2000,
  ALTER COLUMN "prices_include_tax" SET DEFAULT true,
  ALTER COLUMN "timezone" SET DEFAULT 'Europe/London',
  ALTER COLUMN "earn_paisa_per_point" SET DEFAULT 100,
  ALTER COLUMN "point_value_paisa" SET DEFAULT 5;

-- The payment methods the till offers, in order.
ALTER TABLE "settings"
  ADD COLUMN "payment_methods" TEXT[] DEFAULT ARRAY['CASH', 'CARD', 'AMEX', 'APPLE_PAY', 'GOOGLE_PAY', 'PAY_BY_BANK', 'GIFT_CARD']::TEXT[];

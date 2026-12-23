-- DineLume moves to the UK: UK payment methods and wallets. JazzCash and EasyPaisa stay so old
-- bills keep their method. (New enum values are committed here, before the next migration uses them.)
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'AMEX';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'APPLE_PAY';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'GOOGLE_PAY';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'SAMSUNG_PAY';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'PAYPAL';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'KLARNA';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'CLEARPAY';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'PAY_BY_BANK';
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'GIFT_CARD';

ALTER TYPE "SubPaymentMethod" ADD VALUE IF NOT EXISTS 'CARD';
ALTER TYPE "SubPaymentMethod" ADD VALUE IF NOT EXISTS 'PAYPAL';

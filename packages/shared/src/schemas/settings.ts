import { z } from 'zod';

/** Basis points: 1600 = 16.00%. Capped at 100%. */
const basisPoints = z.number().int().min(0).max(10000);

export const updateSettingsSchema = z
  .object({
    currency: z.string().trim().length(3).toUpperCase(),
    currencySymbol: z.string().trim().min(1).max(5),
    taxLabel: z.string().trim().min(1).max(20),
    taxRateBp: basisPoints,
    cardTaxRateBp: basisPoints.nullable(),
    serviceChargeBp: basisPoints,
    pricesIncludeTax: z.boolean(),
    timezone: z.string().trim().min(1),
    receiptHeader: z.string().max(500).nullable(),
    receiptFooter: z.string().max(500).nullable(),
    invoicePrefix: z.string().trim().max(10),
    taxNumber: z.string().trim().max(40).nullable(),
    /** How long a party keeps a table, used for new bookings and the double-booking rule. */
    turnTimeMin: z.number().int().min(15).max(600),
    /** The usual delivery charge; the till can change it on an order. */
    deliveryChargePaisa: z.number().int().min(0).max(10_000_000),
  })
  .partial()
  .strict();
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

/** The restaurant's own details, printed at the top of every receipt. */
export const updateRestaurantSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    phone: z.string().trim().max(30).nullable(),
    address: z.string().trim().max(200).nullable(),
    city: z.string().trim().max(60).nullable(),
  })
  .partial()
  .strict();
export type UpdateRestaurantInput = z.infer<typeof updateRestaurantSchema>;

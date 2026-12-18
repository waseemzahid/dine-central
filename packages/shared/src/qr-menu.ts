import { z } from 'zod';

// ───────────────────────── Digital QR menu (Day 35) ─────────────────────────

export const qrMenuSettingsSchema = z
  .object({
    qrMenuEnabled: z.boolean(),
    /** Guests at a table can send an order; staff accept it before the kitchen sees it. */
    qrOrderingEnabled: z.boolean(),
  })
  .partial()
  .strict();

const line = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('ITEM'),
      menuItemId: z.uuid(),
      variantId: z.uuid().nullable().optional(),
      modifierIds: z
        .array(z.uuid())
        .max(30)
        .refine((ids) => new Set(ids).size === ids.length, 'An add-on is listed twice')
        .optional(),
      quantity: z.number().int().min(1).max(20),
      note: z.string().trim().max(120).nullable().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('COMBO'),
      comboId: z.uuid(),
      quantity: z.number().int().min(1).max(20),
      note: z.string().trim().max(120).nullable().optional(),
    })
    .strict(),
]);

/** What a guest sends from the table's QR code. Prices are worked out on the server. */
export const qrOrderSchema = z
  .object({
    tableToken: z.string().regex(/^[\w-]{10,40}$/),
    items: z.array(line).min(1, 'Add something first').max(40),
    name: z.string().trim().max(60).nullable().optional(),
    note: z.string().trim().max(200).nullable().optional(),
  })
  .strict();
export type QrOrderInput = z.input<typeof qrOrderSchema>;

export const QR_ORDER_STATUSES = ['PENDING', 'ACCEPTED', 'REJECTED'] as const;
export type QrOrderStatus = (typeof QR_ORDER_STATUSES)[number];

export const rejectQrOrderSchema = z
  .object({ reason: z.string().trim().min(2).max(200) })
  .strict();

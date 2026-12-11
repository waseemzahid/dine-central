import { z } from 'zod';
import { ORDER_TYPES } from '../cart.js';
import { paisaSchema } from './menu.js';
import { approvalPinSchema } from './billing.js';

export const ORDER_STATUSES = ['OPEN', 'HELD', 'BILLED', 'PAID', 'VOIDED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** PENDING = saved, not sent to the kitchen yet. The rest is the kitchen's progress. */
export const ITEM_STATUSES = ['PENDING', 'NEW', 'PREPARING', 'READY', 'SERVED', 'VOIDED'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const KOT_STATUSES = ['NEW', 'PREPARING', 'READY', 'SERVED', 'VOIDED'] as const;
export type KotStatus = (typeof KOT_STATUSES)[number];

/** Statuses the kitchen (or a waiter, for Served) can move a ticket or a line to. */
export const KITCHEN_STEPS = ['NEW', 'PREPARING', 'READY', 'SERVED'] as const;
export type KitchenStep = (typeof KITCHEN_STEPS)[number];

/** Who may take orders. Chefs and riders only see the kitchen and delivery screens. */
export const ORDER_ROLES = ['OWNER', 'MANAGER', 'CASHIER', 'WAITER'] as const;
/** Who may void a line that the kitchen already has, or a whole order. */
export const VOID_ROLES = ['OWNER', 'MANAGER', 'CASHIER'] as const;
/** Who works the kitchen display. Waiters may mark food Served from the till. */
export const KITCHEN_ROLES = ['OWNER', 'MANAGER', 'CASHIER', 'WAITER', 'CHEF'] as const;

const note = z.string().trim().max(140);

/** One line as the till sends it. The server looks up names and prices itself. */
export const orderLineInputSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('ITEM'),
      menuItemId: z.uuid(),
      variantId: z.uuid().nullable().optional(),
      modifierIds: z
        .array(z.uuid())
        .max(30)
        .refine((ids) => new Set(ids).size === ids.length, 'An add-on is listed twice')
        .default([]),
      quantity: z.number().int().min(1).max(99),
      note: note.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('COMBO'),
      comboId: z.uuid(),
      quantity: z.number().int().min(1).max(99),
      note: note.optional(),
    })
    .strict(),
]);
export type OrderLineInput = z.input<typeof orderLineInputSchema>;

export const discountInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('flat'), paisa: paisaSchema }).strict(),
  z.object({ kind: z.literal('percent'), bp: z.number().int().min(0).max(10000) }).strict(),
]);

const customer = {
  customerName: z.string().trim().max(80).nullable().optional(),
  customerPhone: z
    .string()
    .trim()
    .max(20)
    .regex(/^[+\d][\d\s-]*$/, 'Phone can only have digits, spaces and dashes')
    .or(z.literal(''))
    .nullable()
    .optional(),
  customerAddress: z.string().trim().max(300).nullable().optional(),
  /** Pickup time of a takeaway, or the time a delivery was promised for. Null: as soon as possible. */
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
  /** Left out on a new delivery: the restaurant's usual charge. */
  deliveryChargePaisa: paisaSchema.optional(),
};

/**
 * What happens to the lines being saved:
 *  - kot:  send them (and anything else not sent yet) to the kitchen
 *  - hold: park the order without sending; recall it later
 *  - save: keep them on the order, not sent yet
 */
export const SAVE_ACTIONS = ['kot', 'hold', 'save'] as const;

export const createOrderSchema = z
  .object({
    type: z.enum(ORDER_TYPES),
    /** Dine-in only. If the table already has an open order, the lines join that order. */
    tableId: z.uuid().nullable().optional(),
    guests: z.number().int().min(1).max(99).nullable().optional(),
    ...customer,
    discount: discountInputSchema.nullable().optional(),
    /** A manager's PIN when the discount needs approval. */
    approvalPin: approvalPinSchema,
    items: z.array(orderLineInputSchema).max(100).default([]),
    action: z.enum(SAVE_ACTIONS).default('save'),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (o.type === 'DINE_IN' && !o.tableId)
      ctx.addIssue({ code: 'custom', message: 'Pick a table for dine-in', path: ['tableId'] });
    if (o.type !== 'DINE_IN' && o.tableId)
      ctx.addIssue({
        code: 'custom',
        message: 'Only dine-in orders have a table',
        path: ['tableId'],
      });
    if (o.action !== 'hold' && o.items.length === 0)
      ctx.addIssue({ code: 'custom', message: 'Add at least one item', path: ['items'] });
  });
export type CreateOrderInput = z.input<typeof createOrderSchema>;

export const addItemsSchema = z
  .object({
    items: z.array(orderLineInputSchema).max(100).default([]),
    action: z.enum(['kot', 'save'] as const).default('save'),
  })
  .strict();
export type AddItemsInput = z.input<typeof addItemsSchema>;

export const updateOrderSchema = z
  .object({
    /** Move a dine-in order to another (free) table. */
    tableId: z.uuid().optional(),
    guests: z.number().int().min(1).max(99).nullable().optional(),
    ...customer,
    discount: discountInputSchema.nullable().optional(),
    /** A manager's PIN when the discount needs approval. */
    approvalPin: approvalPinSchema,
  })
  .strict();
export type UpdateOrderInput = z.input<typeof updateOrderSchema>;

export const voidSchema = z
  .object({
    reason: z.string().trim().min(3, 'Say why, in a few words').max(200),
    /** Void only some of a line, e.g. 2 of 4 naan. Leave out to void the whole line. */
    quantity: z.number().int().min(1).max(99).optional(),
    /** A cashier's or manager's PIN when the kitchen already has the line. */
    approvalPin: approvalPinSchema,
  })
  .strict();
export type VoidInput = z.input<typeof voidSchema>;

export const voidOrderSchema = z
  .object({ reason: z.string().trim().min(3, 'Say why, in a few words').max(200) })
  .strict();

export const kitchenStepSchema = z.object({ status: z.enum(KITCHEN_STEPS) }).strict();

/** Common reasons offered as one-tap chips when voiding. */
export const VOID_REASONS = [
  'Guest changed mind',
  'Wrong item entered',
  'Out of stock',
  'Taking too long',
  'Quality issue',
] as const;

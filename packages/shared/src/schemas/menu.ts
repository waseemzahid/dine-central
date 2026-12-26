import { z } from 'zod';
import { isDishPhoto } from '../dish-photos.js';

/** A price in paisa. Capped at Rs 1,000,000 so a typo cannot create an absurd price. */
export const paisaSchema = z.number().int().min(0).max(100_000_000);

const name = z.string().trim().min(1, 'Name is required').max(120);

/** Where an uploaded dish photo is served from (see POST /api/menu/images). */
export const UPLOADS_PREFIX = '/api/uploads/';
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

const imageUrl = z
  .string()
  .max(500)
  .refine(
    (u) => u.startsWith(UPLOADS_PREFIX) || u.startsWith('https://') || isDishPhoto(u),
    'Image must be an uploaded file, a photo from the library or an https:// link',
  );

/**
 * Dish and category names in the other languages (Premium), typed by the owner. A blank one
 * falls back to the English name.
 */
const inLanguage = z
  .object({
    name: z.string().trim().max(120).optional(),
    description: z.string().trim().max(500).optional(),
  })
  .strict();
export const translationsSchema = z
  .object({ ar: inLanguage.optional(), ur: inLanguage.optional(), hi: inLanguage.optional() })
  .strict();

// ───────────── Categories ─────────────

export const createCategorySchema = z
  .object({
    name,
    sortOrder: z.number().int().min(0).optional(),
    translations: translationsSchema.optional(),
  })
  .strict();
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = createCategorySchema.partial().strict();
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

// ───────────── Dishes ─────────────

/** A size (Half / Full). Send `id` to keep an existing size, leave it out to add one. */
export const variantInputSchema = z
  .object({
    id: z.uuid().optional(),
    name: z.string().trim().min(1, 'Size name is required').max(60),
    pricePaisa: paisaSchema,
    isDefault: z.boolean().optional(),
  })
  .strict();
export type VariantInput = z.infer<typeof variantInputSchema>;

const variantsSchema = z
  .array(variantInputSchema)
  .max(10, 'At most 10 sizes')
  .refine(
    (vs) => new Set(vs.map((v) => v.name.toLowerCase())).size === vs.length,
    'Two sizes have the same name',
  )
  .refine((vs) => vs.filter((v) => v.isDefault).length <= 1, 'Only one size can be the default');

/** Labels shown on dish cards. Must match the Tag enum in the Prisma schema. */
export const TAGS = ['BESTSELLER', 'SPICY', 'VEGETARIAN', 'NEW'] as const;
export type Tag = (typeof TAGS)[number];

const uniqueIds = (ids: string[]) => new Set(ids).size === ids.length;

const itemFields = {
  categoryId: z.uuid('Pick a category'),
  name,
  description: z.string().trim().max(500).nullable(),
  /** Base price. When the dish has sizes, the server sets it to the cheapest size. */
  pricePaisa: paisaSchema,
  imageUrl: imageUrl.nullable(),
  /** true / false override the restaurant setting; null follows it. */
  taxInclusive: z.boolean().nullable(),
  /** false = sold out today: hidden from the till and QR menu until switched back on. */
  isAvailable: z.boolean(),
  sortOrder: z.number().int().min(0),
  /** Replaces the dish's sizes. An empty list removes them. */
  variants: variantsSchema,
  /** Replaces the dish's tags. */
  tags: z
    .array(z.enum(TAGS))
    .max(TAGS.length)
    .refine((t) => new Set(t).size === t.length, 'A tag is listed twice'),
  /** Add-on groups offered with this dish, in the order the till shows them. */
  modifierGroupIds: z.array(z.uuid()).max(10).refine(uniqueIds, 'An add-on group is listed twice'),
  /** The name and description in Arabic, Urdu and Hindi (Premium). */
  translations: translationsSchema,
};

export const createMenuItemSchema = z
  .object(itemFields)
  .partial({
    description: true,
    imageUrl: true,
    taxInclusive: true,
    isAvailable: true,
    sortOrder: true,
    variants: true,
    tags: true,
    modifierGroupIds: true,
    translations: true,
  })
  .strict();
export type CreateMenuItemInput = z.infer<typeof createMenuItemSchema>;

export const updateMenuItemSchema = z.object(itemFields).partial().strict();
export type UpdateMenuItemInput = z.infer<typeof updateMenuItemSchema>;

/** The one-tap sold-out switch. Kitchen and till staff may use it, not only managers. */
export const availabilitySchema = z.object({ isAvailable: z.boolean() }).strict();

/** New order of categories after a drag: every active category id, top to bottom. */
export const reorderSchema = z
  .object({ ids: z.array(z.uuid()).min(1).max(200).refine(uniqueIds, 'An id is listed twice') })
  .strict();

// ───────────── Add-ons (modifier groups) ─────────────

/** One choice in a group, e.g. "Extra cheese +Rs 100". Send `id` to keep an existing one. */
export const modifierInputSchema = z
  .object({
    id: z.uuid().optional(),
    name: z.string().trim().min(1, 'Add-on name is required').max(60),
    pricePaisa: paisaSchema,
    isAvailable: z.boolean().optional(),
  })
  .strict();
export type ModifierInput = z.infer<typeof modifierInputSchema>;

const modifierGroupFields = z.object({
  /** e.g. "Spice level" */
  name: z.string().trim().min(1, 'Group name is required').max(60),
  /** 0 = optional. 1 or more = the guest must pick at least this many. */
  minSelect: z.number().int().min(0).max(20),
  /** Most the guest may pick. 1 = choose one (radio buttons). */
  maxSelect: z.number().int().min(1).max(20),
  modifiers: z
    .array(modifierInputSchema)
    .min(1, 'Add at least one choice')
    .max(30)
    .refine(
      (ms) => new Set(ms.map((m) => m.name.toLowerCase())).size === ms.length,
      'Two choices have the same name',
    ),
});

function groupRules(
  g: { minSelect?: number; maxSelect?: number; modifiers?: unknown[] },
  ctx: z.RefinementCtx,
) {
  if (g.minSelect !== undefined && g.maxSelect !== undefined && g.minSelect > g.maxSelect) {
    ctx.addIssue({
      code: 'custom',
      message: 'Minimum picks cannot be more than maximum picks',
      path: ['minSelect'],
    });
  }
  if (g.minSelect !== undefined && g.modifiers && g.minSelect > g.modifiers.length) {
    ctx.addIssue({
      code: 'custom',
      message: 'Minimum picks is more than the number of choices',
      path: ['minSelect'],
    });
  }
}

export const createModifierGroupSchema = modifierGroupFields.strict().superRefine(groupRules);
export type CreateModifierGroupInput = z.infer<typeof createModifierGroupSchema>;

export const updateModifierGroupSchema = modifierGroupFields
  .partial()
  .strict()
  .superRefine(groupRules);
export type UpdateModifierGroupInput = z.infer<typeof updateModifierGroupSchema>;

// ───────────── Combos ─────────────

export const comboItemInputSchema = z
  .object({
    menuItemId: z.uuid(),
    /** Which size goes in the combo; null for dishes without sizes. */
    variantId: z.uuid().nullable().optional(),
    quantity: z.number().int().min(1).max(20),
  })
  .strict();
export type ComboItemInput = z.infer<typeof comboItemInputSchema>;

const comboFields = {
  name,
  description: z.string().trim().max(500).nullable(),
  pricePaisa: paisaSchema,
  imageUrl: imageUrl.nullable(),
  isAvailable: z.boolean(),
  items: z.array(comboItemInputSchema).min(1, 'Add at least one dish').max(20),
};

export const createComboSchema = z
  .object(comboFields)
  .partial({ description: true, imageUrl: true, isAvailable: true })
  .strict();
export type CreateComboInput = z.infer<typeof createComboSchema>;

export const updateComboSchema = z.object(comboFields).partial().strict();
export type UpdateComboInput = z.infer<typeof updateComboSchema>;

import { z } from 'zod';

// ───────────────────────── Units (Day 23) ─────────────────────────

export const UNITS = ['KG', 'G', 'L', 'ML', 'PCS'] as const;
export type Unit = (typeof UNITS)[number];

/** `factor`: how many g, ml or pieces are in one. Recipes are stored in those. */
export const UNIT_INFO: Record<
  Unit,
  { label: string; kind: 'mass' | 'volume' | 'count'; factor: number }
> = {
  KG: { label: 'kg', kind: 'mass', factor: 1000 },
  G: { label: 'g', kind: 'mass', factor: 1 },
  L: { label: 'L', kind: 'volume', factor: 1000 },
  ML: { label: 'ml', kind: 'volume', factor: 1 },
  PCS: { label: 'pcs', kind: 'count', factor: 1 },
};

/** 30 g mayo can come from mayo bought by the kg, but not from mayo bought by the piece. */
export const sameKind = (a: Unit, b: Unit) => UNIT_INFO[a].kind === UNIT_INFO[b].kind;
/** Units a recipe may use for an ingredient bought in `unit`. */
export const unitsFor = (unit: Unit) => UNITS.filter((u) => sameKind(u, unit));

/** 0.03 kg -> 30 (g). Kept to three decimals, as the database does. */
export const toBase = (quantity: number, unit: Unit) =>
  Math.round(quantity * UNIT_INFO[unit].factor * 1000) / 1000;
export const fromBase = (base: number, unit: Unit) => base / UNIT_INFO[unit].factor;

// ───────────────────────── Food cost ─────────────────────────

export interface CostLine {
  /** In g, ml or pieces. */
  baseQuantity: number;
  /** The unit the ingredient is bought in, and its price for one, in paisa. */
  unit: Unit;
  costPaisa: number;
}

/**
 * What one portion costs, in paisa. Worked out in whole numbers and rounded once at the end,
 * so ten pinches of something cheap do not each round to nothing.
 */
export function recipeCost(lines: CostLine[]): number {
  // quantity has 3 decimals and the biggest factor is 1000: everything over 1,000,000.
  const millionths = lines.reduce(
    (sum, l) =>
      sum +
      BigInt(Math.round(l.baseQuantity * 1000)) *
        BigInt(l.costPaisa) *
        BigInt(1000 / UNIT_INFO[l.unit].factor),
    0n,
  );
  return Number((millionths + 500_000n) / 1_000_000n);
}

/**
 * The share of the price (without tax) that is left after the food, in basis points:
 * Rs 1,000 price and Rs 300 food -> 7000 (70%). Null when there is no price.
 */
export const marginBp = (netPaisa: number, costPaisa: number) =>
  netPaisa > 0 ? Math.round(((netPaisa - costPaisa) * 10000) / netPaisa) : null;

// ───────────────────────── Input ─────────────────────────

export const ingredientSchema = z
  .object({
    name: z.string().trim().min(1, 'Name the ingredient').max(80),
    unit: z.enum(UNITS),
    costPaisa: z.number().int().min(0).max(100_000_000),
    /** Warn when this much or less is left, in `unit`. Null: never warn. */
    lowStock: z.number().min(0).max(1_000_000).nullable().optional(),
  })
  .strict();
export const updateIngredientSchema = ingredientSchema.partial().strict();

/** The whole recipe of a dish, or of one of its sizes. An empty list removes it. */
export const recipeSchema = z
  .object({
    variantId: z.uuid().nullable().default(null),
    lines: z
      .array(
        z
          .object({
            ingredientId: z.uuid(),
            quantity: z.number().positive('Enter how much').max(100_000),
            unit: z.enum(UNITS),
          })
          .strict(),
      )
      .max(60)
      .refine(
        (ls) => new Set(ls.map((l) => l.ingredientId)).size === ls.length,
        'An ingredient is listed twice',
      ),
  })
  .strict();
export type RecipeInput = z.input<typeof recipeSchema>;

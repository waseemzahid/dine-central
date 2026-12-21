import { z } from 'zod';

/** The setup wizard (Day 37). A step is done when it was passed; the counts tell what is there. */
export const SETUP_STEPS = ['details', 'tax', 'menu', 'tables', 'staff', 'receipt'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export const setupProgressSchema = z
  .object({ step: z.number().int().min(0).max(SETUP_STEPS.length) })
  .strict();

/** Several floors of numbered tables at once. */
export const bulkTablesSchema = z
  .object({
    floors: z
      .array(
        z
          .object({
            name: z.string().trim().min(1, 'Name the floor').max(40),
            count: z.number().int().min(1).max(40, 'At most 40 tables per floor'),
            capacity: z.number().int().min(1).max(50),
          })
          .strict(),
      )
      .min(1)
      .max(6)
      .refine(
        (f) => new Set(f.map((x) => x.name.toLowerCase())).size === f.length,
        'Two floors have the same name',
      ),
  })
  .strict();

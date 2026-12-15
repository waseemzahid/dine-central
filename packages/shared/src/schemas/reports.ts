import { z } from 'zod';
import { daysBetween, isoDateSchema } from './staff.js';

/** Revenue and reports (Days 29-30) look at a range of whole days, at most a year. */
export const MAX_REPORT_DAYS = 366;
export const reportRangeSchema = z
  .object({ from: isoDateSchema, to: isoDateSchema })
  .refine((r) => r.from <= r.to, { message: 'The range ends before it starts', path: ['to'] })
  .refine((r) => daysBetween(r.from, r.to) <= MAX_REPORT_DAYS, {
    message: 'A report covers at most a year',
    path: ['from'],
  });
export const exportSchema = z.object({ format: z.enum(['xlsx', 'pdf']) });

/** Food cost as a share of sales without tax, in basis points: Rs 300 of Rs 1,000 -> 3000. */
export const foodCostBp = (costPaisa: number, netPaisa: number) =>
  netPaisa > 0 ? Math.round((costPaisa * 10000) / netPaisa) : null;

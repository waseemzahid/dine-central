import { z } from 'zod';
import { PERMISSION_KEYS } from '../permissions.js';
import { ROLES } from '../roles.js';
import { pinSchema } from './auth.js';

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must look like 2026-12-05')
  .refine((d) => {
    const t = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(t.getTime()) && t.toISOString().startsWith(d);
  }, 'That date does not exist');

/** The calendar date `days` after `date`. */
export function addDays(date: string, days: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}
/** Monday of the week `date` is in. */
export function weekStart(date: string): string {
  return addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
}
/** Whole days from `from` to `to`, both counted: the same day is 1. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5) + 1;
}

// ───────────────────────── Profiles and permissions (Day 26) ─────────────────────────

export const updateStaffSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    role: z.enum(ROLES).exclude(['OWNER']),
    phone: z.string().trim().max(30).nullable(),
    email: z.email().toLowerCase().nullable(),
    password: z.string().min(8, 'Password must be at least 8 characters').max(200),
    pin: pinSchema,
    status: z.enum(['ACTIVE', 'INACTIVE']),
  })
  .partial()
  .strict();
export type UpdateStaffInput = z.input<typeof updateStaffSchema>;

export const permissionChangeSchema = z
  .object({
    role: z.enum(ROLES).exclude(['OWNER']),
    permission: z.enum(PERMISSION_KEYS),
    allowed: z.boolean(),
  })
  .strict();

// ───────────────────────── Roster (Day 26) ─────────────────────────

const DAY_MIN = 24 * 60;
/**
 * A planned shift: a date and minutes after its midnight. 18:00 to 02:00 is 1080 to 1560,
 * so a night shift stays on the day it starts.
 */
export const rosterShiftSchema = z
  .object({
    userId: z.uuid(),
    date: isoDateSchema,
    startMin: z
      .number()
      .int()
      .min(0)
      .max(DAY_MIN - 1),
    endMin: z
      .number()
      .int()
      .min(1)
      .max(2 * DAY_MIN),
    note: z.string().trim().max(80).optional(),
  })
  .strict()
  .refine((s) => s.endMin > s.startMin && s.endMin - s.startMin <= 16 * 60, {
    message: 'A shift is between a minute and 16 hours long',
    path: ['endMin'],
  });
export type RosterShiftInput = z.input<typeof rosterShiftSchema>;
export const copyRosterSchema = z.object({ from: isoDateSchema, to: isoDateSchema }).strict();

const pad = (n: number) => String(n).padStart(2, '0');
/** 1560 -> "02:00" */
export const minToTime = (min: number) =>
  `${pad(Math.floor((min % DAY_MIN) / 60))}:${pad(min % 60)}`;
export const timeToMin = (time: string) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

// ───────────────────────── Attendance (Day 27) ─────────────────────────

/** On the sign-in page, so nobody has to sign in on the till to clock in. */
export const clockLookupSchema = z
  .object({ restaurantSlug: z.string().trim().min(1), pin: pinSchema })
  .strict();
export const clockSchema = clockLookupSchema.extend({ action: z.enum(['IN', 'OUT']) }).strict();

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must look like 18:30');
/** A correction by a manager, in restaurant time. An end before the start is the next day. */
export const attendanceSchema = z
  .object({
    userId: z.uuid(),
    date: isoDateSchema,
    in: clockTime,
    out: clockTime.nullable(),
  })
  .strict();

/** Still clocked in after this long: they surely forgot to clock out. */
export const FORGOT_CLOCK_OUT_HOURS = 16;

// ───────────────────────── Activity log (Day 27) ─────────────────────────

export const AUDIT_ACTIONS = [
  'ITEM_VOID',
  'ORDER_VOID',
  'DISCOUNT',
  'DISCOUNT_OFF',
  'REFUND',
  'DEPOSIT_REFUND',
  'BILL_REOPEN',
  'RIDER_SHORT',
  'ATTENDANCE',
  'STAFF',
  'PERMISSION',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export const AUDIT_LABEL: Record<AuditAction, string> = {
  ITEM_VOID: 'Item voided',
  ORDER_VOID: 'Order voided',
  DISCOUNT: 'Discount',
  DISCOUNT_OFF: 'Discount removed',
  REFUND: 'Refund',
  DEPOSIT_REFUND: 'Deposit refund',
  BILL_REOPEN: 'Bill reopened',
  RIDER_SHORT: 'Rider cash short',
  ATTENDANCE: 'Attendance corrected',
  STAFF: 'Staff changed',
  PERMISSION: 'Permission changed',
};
/** The filter chips above the log. */
export const AUDIT_GROUPS = {
  voids: ['ITEM_VOID', 'ORDER_VOID'],
  discounts: ['DISCOUNT', 'DISCOUNT_OFF'],
  refunds: ['REFUND', 'DEPOSIT_REFUND'],
  bills: ['BILL_REOPEN', 'RIDER_SHORT'],
  staff: ['ATTENDANCE', 'STAFF', 'PERMISSION'],
} as const satisfies Record<string, readonly AuditAction[]>;

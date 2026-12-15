import { z } from 'zod';
import { PLAN_MAX, PLAN_MIN, TABLE_SHAPES, ZONE_MIN } from '../floor-plan.js';
import type { Role } from '../roles.js';
import { approvalPinSchema, PAYMENT_METHODS } from './billing.js';

// ───────────────────────── Floor setup (Day 16) ─────────────────────────

/** Who can change the floor plan. */
export const FLOOR_ROLES = ['OWNER', 'MANAGER'] as const satisfies readonly Role[];

/** What a table shows on the live map, worked out from its orders and bookings. */
export const TABLE_STATES = ['FREE', 'OCCUPIED', 'RESERVED', 'BILL_PRINTED'] as const;
export type TableState = (typeof TABLE_STATES)[number];

/** A booking holds its table on the map from this long before it starts... */
export const RESERVED_BEFORE_MIN = 60;
/** ...until this long after, if the guests have not arrived. */
export const RESERVED_GRACE_MIN = 30;

const cell = z.number().int().min(0).max(200);

/** A floor (Ground floor, Rooftop): one drawn plan with its tables. */
export const areaSchema = z
  .object({ name: z.string().trim().min(1, 'Name the floor').max(40) })
  .strict();
export const updateAreaSchema = areaSchema
  .extend({
    planW: z.number().int().min(PLAN_MIN.w).max(PLAN_MAX.w),
    planH: z.number().int().min(PLAN_MIN.h).max(PLAN_MAX.h),
  })
  .partial()
  .strict();

/** A portion: a named part of a floor, such as Family hall or Smoking. */
export const zoneSchema = z
  .object({ name: z.string().trim().min(1, 'Name the portion').max(40) })
  .strict();

/** What was dragged on one floor: where tables and portions now are. */
export const layoutSchema = z
  .object({
    tables: z
      .array(z.object({ id: z.uuid(), x: cell, y: cell }).strict())
      .max(300)
      .default([]),
    zones: z
      .array(
        z
          .object({
            id: z.uuid(),
            x: cell,
            y: cell,
            w: cell.min(ZONE_MIN.w),
            h: cell.min(ZONE_MIN.h),
          })
          .strict(),
      )
      .max(50)
      .default([]),
  })
  .strict();

export const tableSchema = z
  .object({
    areaId: z.uuid(),
    label: z.string().trim().min(1, 'Give the table a name').max(12),
    capacity: z.number().int().min(1).max(50),
    shape: z.enum(TABLE_SHAPES).optional(),
  })
  .strict();
export const updateTableSchema = tableSchema
  .partial()
  .extend({ isActive: z.boolean().optional(), rotated: z.boolean().optional() })
  .strict();

// Reordering areas or tables uses reorderSchema from ./menu.ts (ids, first to last).

// ───────────────────────── Reservations (Day 17) ─────────────────────────

/** Who handles bookings: anyone who takes orders. */
export const RESERVATION_ROLES = [
  'OWNER',
  'MANAGER',
  'CASHIER',
  'WAITER',
] as const satisfies readonly Role[];

export const RESERVATION_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'SEATED',
  'COMPLETED',
  'NO_SHOW',
  'CANCELLED',
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const RESERVATION_SOURCES = ['PHONE', 'WALK_IN', 'ONLINE'] as const;
export type ReservationSource = (typeof RESERVATION_SOURCES)[number];
export const SOURCE_LABEL: Record<ReservationSource, string> = {
  PHONE: 'Phone',
  WALK_IN: 'Walk-in',
  ONLINE: 'Online',
};

/** Still to come: shown on the map and the list of the day. */
export const UPCOMING_STATUSES: readonly ReservationStatus[] = ['PENDING', 'CONFIRMED'];

/**
 * Where a booking may go next. Seating goes through POST /reservations/:id/seat (it opens
 * the order), so SEATED is not set by hand; SEATED ends as COMPLETED when the bill is paid.
 */
export const NEXT_STATUS: Record<ReservationStatus, readonly ReservationStatus[]> = {
  PENDING: ['CONFIRMED', 'CANCELLED', 'NO_SHOW'],
  CONFIRMED: ['PENDING', 'CANCELLED', 'NO_SHOW'],
  SEATED: ['COMPLETED'],
  COMPLETED: [],
  NO_SHOW: ['CONFIRMED'],
  CANCELLED: ['CONFIRMED'],
};

// ───────────────────────── Double-booking rule (Day 19) ─────────────────────────

/** Longest a booking can hold a table; also how far back a search for overlaps must look. */
export const MAX_DURATION_MIN = 600;

/**
 * Two stays at one table clash when they share any time. Back to back is fine: a table held
 * until 9:30 can be booked again from 9:30.
 */
export const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start < b.end && b.start < a.end;

const phone = z
  .string()
  .trim()
  .max(20)
  .regex(/^[+\d][\d\s-]*$/, 'Phone can only have digits, spaces and dashes');

export const createReservationSchema = z
  .object({
    guestName: z.string().trim().min(2, 'Who is the booking for?').max(80),
    guestPhone: phone.or(z.literal('')).nullable().optional(),
    partySize: z.number().int().min(1).max(200),
    startsAt: z.iso.datetime({ offset: true }),
    /** How long the table is held. Left out on a new booking: the restaurant's turn time. */
    durationMin: z.number().int().min(15).max(MAX_DURATION_MIN).optional(),
    tableId: z.uuid().nullable().optional(),
    source: z.enum(RESERVATION_SOURCES).default('PHONE'),
    notes: z.string().trim().max(500).nullable().optional(),
    /** The party is bigger than the table and staff said that is fine (Day 19). */
    allowSmallTable: z.boolean().optional(),
    /** Book it as confirmed straight away (e.g. the guest is on the phone and agrees). */
    confirmed: z.boolean().default(false),
  })
  .strict();
export type CreateReservationInput = z.input<typeof createReservationSchema>;

export const updateReservationSchema = createReservationSchema
  .omit({ confirmed: true, source: true })
  .partial()
  .extend({ source: z.enum(RESERVATION_SOURCES).optional() })
  .strict();

export const reservationStatusSchema = z
  .object({
    status: z.enum(RESERVATION_STATUSES),
    reason: z.string().trim().max(200).optional(),
  })
  .strict();

export const seatSchema = z.object({ tableId: z.uuid().optional() }).strict();

export const depositSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS),
    amount: z.number().int().positive().max(1_000_000_000),
    reference: z.string().trim().max(60).optional(),
  })
  .strict();

/** Gives the whole deposit back (cancelled or no-show bookings only). */
export const depositRefundSchema = z
  .object({
    method: z.enum(PAYMENT_METHODS),
    reason: z.string().trim().min(3, 'Say why, in a few words').max(200),
    approvalPin: approvalPinSchema,
  })
  .strict();

/** R-0042 */
export const reservationCode = (n: number) => `R-${String(n).padStart(4, '0')}`;

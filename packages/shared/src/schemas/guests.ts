import { z } from 'zod';

// ───────────────────────── Phone numbers ─────────────────────────

/**
 * One way to write a UK number, so "+44 7700 900123", "0044 (0)7700 900123" and "07700900123"
 * are the same guest. Numbers from other countries keep their +code.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  const p = (raw ?? '')
    .replace(/[^0-9+]/g, '')
    .replace(/^00/, '+')
    .replace(/^\+440?/, '0')
    .replace(/^44(\d{10})$/, '0$1');
  return p || null;
}

/** A number as wa.me wants it: 07700 900123 -> 447700900123; +92 300 1234567 -> 923001234567. */
export function waNumber(raw: string | null | undefined): string {
  const p = normalizePhone(raw) ?? '';
  if (p.startsWith('+')) return p.slice(1);
  if (p.startsWith('0')) return `44${p.slice(1)}`;
  return p;
}

/** Shorter than this is a half-typed number, not a guest. */
export const MIN_PHONE_DIGITS = 7;
export const guestPhone = (raw: string | null | undefined) => {
  const p = normalizePhone(raw);
  return p && p.replace('+', '').length >= MIN_PHONE_DIGITS ? p : null;
};

// ───────────────────────── Guest profiles (Day 20) ─────────────────────────

export const GUEST_SOURCES = ['PHONE', 'WALK_IN', 'ONLINE', 'REFERRAL', 'SOCIAL'] as const;
export type GuestSource = (typeof GUEST_SOURCES)[number];
export const GUEST_SOURCE_LABEL: Record<GuestSource, string> = {
  PHONE: 'Phone',
  WALK_IN: 'Walk-in',
  ONLINE: 'Online',
  REFERRAL: 'Referral',
  SOCIAL: 'Social media',
};

export const GUEST_TAGS = ['VIP', 'REGULAR', 'NEW', 'AT_RISK'] as const;
export type GuestTag = (typeof GUEST_TAGS)[number];
export const GUEST_TAG_LABEL: Record<GuestTag, string> = {
  VIP: 'VIP',
  REGULAR: 'Regular',
  NEW: 'New',
  AT_RISK: 'At risk',
};

/** From this many paid visits a guest is a regular. */
export const REGULAR_VISITS = 3;
/** No visit for this many days: at risk of not coming back. */
export const AT_RISK_DAYS = 45;

/**
 * VIP is set by a person. Exactly one of the others follows from the visits, so it is always
 * up to date: at risk (45 days without a visit), else regular (3 visits), else new.
 */
export function guestTags(
  g: { isVip: boolean; visits: number; lastVisitAt: string | Date | null },
  now = Date.now(),
): GuestTag[] {
  const away = g.lastVisitAt ? now - new Date(g.lastVisitAt).getTime() : 0;
  const auto: GuestTag =
    away > AT_RISK_DAYS * 86_400_000 ? 'AT_RISK' : g.visits >= REGULAR_VISITS ? 'REGULAR' : 'NEW';
  return g.isVip ? ['VIP', auto] : [auto];
}

const text = (max: number) => z.string().trim().max(max).nullable();
/** A calendar day without a time, like a birthday. */
const day = z.iso.date().nullable();

const guestFields = {
  name: text(80),
  birthday: day,
  anniversary: day,
  source: z.enum(GUEST_SOURCES),
  allergies: text(200),
  seatingPreference: text(120),
  notes: text(500),
  /** Owner and manager only. */
  isVip: z.boolean(),
};
const phone = z
  .string()
  .max(25)
  .refine((p) => guestPhone(p) !== null, 'Enter the full phone number');

export const createGuestSchema = z.object(guestFields).partial().extend({ phone }).strict();
export const updateGuestSchema = createGuestSchema.partial().strict();
export type UpdateGuestInput = z.input<typeof updateGuestSchema>;

export const guestAddressSchema = z
  .object({
    label: text(30).optional(),
    address: z.string().trim().min(5, 'Enter the full address').max(300),
  })
  .strict();

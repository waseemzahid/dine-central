import { z } from 'zod';

// ───────────────────────── WhatsApp templates (Day 33) ─────────────────────────

/**
 * What a message is for. WhatsApp only lets a business start a chat with a template Meta has
 * approved, so every automatic message has one; CUSTOM templates are for campaigns.
 */
export const TEMPLATE_KINDS = [
  'BOOKING_CONFIRMATION',
  'REMINDER_24H',
  'REMINDER_2H',
  'FEEDBACK',
  'BIRTHDAY',
  'WIN_BACK',
  'CARD_LINK',
  'CUSTOM',
] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
export const TEMPLATE_KIND_LABEL: Record<TemplateKind, string> = {
  BOOKING_CONFIRMATION: 'Booking confirmation',
  REMINDER_24H: 'Reminder a day before',
  REMINDER_2H: 'Reminder 2 hours before',
  FEEDBACK: 'Feedback after the meal',
  BIRTHDAY: 'Birthday offer',
  WIN_BACK: 'We miss you',
  CARD_LINK: 'Loyalty card link',
  CUSTOM: 'Campaign',
};

/** Marketing messages need the guest's consent and stop when they reply STOP. */
export const MARKETING_KINDS: TemplateKind[] = ['BIRTHDAY', 'WIN_BACK', 'CUSTOM', 'FEEDBACK'];

export const TEMPLATE_STATUSES = ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'PAUSED'] as const;
export type TemplateStatus = (typeof TEMPLATE_STATUSES)[number];

/**
 * Words the owner can put in a template, written {name}. They become WhatsApp's numbered
 * {{1}}, {{2}} in the order they first appear, and are filled in for each guest when sent.
 */
export const PLACEHOLDERS = {
  name: 'Ali',
  restaurant: 'Demo Kitchen',
  date: 'Sat 20 Dec',
  time: '8:00 pm',
  party: '4',
  code: 'R-0042',
  points: '250',
  tier: 'Silver',
  link: 'https://dinecentral.pk/abc123',
} as const;
export type Placeholder = keyof typeof PLACEHOLDERS;
const PLACEHOLDER_RE = /\{(\w+)\}/g;

/** The placeholders a template body uses, in order, each once; unknown words are returned too. */
export function templateVariables(body: string): string[] {
  const seen: string[] = [];
  for (const m of body.matchAll(PLACEHOLDER_RE)) if (!seen.includes(m[1])) seen.push(m[1]);
  return seen;
}

/** The body as WhatsApp wants it: {name} becomes {{1}} and so on. */
export function toWhatsAppBody(body: string): string {
  const vars = templateVariables(body);
  return body.replace(PLACEHOLDER_RE, (_, w: string) => `{{${vars.indexOf(w) + 1}}}`);
}

/** The text a guest reads, for the message log and the preview. */
export function fillTemplate(body: string, values: Partial<Record<string, string>>): string {
  return body.replace(PLACEHOLDER_RE, (all, w: string) => values[w] ?? all);
}

export interface DefaultTemplate {
  kind: TemplateKind;
  name: string;
  category: 'UTILITY' | 'MARKETING';
  body: string;
}

/** Ready-made templates, so an owner only has to press "Submit for approval". */
export const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  {
    kind: 'BOOKING_CONFIRMATION',
    name: 'booking_confirmation',
    category: 'UTILITY',
    body: 'Hi {name}, your table for {party} at {restaurant} is booked for {date} at {time}. Your booking number is {code}. See you soon!',
  },
  {
    kind: 'REMINDER_24H',
    name: 'booking_reminder_day',
    category: 'UTILITY',
    body: 'Hi {name}, a reminder that your table for {party} at {restaurant} is tomorrow, {date} at {time}. Booking {code}. Call us if your plans change.',
  },
  {
    kind: 'REMINDER_2H',
    name: 'booking_reminder_soon',
    category: 'UTILITY',
    body: 'Hi {name}, we are getting your table ready at {restaurant} for {time} today. Booking {code}. See you shortly!',
  },
  {
    kind: 'FEEDBACK',
    name: 'meal_feedback',
    category: 'MARKETING',
    body: 'Thank you for eating at {restaurant}, {name}! How was everything? Tell us in one tap: {link}',
  },
  {
    kind: 'BIRTHDAY',
    name: 'birthday_offer',
    category: 'MARKETING',
    body: 'Happy birthday {name}! Everyone at {restaurant} wishes you a great year. Show this message on your next visit this month for a treat on us.',
  },
  {
    kind: 'WIN_BACK',
    name: 'we_miss_you',
    category: 'MARKETING',
    body: 'Hi {name}, we have missed you at {restaurant}! You have {points} points waiting. Come back soon and use them on your bill.',
  },
  {
    kind: 'CARD_LINK',
    name: 'loyalty_card_link',
    category: 'UTILITY',
    body: 'Hi {name}, here is your {restaurant} loyalty card: {link}. You have {points} points.',
  },
];

const templateName = z
  .string()
  .trim()
  .min(3)
  .max(60)
  .regex(/^[a-z0-9_]+$/, 'Use small letters, numbers and _ only (WhatsApp rule)');

export const templateSchema = z
  .object({
    name: templateName,
    language: z.string().trim().min(2).max(10).default('en'),
    category: z.enum(['UTILITY', 'MARKETING']).default('MARKETING'),
    body: z
      .string()
      .trim()
      .min(10)
      .max(1000)
      .refine(
        (b) => templateVariables(b).every((v) => v in PLACEHOLDERS),
        `Only these words can go in braces: ${Object.keys(PLACEHOLDERS).join(', ')}`,
      ),
  })
  .strict();
export type TemplateInput = z.input<typeof templateSchema>;
export const updateTemplateSchema = templateSchema
  .pick({ body: true, language: true, category: true })
  .partial()
  .strict();

// ───────────────────────── Connecting WhatsApp (Day 33) ─────────────────────────

export const whatsappConnectSchema = z
  .object({
    /** From Meta: WhatsApp → API setup → Phone number ID. */
    phoneNumberId: z
      .string()
      .trim()
      .regex(/^\d{5,25}$/, 'Phone number ID is digits only'),
    /** WhatsApp Business Account ID, needed to submit templates. */
    wabaId: z
      .string()
      .trim()
      .regex(/^\d{5,25}$/, 'Business account ID is digits only'),
    /** A permanent System User token. Never sent back to any screen. */
    accessToken: z.string().trim().min(20).max(1000).optional(),
    /** Used by Meta to sign webhook calls; optional but recommended. */
    appSecret: z.string().trim().min(10).max(200).nullable().optional(),
    displayPhone: z.string().trim().max(30).nullable().optional(),
  })
  .strict();
export type WhatsAppConnectInput = z.input<typeof whatsappConnectSchema>;

export const MESSAGE_STATUSES = [
  'QUEUED',
  'SENT',
  'DELIVERED',
  'READ',
  'FAILED',
  'SKIPPED',
] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

// ───────────────────────── Automations and campaigns (Day 34) ─────────────────────────

export const automationSettingsSchema = z
  .object({
    remind24h: z.boolean(),
    remind2h: z.boolean(),
    feedbackEnabled: z.boolean(),
    /** Minutes after the bill is paid. */
    feedbackDelayMin: z
      .number()
      .int()
      .min(10)
      .max(24 * 60),
    birthdayEnabled: z.boolean(),
    winBackEnabled: z.boolean(),
  })
  .partial()
  .strict();
export type AutomationSettingsInput = z.infer<typeof automationSettingsSchema>;

export const SEGMENTS = ['ALL', 'MEMBERS', 'VIP', 'REGULAR', 'NEW', 'AT_RISK', 'TIER'] as const;
export type Segment = (typeof SEGMENTS)[number];
export const SEGMENT_LABEL: Record<Segment, string> = {
  ALL: 'Every guest with a number',
  MEMBERS: 'Loyalty members',
  VIP: 'VIP guests',
  REGULAR: 'Regulars',
  NEW: 'New guests',
  AT_RISK: 'At risk (no visit in 45 days)',
  TIER: 'A loyalty tier',
};

export const campaignSchema = z
  .object({
    name: z.string().trim().min(3).max(80),
    segment: z.enum(SEGMENTS),
    tier: z.enum(['BRONZE', 'SILVER', 'GOLD', 'PLATINUM']).nullable().optional(),
    templateId: z.string().min(1),
    /** When to send; empty sends at once. */
    scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine((c) => c.segment !== 'TIER' || !!c.tier, { message: 'Pick a tier', path: ['tier'] });
export type CampaignInput = z.input<typeof campaignSchema>;

export const feedbackSchema = z
  .object({
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

/**
 * Phone numbers WhatsApp understands: 447700900123, no plus, no leading zero. A number written
 * the UK way (07700 900123) is taken as British; any other country needs its +code.
 */
export function whatsappNumber(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, '').replace(/^00/, '+');
  if (/^0\d{10}$/.test(digits)) return `44${digits.slice(1)}`;
  if (/^\+\d{8,15}$/.test(digits)) return digits.slice(1);
  if (/^44\d{10}$/.test(digits)) return digits;
  return null;
}

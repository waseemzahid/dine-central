import { z } from 'zod';

/**
 * Plans and what they open (Day 36). Everything a restaurant needs to serve and bill is in every
 * plan; these are the parts a plan can leave out.
 */
export const FEATURES = [
  {
    key: 'inventory',
    label: 'Inventory and food cost',
    hint: 'Ingredients, recipes, stock, suppliers and purchase orders',
  },
  {
    key: 'loyalty',
    label: 'Loyalty points and tiers',
    hint: 'Join QR code, points on every bill, points off the next one',
  },
  {
    key: 'whatsapp',
    label: 'WhatsApp messages and campaigns',
    hint: 'Booking confirmations, reminders, feedback, birthday and win-back offers',
  },
  {
    key: 'analytics',
    label: 'Revenue reports',
    hint: 'Trends, best sellers, food-cost %, peak hours, Excel and PDF export',
  },
  {
    key: 'socialPlanner',
    label: 'Social media planner',
    hint: 'Plan Instagram and Facebook posts with your dish photos, reminded on the day',
  },
  {
    key: 'multiLocation',
    label: 'Up to 3 locations',
    hint: 'One owner login, a switcher between locations and combined sales',
  },
  {
    key: 'multiLanguage',
    label: 'Multi-language',
    hint: 'Till, kitchen, back office and the guest QR menu in more languages, for staff and guests',
  },
] as const;
export type Feature = (typeof FEATURES)[number]['key'];
export const FEATURE_KEYS = FEATURES.map((f) => f.key) as [Feature, ...Feature[]];
export const featureLabel = (key: Feature) => FEATURES.find((f) => f.key === key)!.label;

/** In every plan. Shown on the plan page so the smaller plan does not look empty. */
export const IN_EVERY_PLAN = [
  'Point of sale, kitchen display and printing',
  'Billing, split bills and cash drawer',
  'Tables, reservations and calendar',
  'Takeaway, delivery and riders',
  'Staff, roster and permissions',
  'QR menu and ordering from the table',
  'Installs as an app on tablets, phones and computers',
] as const;

/**
 * The free trial: one month, everything included. Accounts that DineLume opens from its own
 * panel start this way; so does an owner's own sign-up while card payments are not set up.
 */
export const TRIAL_DAYS = 30;
export const TRIAL_LABEL = '1 month';
/**
 * With card payments (Stripe) on, an owner's own sign-up starts with a first month for £1 on
 * the plan they choose; their card is then charged that plan's price every month.
 */
export const FIRST_MONTH_PENCE = 100;
export const FIRST_MONTH_LABEL = '£1';
/** How many locations one Premium owner may run (the first one included). */
export const MAX_LOCATIONS = 3;
/** A paid plan that has run out keeps working this long, so a late transfer never stops a service. */
export const GRACE_DAYS = 3;
const DAY = 86_400_000;

export const SUBSCRIPTION_STATES = [
  'AWAITING_CARD',
  'TRIAL',
  'ACTIVE',
  'PAST_DUE',
  'EXPIRED',
  'SUSPENDED',
] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];
export const SUBSCRIPTION_STATE_LABEL: Record<SubscriptionState, string> = {
  AWAITING_CARD: 'Payment needed',
  TRIAL: 'Free trial',
  ACTIVE: 'Active',
  PAST_DUE: 'Payment due',
  EXPIRED: 'Ended',
  SUSPENDED: 'Suspended',
};

export interface SubscriptionRow {
  /** As stored. The dates decide the rest, so nothing has to run at midnight to end a trial. */
  /** INCOMPLETE: signed up, but the card for the first month has not been added yet. */
  status: 'INCOMPLETE' | 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'EXPIRED' | 'CANCELLED';
  trialEndsAt: Date | null;
  /** null on an active plan: no end date (DineLume's own demo, a friend of the house). */
  currentPeriodEnd: Date | null;
  plan: { code: string; name: string; features: unknown };
}

export interface Access {
  state: SubscriptionState;
  /** Whether new orders may be started. Reading, open orders and bills always work. */
  canOrder: boolean;
  features: Feature[];
  /** When the trial or the paid time ends (or ended). */
  endsAt: string | null;
  /** Whole days left, counting today. 0 once it is over. */
  daysLeft: number | null;
  plan: { code: string; name: string } | null;
}

export function planFeatures(features: unknown): Feature[] {
  const f = (features ?? {}) as Record<string, unknown>;
  return FEATURE_KEYS.filter((k) => f[k] === true);
}

/** What a restaurant may do at this moment. */
export function accessOf(s: SubscriptionRow | null, now = new Date()): Access {
  if (!s)
    return {
      state: 'EXPIRED',
      canOrder: false,
      features: [...FEATURE_KEYS],
      endsAt: null,
      daysLeft: 0,
      plan: null,
    };
  const plan = { code: s.plan.code, name: s.plan.name };
  const left = (end: Date) => Math.max(0, Math.ceil((end.getTime() - now.getTime()) / DAY));
  const inTrial = !!s.trialEndsAt && s.trialEndsAt > now;
  const paid = s.status === 'ACTIVE' || s.status === 'PAST_DUE';
  const end = paid ? s.currentPeriodEnd : s.trialEndsAt;
  const base = { plan, endsAt: end?.toISOString() ?? null, daysLeft: end ? left(end) : null };
  // The trial opens everything, also when the restaurant has already paid for the smaller plan.
  // One that ended keeps everything readable; it only cannot start new orders.
  const features = inTrial || !paid ? [...FEATURE_KEYS] : planFeatures(s.plan.features);

  if (s.status === 'CANCELLED') return { ...base, state: 'SUSPENDED', canOrder: false, features };
  // The menu, tables and team can be set up on the chosen plan; orders start with the card.
  if (s.status === 'INCOMPLETE')
    return {
      ...base,
      state: 'AWAITING_CARD',
      canOrder: false,
      features: planFeatures(s.plan.features),
    };
  if (paid) {
    if (!end || end > now) return { ...base, state: 'ACTIVE', canOrder: true, features };
    if (end.getTime() + GRACE_DAYS * DAY > now.getTime())
      return { ...base, state: 'PAST_DUE', canOrder: true, features };
    return { ...base, state: 'EXPIRED', canOrder: false, features };
  }
  if (s.status === 'TRIAL' && inTrial) return { ...base, state: 'TRIAL', canOrder: true, features };
  return { ...base, state: 'EXPIRED', canOrder: false, features };
}

/** The same day some months on; 31 January + 1 month is the last day of February. */
export function addMonths(from: Date, months: number): Date {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** Paid time starts when what they already have runs out, so paying early loses nothing. */
export function paidFrom(
  s: Pick<SubscriptionRow, 'trialEndsAt' | 'currentPeriodEnd'>,
  now = new Date(),
) {
  return new Date(
    Math.max(now.getTime(), s.trialEndsAt?.getTime() ?? 0, s.currentPeriodEnd?.getTime() ?? 0),
  );
}

/** How a restaurant pays DineLume for its plan. CASH is only ever recorded by DineLume itself. */
export const SUB_PAYMENT_METHODS = ['BANK', 'CARD', 'PAYPAL', 'CASH'] as const;
/** Payments made before the move to the UK keep their method. */
export type SubPaymentMethod = (typeof SUB_PAYMENT_METHODS)[number] | 'JAZZCASH' | 'EASYPAISA';
export const SUB_PAYMENT_LABEL: Record<SubPaymentMethod, string> = {
  BANK: 'Bank transfer',
  CARD: 'Card',
  PAYPAL: 'PayPal',
  CASH: 'Cash',
  JAZZCASH: 'JazzCash',
  EASYPAISA: 'EasyPaisa',
};
export const PLAN_MONTHS = [1, 3, 6, 12] as const;

const months = z
  .number()
  .int()
  .refine((m) => (PLAN_MONTHS as readonly number[]).includes(m), 'Pick 1, 3, 6 or 12 months');

/** The owner says they have paid; DineLume checks it and switches the plan on. */
export const submitPaymentSchema = z
  .object({
    planId: z.uuid('Pick a plan'),
    months,
    method: z.enum(SUB_PAYMENT_METHODS).exclude(['CASH']),
    reference: z.string().trim().min(4, 'Type the transaction number').max(60),
  })
  .strict();

// ───────────── DineLume's own panel ─────────────

export const platformLoginSchema = z.object({
  email: z.string().trim().toLowerCase().min(1),
  password: z.string().min(1).max(200),
});
export const recordPaymentSchema = z
  .object({
    planId: z.uuid(),
    months,
    method: z.enum(SUB_PAYMENT_METHODS),
    amountPaisa: z.number().int().min(0).max(1_000_000_000),
    reference: z.string().trim().max(60).nullish(),
  })
  .strict();
export const extendTrialSchema = z.object({ days: z.number().int().min(1).max(90) }).strict();
export const rejectPaymentSchema = z
  .object({ note: z.string().trim().min(3, 'Say why, the owner reads it').max(200) })
  .strict();
export const platformSettingsSchema = z
  .object({
    paymentInfo: z.string().trim().max(1000),
    supportPhone: z.string().trim().max(30),
    bankTransfer: z.boolean().optional(),
  })
  .strict();

/** Stripe keys typed into DineLume's panel. A field left out keeps the saved key. */
export const stripeKeysSchema = z
  .object({
    secretKey: z
      .string()
      .trim()
      .regex(
        /^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/,
        'A Stripe secret key starts sk_test_ or sk_live_',
      )
      .optional(),
    webhookSecret: z
      .string()
      .trim()
      .regex(/^whsec_[A-Za-z0-9]{10,}$/, 'A webhook signing secret starts whsec_')
      .optional(),
  })
  .strict();
export const planPriceSchema = z
  .object({ pricePaisa: z.number().int().min(0).max(100_000_000) })
  .strict();

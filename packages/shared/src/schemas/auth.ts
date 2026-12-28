import { z } from 'zod';
import { ROLES } from '../roles.js';

export const pinSchema = z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits');

export const BUSINESS_TYPES = ['RESTAURANT', 'CAFE'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];
export const BUSINESS_TYPE_LABEL: Record<BusinessType, string> = {
  RESTAURANT: 'Restaurant',
  CAFE: 'Café',
};

export const signupSchema = z.object({
  businessType: z.enum(BUSINESS_TYPES).default('RESTAURANT'),
  restaurantName: z.string().trim().min(2).max(120),
  ownerName: z.string().trim().min(2).max(120),
  email: z.email().toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  phone: z.string().trim().max(30).optional(),
  /** The plan chosen at sign-up (BASIC, PRO or PREMIUM); used when card payments are on. */
  planCode: z.string().trim().toUpperCase().max(20).optional(),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email: z.email().toLowerCase(),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** PIN login happens on a till that already knows its restaurant (from its slug). */
export const pinLoginSchema = z.object({
  restaurantSlug: z.string().trim().min(1),
  pin: pinSchema,
});
export type PinLoginInput = z.infer<typeof pinLoginSchema>;

export const refreshSchema = z.object({ refreshToken: z.string().min(1) });

export const createStaffSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    role: z.enum(ROLES).exclude(['OWNER']),
    email: z.email().toLowerCase().optional(),
    password: z.string().min(8).max(200).optional(),
    pin: pinSchema.optional(),
    phone: z.string().trim().max(30).optional(),
  })
  .refine((s) => s.pin || (s.email && s.password), {
    message: 'Staff need a 4-digit PIN, or an email and password',
  });
export type CreateStaffInput = z.infer<typeof createStaffSchema>;

/** How long a sign-in link from DineLume's panel stays usable. */
export const SETUP_LINK_DAYS = 7;
export const PASSWORD_MIN = 8;

/** DineLume's panel opens an account for a restaurant or cafe; the owner sets the password. */
export const onboardRestaurantSchema = z
  .object({
    businessType: z.enum(BUSINESS_TYPES),
    restaurantName: z.string().trim().min(2).max(120),
    city: z.string().trim().max(60).optional(),
    phone: z.string().trim().max(30).optional(),
    ownerName: z.string().trim().min(2).max(120),
    ownerEmail: z.email().toLowerCase(),
    trialDays: z.number().int().min(1).max(90),
  })
  .strict();
export type OnboardRestaurantInput = z.infer<typeof onboardRestaurantSchema>;

export const choosePasswordSchema = z
  .object({
    token: z.string().min(20).max(200),
    password: z
      .string()
      .min(PASSWORD_MIN, `Password must be at least ${PASSWORD_MIN} characters`)
      .max(200),
  })
  .strict();

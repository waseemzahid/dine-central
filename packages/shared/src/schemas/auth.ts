import { z } from 'zod';
import { ROLES } from '../roles.js';

export const pinSchema = z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits');

export const signupSchema = z.object({
  restaurantName: z.string().trim().min(2).max(120),
  ownerName: z.string().trim().min(2).max(120),
  email: z.email().toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  phone: z.string().trim().max(30).optional(),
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

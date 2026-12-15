import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Permission, Role } from '@dine/shared';
import { forbidden } from './errors.js';
import { rolesWith } from './permissions.js';
import { prisma } from './prisma.js';
import { hashPin } from './tokens.js';

/**
 * Some till actions need a manager's say-so: discounts, voiding food the kitchen already has,
 * reopening a printed bill, refunds. Staff whose role has the permission (Day 26: the owner's
 * matrix) approve their own action; anyone else sends the 4-digit PIN of someone who has it,
 * and that person is recorded.
 *
 * Replies 403 with code APPROVAL_NEEDED (no PIN sent) or APPROVAL_PIN_WRONG, which the till
 * answers by showing the PIN pad.
 */
export async function approvedBy(
  actor: { restaurantId: string; userId: string; role: Role },
  pin: string | undefined,
  permission: Permission,
  what: string,
): Promise<string> {
  const allowed = await rolesWith(actor.restaurantId, permission);
  if (allowed.includes(actor.role)) return actor.userId;
  const who = !allowed.includes('MANAGER')
    ? "the owner's"
    : allowed.includes('CASHIER')
      ? "a cashier's or manager's"
      : "a manager's";
  if (!pin) throw forbidden(`${what} needs ${who} PIN`, 'APPROVAL_NEEDED');
  const approver = await prisma.user.findUnique({
    where: {
      restaurantId_pinHash: {
        restaurantId: actor.restaurantId,
        pinHash: hashPin(actor.restaurantId, pin),
      },
    },
    select: { id: true, role: true, status: true },
  });
  if (!approver || approver.status !== 'ACTIVE' || !allowed.includes(approver.role))
    throw forbidden('That PIN cannot approve this', 'APPROVAL_PIN_WRONG');
  return approver.id;
}

/**
 * Slows down PIN guessing: requests that carry an approval PIN are limited per signed-in user,
 * and only failed ones count.
 */
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => `approval:${req.auth?.userId ?? 'anonymous'}`,
  message: {
    error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many wrong PINs. Try again in 15 minutes.' },
  },
});

export function limitApprovals(req: Request, res: Response, next: NextFunction) {
  if (req.body && typeof req.body === 'object' && 'approvalPin' in req.body)
    return limiter(req, res, next);
  next();
}

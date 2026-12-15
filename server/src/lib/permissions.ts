import { PERMISSION_KEYS, ROLES, roleCan, type Permission, type Role } from '@dine/shared';
import type { NextFunction, Request, Response } from 'express';
import { tenant } from '../middleware/auth.js';
import { forbidden } from './errors.js';
import { prisma } from './prisma.js';

/**
 * The owner's permission matrix (Day 26). Read fresh every time, so switching something off
 * takes effect on the very next tap of any till.
 */
const rulesFor = (restaurantId: string) =>
  prisma.rolePermission.findMany({
    where: { restaurantId },
    select: { role: true, permission: true, allowed: true },
  });

export async function can(restaurantId: string, role: Role, ...any: Permission[]) {
  if (role === 'OWNER') return true;
  const rules = await rulesFor(restaurantId);
  return any.some((p) => roleCan(role, p, rules));
}

/** Everything a role may do right now. */
export async function permissionsOf(restaurantId: string, role: Role): Promise<Permission[]> {
  const rules = await rulesFor(restaurantId);
  return PERMISSION_KEYS.filter((p) => roleCan(role, p, rules));
}

/** Every role that has the permission right now. */
export async function rolesWith(restaurantId: string, permission: Permission): Promise<Role[]> {
  const rules = await rulesFor(restaurantId);
  return ROLES.filter((r) => roleCan(r, permission, rules));
}

/** Lets the request through when the role has any of these. Use after requireAuth. */
export function requirePermission(...any: Permission[]) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const { restaurantId, role } = tenant(req);
    if (!(await can(restaurantId, role, ...any)))
      throw forbidden('The owner has not given your role permission for this', 'NO_PERMISSION');
    next();
  };
}

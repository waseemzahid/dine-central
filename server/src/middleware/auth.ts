import type { NextFunction, Request, Response } from 'express';
import type { Role } from '@dine/shared';
import { forbidden, unauthorized } from '../lib/errors.js';
import { verifyAccessToken } from '../lib/tokens.js';

export interface AuthContext {
  userId: string;
  restaurantId: string;
  role: Role;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}

/** Verifies the Bearer access token and attaches the tenant to the request. */
export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return next(unauthorized());
  try {
    const claims = verifyAccessToken(header.slice(7));
    req.auth = { userId: claims.sub, restaurantId: claims.rid, role: claims.role };
    next();
  } catch {
    next(unauthorized('Your session has expired, please sign in again', 'TOKEN_INVALID'));
  }
}

/** Allows only the listed roles. Use after requireAuth. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) return next(unauthorized());
    if (!roles.includes(req.auth.role)) return next(forbidden());
    next();
  };
}

/** The tenant for this request. Every query must filter by its restaurantId. */
export function tenant(req: Request): AuthContext {
  if (!req.auth) throw unauthorized();
  return req.auth;
}

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../env.js';
import { notFound, unauthorized } from './errors.js';
import { sha256 } from './tokens.js';

/**
 * Dine Central's own sign-in (Day 36). There is one super admin, set by PLATFORM_ADMIN_EMAIL and
 * PLATFORM_ADMIN_PASSWORD on the server; without them the panel does not exist.
 *
 * Its token is signed with a key of its own, made from the password: it opens no restaurant, a
 * restaurant's token never opens the panel, and changing the password signs everyone out.
 */
export const MIN_PLATFORM_PASSWORD = 12;

declare module 'express-serve-static-core' {
  interface Request {
    platformAdmin?: string;
  }
}

function config() {
  const email = env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
  const password = env.PLATFORM_ADMIN_PASSWORD;
  if (!email || !password) throw notFound();
  return {
    email,
    password,
    key: createHmac('sha256', env.JWT_ACCESS_SECRET)
      .update(`platform:${email}:${password}`)
      .digest('hex'),
  };
}

const same = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));

export function platformLogin(email: string, password: string) {
  const c = config();
  // A weak password here would open every restaurant's account: it is not accepted at all.
  if (c.password.length < MIN_PLATFORM_PASSWORD)
    throw unauthorized(
      `PLATFORM_ADMIN_PASSWORD on the server must be at least ${MIN_PLATFORM_PASSWORD} characters`,
      'WEAK_PLATFORM_PASSWORD',
    );
  const okEmail = same(email, c.email);
  const okPassword = same(password, c.password);
  if (!okEmail || !okPassword) throw unauthorized('Wrong email or password', 'BAD_CREDENTIALS');
  return { email: c.email, token: jwt.sign({ sub: c.email }, c.key, { expiresIn: '12h' }) };
}

export function requirePlatformAdmin(req: Request, _res: Response, next: NextFunction) {
  const c = config();
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw unauthorized();
  try {
    jwt.verify(header.slice(7), c.key);
  } catch {
    throw unauthorized('Please sign in again', 'TOKEN_INVALID');
  }
  req.platformAdmin = c.email;
  next();
}

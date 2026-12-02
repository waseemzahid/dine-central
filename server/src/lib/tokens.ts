import { createHash, createHmac, randomBytes } from 'node:crypto';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { Role } from '@dine/shared';
import { env } from '../env.js';
import { prisma } from './prisma.js';

export interface AccessClaims {
  sub: string; // user id
  rid: string; // restaurant id: the tenant every query is scoped to
  role: Role;
}

export function signAccessToken(claims: AccessClaims): string {
  return jwt.sign(claims, env.JWT_ACCESS_SECRET, {
    expiresIn: env.ACCESS_TOKEN_TTL as SignOptions['expiresIn'],
  });
}

export function verifyAccessToken(token: string): AccessClaims {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET);
  if (typeof decoded !== 'object' || !decoded.sub || !decoded.rid || !decoded.role) {
    throw new Error('Malformed token');
  }
  return { sub: decoded.sub, rid: decoded.rid as string, role: decoded.role as Role };
}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** Issues an opaque refresh token; only its hash is stored. */
export async function issueRefreshToken(userId: string, restaurantId: string): Promise<string> {
  const token = randomBytes(48).toString('base64url');
  await prisma.refreshToken.create({
    data: {
      userId,
      restaurantId,
      tokenHash: sha256(token),
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000),
    },
  });
  return token;
}

/** Deterministic PIN hash, scoped to one restaurant. See User.pinHash in the schema. */
export function hashPin(restaurantId: string, pin: string): string {
  return createHmac('sha256', env.PIN_PEPPER).update(`${restaurantId}:${pin}`).digest('hex');
}

export async function issueTokens(user: { id: string; restaurantId: string; role: Role }) {
  const accessToken = signAccessToken({ sub: user.id, rid: user.restaurantId, role: user.role });
  const refreshToken = await issueRefreshToken(user.id, user.restaurantId);
  return { accessToken, refreshToken };
}

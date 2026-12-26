import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { env } from '../env.js';

/**
 * Encryption for secrets kept in the database (Day 33: the restaurant's WhatsApp token).
 * AES-256-GCM with a key derived from SECRETS_KEY, or PIN_PEPPER when that is not set, so a
 * copy of the database alone does not give the tokens away.
 *
 * Changing the key makes saved tokens unreadable: the owner then pastes the token again.
 */
const key = Buffer.from(
  hkdfSync('sha256', env.SECRETS_KEY ?? env.PIN_PEPPER, 'dine-central', 'stored-secrets', 32),
);

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decrypt(sealed: string): string | null {
  const [v, iv, tag, data] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !data) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

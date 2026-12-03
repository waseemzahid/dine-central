import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { UPLOADS_PREFIX } from '@dine/shared';
import { env } from '../env.js';
import { badRequest, HttpError } from './errors.js';

/** Absolute folder that local uploads are written to and served from. */
export const storageRoot = isAbsolute(env.UPLOAD_DIR)
  ? env.UPLOAD_DIR
  : resolve(process.cwd(), env.UPLOAD_DIR);

type ImageKind = { ext: 'jpg' | 'png' | 'webp' };

/** Identify the image from its first bytes; the Content-Type header alone is not trusted. */
export function sniffImage(buf: Buffer): ImageKind | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { ext: 'png' };
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP')
    return { ext: 'webp' };
  return null;
}

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;

/**
 * Stores a dish photo and returns the URL to save on the dish.
 *  - Vercel Blob when BLOB_READ_WRITE_TOKEN is set (Vercel adds it when a Blob store is
 *    connected to the project): returns a public https:// URL.
 *  - Otherwise local disk, served from /api/uploads/ (development, or one long-lived server).
 */
export async function saveImage(restaurantId: string, data: Buffer): Promise<string> {
  const kind = sniffImage(data);
  if (!kind) throw badRequest('Upload a JPG, PNG or WebP image', 'BAD_IMAGE');

  const fileName = `${randomUUID()}.${kind.ext}`;

  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { put } = await import('@vercel/blob');
    const blob = await put(`dishes/${restaurantId}/${fileName}`, data, {
      access: 'public',
      contentType: MIME[kind.ext],
      cacheControlMaxAge: 365 * 24 * 60 * 60,
    });
    return blob.url;
  }
  if (process.env.VERCEL) {
    // A serverless disk is thrown away after each request, so a saved photo would vanish.
    throw new HttpError(
      503,
      'Photo storage is not set up. In Vercel, open Storage and connect a Blob store to this project.',
      'NO_PHOTO_STORAGE',
    );
  }
  const dir = join(storageRoot, restaurantId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, fileName), data);
  return `${UPLOADS_PREFIX}${restaurantId}/${fileName}`;
}

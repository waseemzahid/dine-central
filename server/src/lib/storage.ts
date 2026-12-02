import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { UPLOADS_PREFIX } from '@dine/shared';
import { env } from '../env.js';
import { badRequest } from './errors.js';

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

/**
 * Stores a dish photo and returns the URL to save on the dish.
 * Local disk for now; an S3 driver goes behind this same function on deploy day.
 */
export async function saveImage(restaurantId: string, data: Buffer): Promise<string> {
  const kind = sniffImage(data);
  if (!kind) throw badRequest('Upload a JPG, PNG or WebP image', 'BAD_IMAGE');

  const fileName = `${randomUUID()}.${kind.ext}`;
  const dir = join(storageRoot, restaurantId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, fileName), data);
  return `${UPLOADS_PREFIX}${restaurantId}/${fileName}`;
}

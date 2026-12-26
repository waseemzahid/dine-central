import express, { Router } from 'express';
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  captionIdeas,
  formatPaisa,
  socialPostSchema,
  socialRangeSchema,
  updateSocialPostSchema,
} from '@dine/shared';
import { z } from 'zod';
import { dayRange, timezoneOf } from '../lib/dates.js';
import { badRequest, notFound } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { saveImage } from '../lib/storage.js';
import { requireFeature } from '../lib/subscription.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Social media planner (Popular and Premium). Owners and managers plan posts with a caption,
 * a photo and a time; the back office reminds them on the day and they publish by hand.
 */
export const socialRouter = Router();
socialRouter.use(requireAuth, requireRole('OWNER', 'MANAGER'), requireFeature('socialPlanner'));
const idParam = z.object({ id: z.uuid() });

async function owned(restaurantId: string, id: string) {
  const post = await prisma.socialPost.findFirst({ where: { id, restaurantId } });
  if (!post) throw notFound('Post not found');
  return post;
}

async function checkDish(restaurantId: string, menuItemId: string | null | undefined) {
  if (!menuItemId) return;
  const dish = await prisma.menuItem.findFirst({ where: { id: menuItemId, restaurantId } });
  if (!dish) throw badRequest('That dish is not on this menu', 'BAD_DISH');
}

/** Posts between two local dates (both included), oldest first. */
socialRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { from, to } = socialRangeSchema.parse(req.query);
  const tz = await timezoneOf(restaurantId);
  const start = dayRange(from, tz).from;
  const end = dayRange(to, tz).to;
  const posts = await prisma.socialPost.findMany({
    where: { restaurantId, scheduledAt: { gte: start, lt: end } },
    orderBy: { scheduledAt: 'asc' },
  });
  res.json(posts);
});

/** Planned posts whose time has come and that nobody has marked as posted: the reminder. */
socialRouter.get('/due', async (req, res) => {
  const { restaurantId } = tenant(req);
  const posts = await prisma.socialPost.findMany({
    where: { restaurantId, status: 'PLANNED', scheduledAt: { lte: new Date() } },
    orderBy: { scheduledAt: 'asc' },
    take: 20,
  });
  res.json(posts);
});

/** Dishes with photos to post about, each with ready-made captions. */
socialRouter.get('/ideas', async (req, res) => {
  const { restaurantId } = tenant(req);
  const [restaurant, settings, dishes] = await Promise.all([
    prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId } }),
    prisma.restaurantSettings.findUnique({ where: { restaurantId } }),
    prisma.menuItem.findMany({
      where: { restaurantId, isActive: true, imageUrl: { not: null } },
      orderBy: { name: 'asc' },
      take: 200,
    }),
  ]);
  const symbol = settings?.currencySymbol ?? '£';
  res.json(
    dishes.map((d) => ({
      id: d.id,
      name: d.name,
      imageUrl: d.imageUrl,
      captions: captionIdeas({
        name: d.name,
        description: d.description,
        price: d.pricePaisa ? formatPaisa(d.pricePaisa, symbol) : null,
        restaurant: restaurant.name,
        phone: restaurant.phone,
      }),
    })),
  );
});

socialRouter.post('/', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = socialPostSchema.parse(req.body);
  await checkDish(restaurantId, input.menuItemId);
  const post = await prisma.socialPost.create({
    data: {
      restaurantId,
      createdById: userId,
      platforms: input.platforms,
      caption: input.caption,
      imageUrl: input.imageUrl ?? null,
      menuItemId: input.menuItemId ?? null,
      scheduledAt: new Date(input.scheduledAt),
      status: input.status,
      postedAt: input.status === 'POSTED' ? new Date() : null,
    },
  });
  res.status(201).json(post);
});

socialRouter.patch('/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  const input = updateSocialPostSchema.parse(req.body);
  const before = await owned(restaurantId, id);
  await checkDish(restaurantId, input.menuItemId);
  const status = input.status ?? before.status;
  const post = await prisma.socialPost.update({
    where: { id },
    data: {
      ...(input.platforms && { platforms: input.platforms }),
      ...(input.caption !== undefined && { caption: input.caption }),
      ...(input.imageUrl !== undefined && { imageUrl: input.imageUrl ?? null }),
      ...(input.menuItemId !== undefined && { menuItemId: input.menuItemId ?? null }),
      ...(input.scheduledAt && { scheduledAt: new Date(input.scheduledAt) }),
      status,
      postedAt: status === 'POSTED' ? (before.postedAt ?? new Date()) : null,
    },
  });
  res.json(post);
});

socialRouter.delete('/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { id } = idParam.parse(req.params);
  await owned(restaurantId, id);
  await prisma.socialPost.delete({ where: { id } });
  res.status(204).end();
});

/** A photo of their own for a post, as the raw request body (JPG, PNG or WebP). */
socialRouter.post(
  '/photo',
  express.raw({ type: [...IMAGE_TYPES], limit: MAX_IMAGE_BYTES }),
  async (req, res) => {
    const { restaurantId } = tenant(req);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0)
      throw badRequest('Send a JPG, PNG or WebP image as the request body', 'BAD_IMAGE');
    res.status(201).json({ imageUrl: await saveImage(restaurantId, req.body) });
  },
);

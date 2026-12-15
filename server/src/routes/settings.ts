import express, { Router } from 'express';
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  updateRestaurantSchema,
  updateSettingsSchema,
} from '@dine/shared';
import { timezoneOf } from '../lib/dates.js';
import { badRequest } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { saveImage } from '../lib/storage.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

export const settingsRouter = Router();
settingsRouter.use(requireAuth);

/** Any signed-in staff member can read settings: the till needs tax and currency. */
settingsRouter.get('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const settings = await prisma.restaurantSettings.upsert({
    where: { restaurantId },
    create: { restaurantId },
    update: {},
  });
  res.json(settings);
});

/** Owner only: tax, service charge and currency change what every bill adds up to. */
settingsRouter.patch('/', requireRole('OWNER'), async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = updateSettingsSchema.parse(req.body);
  const newDays = !!input.timezone && input.timezone !== (await timezoneOf(restaurantId));
  const settings = await prisma.restaurantSettings.upsert({
    where: { restaurantId },
    create: { restaurantId, ...input },
    update: input,
  });
  // Another time zone cuts the days elsewhere: finished days are added up again (Day 29).
  if (newDays) await prisma.dailySummary.deleteMany({ where: { restaurantId } });
  res.json(settings);
});

// ───────────────────────── The restaurant on the receipt (Day 14) ─────────────────────────

const restaurantFields = {
  id: true,
  name: true,
  slug: true,
  phone: true,
  address: true,
  city: true,
  logoUrl: true,
} as const;

settingsRouter.get('/restaurant', async (req, res) => {
  const { restaurantId } = tenant(req);
  res.json(
    await prisma.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
      select: restaurantFields,
    }),
  );
});

settingsRouter.patch('/restaurant', requireRole('OWNER', 'MANAGER'), async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = updateRestaurantSchema.parse(req.body);
  res.json(
    await prisma.restaurant.update({
      where: { id: restaurantId },
      data: input,
      select: restaurantFields,
    }),
  );
});

/** The receipt logo, as the raw request body (JPG or PNG print best; max 2 MB). */
settingsRouter.post(
  '/logo',
  requireRole('OWNER', 'MANAGER'),
  express.raw({ type: [...IMAGE_TYPES], limit: MAX_IMAGE_BYTES }),
  async (req, res) => {
    const { restaurantId } = tenant(req);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0)
      throw badRequest('Send a JPG or PNG image as the request body', 'BAD_IMAGE');
    const logoUrl = await saveImage(restaurantId, req.body);
    res.status(201).json(
      await prisma.restaurant.update({
        where: { id: restaurantId },
        data: { logoUrl },
        select: restaurantFields,
      }),
    );
  },
);

settingsRouter.delete('/logo', requireRole('OWNER', 'MANAGER'), async (req, res) => {
  const { restaurantId } = tenant(req);
  res.json(
    await prisma.restaurant.update({
      where: { id: restaurantId },
      data: { logoUrl: null },
      select: restaurantFields,
    }),
  );
});

import { Router } from 'express';
import { updateSettingsSchema } from '@dine/shared';
import { prisma } from '../lib/prisma.js';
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
  const settings = await prisma.restaurantSettings.upsert({
    where: { restaurantId },
    create: { restaurantId, ...input },
    update: input,
  });
  res.json(settings);
});

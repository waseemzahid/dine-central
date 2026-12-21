import { SETUP_STEPS, setupProgressSchema } from '@dine/shared';
import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * The setup wizard (Day 37). The steps themselves use the normal settings, menu, floor and staff
 * routes; this only remembers how far the owner got, so they can stop and come back.
 *
 *   GET   /api/onboarding            step, what is there already, and whether a bill was paid
 *   PATCH /api/onboarding            { step }
 *   POST  /api/onboarding/finish     closes the wizard for good
 */
export const onboardingRouter = Router();
onboardingRouter.use(requireAuth, requireRole('OWNER', 'MANAGER'));

async function progress(restaurantId: string) {
  const [r, dishes, tables, staff, paid] = await Promise.all([
    prisma.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
      select: { setupStep: true, onboardedAt: true },
    }),
    prisma.menuItem.count({ where: { restaurantId, isActive: true } }),
    prisma.diningTable.count({ where: { restaurantId, isActive: true } }),
    prisma.user.count({ where: { restaurantId, status: 'ACTIVE', role: { not: 'OWNER' } } }),
    prisma.invoice.findFirst({ where: { restaurantId, status: 'PAID' }, select: { id: true } }),
  ]);
  return {
    step: r.setupStep,
    done: r.onboardedAt !== null,
    counts: { dishes, tables, staff },
    firstBill: paid !== null,
  };
}

onboardingRouter.get('/', async (req, res) => {
  res.json(await progress(tenant(req).restaurantId));
});

onboardingRouter.patch('/', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { step } = setupProgressSchema.parse(req.body);
  await prisma.restaurant.update({ where: { id: restaurantId }, data: { setupStep: step } });
  res.json(await progress(restaurantId));
});

onboardingRouter.post('/finish', async (req, res) => {
  const { restaurantId } = tenant(req);
  await prisma.restaurant.updateMany({
    where: { id: restaurantId, onboardedAt: null },
    data: { onboardedAt: new Date(), setupStep: SETUP_STEPS.length },
  });
  res.json(await progress(restaurantId));
});

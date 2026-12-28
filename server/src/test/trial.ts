import { prisma } from '../lib/prisma.js';

/**
 * Tests only: an owner's own sign-up now waits for payment, so the feature tests start the way
 * an account DineLume opens from its panel does: a month's trial with everything open.
 */
export async function openTrial(restaurantId: string) {
  const basic = await prisma.plan.findUniqueOrThrow({ where: { code: 'BASIC' } });
  await prisma.subscription.updateMany({
    where: { restaurantId },
    data: {
      status: 'TRIAL',
      planId: basic.id,
      trialEndsAt: new Date(Date.now() + 30 * 86_400_000),
    },
  });
}

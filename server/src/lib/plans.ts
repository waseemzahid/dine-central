import { TRIAL_DAYS } from '@dine/shared';
import { prisma } from './prisma.js';

export { TRIAL_DAYS };

/**
 * Built-in plans. Prices are monthly, in pence; DineLume changes them in its own panel.
 * `features` is what the plan opens on top of what every plan has (FEATURES in packages/shared).
 */
export const DEFAULT_PLANS = [
  {
    code: 'BASIC',
    name: 'Basic',
    pricePaisa: 4900, // £49 / month (placeholder until pricing is decided)
    features: {},
  },
  {
    code: 'PRO',
    name: 'Pro',
    pricePaisa: 9900, // £99 / month (placeholder)
    features: {
      inventory: true,
      loyalty: true,
      whatsapp: true,
      analytics: true,
    },
  },
] as const;

export async function ensurePlans() {
  for (const plan of DEFAULT_PLANS) {
    await prisma.plan.upsert({
      where: { code: plan.code },
      create: { ...plan, features: plan.features },
      update: {},
    });
  }
}

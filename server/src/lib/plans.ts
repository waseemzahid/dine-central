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
    pricePaisa: 4900, // £49 / month
    features: { inventory: true },
  },
  {
    code: 'PRO',
    name: 'Popular',
    pricePaisa: 7900, // £79 / month
    features: {
      inventory: true,
      loyalty: true,
      whatsapp: true,
      analytics: true,
      socialPlanner: true,
    },
  },
  {
    code: 'PREMIUM',
    name: 'Premium',
    pricePaisa: 12900, // £129 / month
    features: {
      inventory: true,
      loyalty: true,
      whatsapp: true,
      analytics: true,
      socialPlanner: true,
      multiLocation: true,
      multiLanguage: true,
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

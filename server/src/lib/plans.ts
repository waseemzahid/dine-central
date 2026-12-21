import { TRIAL_DAYS } from '@dine/shared';
import { prisma } from './prisma.js';

export { TRIAL_DAYS };

/**
 * Built-in plans. Prices are monthly, in paisa; Dine Central changes them in its own panel.
 * `features` is what the plan opens on top of what every plan has (FEATURES in packages/shared).
 */
export const DEFAULT_PLANS = [
  {
    code: 'BASIC',
    name: 'Basic',
    pricePaisa: 500000, // Rs 5,000 / month (placeholder until pricing is decided)
    features: {},
  },
  {
    code: 'PRO',
    name: 'Pro',
    pricePaisa: 1200000, // Rs 12,000 / month (placeholder)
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

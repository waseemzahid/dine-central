import { prisma } from './prisma.js';

export const TRIAL_DAYS = 14;

/** Built-in plans. Prices are monthly, in paisa. Day 36 turns `features` into feature locks. */
export const DEFAULT_PLANS = [
  {
    code: 'BASIC',
    name: 'Basic',
    pricePaisa: 500000, // Rs 5,000 / month (placeholder until pricing is decided)
    features: { pos: true, kitchen: true, billing: true, reservations: true, maxTills: 2 },
  },
  {
    code: 'PRO',
    name: 'Pro',
    pricePaisa: 1200000, // Rs 12,000 / month (placeholder)
    features: {
      pos: true,
      kitchen: true,
      billing: true,
      reservations: true,
      inventory: true,
      loyalty: true,
      whatsapp: true,
      analytics: true,
      maxTills: 10,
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

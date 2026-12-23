import { describe, expect, it } from 'vitest';
import { TEMPLATE_ROWS, parseCsv, readMenuRows, readPrice } from './menu-import.js';
import {
  FEATURE_KEYS,
  accessOf,
  addMonths,
  paidFrom,
  type SubscriptionRow,
} from './subscription.js';

const now = new Date('2026-12-21T10:00:00Z');
const inDays = (n: number) => new Date(now.getTime() + n * 86_400_000);
const BASIC = { code: 'BASIC', name: 'Basic', features: {} };
const PRO = { code: 'PRO', name: 'Pro', features: { inventory: true, loyalty: true } };
const sub = (s: Partial<SubscriptionRow>): SubscriptionRow => ({
  status: 'TRIAL',
  trialEndsAt: null,
  currentPeriodEnd: null,
  plan: BASIC,
  ...s,
});

describe('what a plan opens (Day 36)', () => {
  it('a running trial opens everything', () => {
    const a = accessOf(sub({ trialEndsAt: inDays(5) }), now);
    expect(a).toMatchObject({ state: 'TRIAL', canOrder: true, daysLeft: 5 });
    expect(a.features).toEqual(FEATURE_KEYS);
  });

  it('a trial that ended stops new orders and keeps the modules readable', () => {
    const a = accessOf(sub({ trialEndsAt: inDays(-0.01) }), now);
    expect(a).toMatchObject({ state: 'EXPIRED', canOrder: false, daysLeft: 0 });
    expect(a.features).toEqual(FEATURE_KEYS);
  });

  it('a paid plan opens its own features, with three days of grace at the end', () => {
    const paid = (end: number) =>
      accessOf(sub({ status: 'ACTIVE', plan: PRO, currentPeriodEnd: inDays(end) }), now);
    expect(paid(10)).toMatchObject({ state: 'ACTIVE', canOrder: true });
    expect(paid(10).features).toEqual(['inventory', 'loyalty']);
    expect(paid(-2)).toMatchObject({ state: 'PAST_DUE', canOrder: true });
    expect(paid(-3.1)).toMatchObject({ state: 'EXPIRED', canOrder: false });
  });

  it('paying for Basic during the trial keeps the trial open until it ends', () => {
    const row = sub({ status: 'ACTIVE', trialEndsAt: inDays(4), currentPeriodEnd: inDays(34) });
    expect(accessOf(row, now).features).toEqual(FEATURE_KEYS);
    expect(accessOf(row, inDays(5)).features).toEqual([]);
  });

  it('suspended beats every date; no end date means no end', () => {
    const paid = { plan: PRO, currentPeriodEnd: inDays(20) };
    expect(accessOf(sub({ ...paid, status: 'CANCELLED' }), now)).toMatchObject({
      state: 'SUSPENDED',
      canOrder: false,
    });
    expect(accessOf(sub({ plan: PRO, status: 'ACTIVE' }), now)).toMatchObject({
      state: 'ACTIVE',
      canOrder: true,
      endsAt: null,
      daysLeft: null,
    });
    expect(accessOf(null, now).canOrder).toBe(false);
  });

  it('paying early loses nothing, and months end on a real day', () => {
    expect(paidFrom({ trialEndsAt: inDays(4), currentPeriodEnd: null }, now)).toEqual(inDays(4));
    expect(paidFrom({ trialEndsAt: inDays(-9), currentPeriodEnd: inDays(-1) }, now)).toEqual(now);
    expect(addMonths(new Date('2027-01-31T09:00:00Z'), 1).toISOString()).toBe(
      '2027-02-28T09:00:00.000Z',
    );
    expect(addMonths(new Date('2026-12-21T09:00:00Z'), 12).toISOString()).toBe(
      '2027-12-21T09:00:00.000Z',
    );
  });
});

describe('the menu from a spreadsheet (Day 37)', () => {
  it('reads prices the way people write them', () => {
    expect(readPrice(8.95)).toBe(895);
    expect(readPrice('£12.50')).toBe(1250);
    expect(readPrice('1,250.00 GBP')).toBe(125000);
    expect(readPrice('Rs. 1,250/-')).toBe(125000);
    expect(readPrice('PKR 1,25,000')).toBe(12500000);
    expect(readPrice('99.5')).toBe(9950);
    for (const bad of ['', 'ask', '-5', '12.345', '1.2.3', null, NaN, -1])
      expect(readPrice(bad)).toBeNull();
  });

  it('reads commas, semicolons, tabs and quotes', () => {
    expect(parseCsv('\uFEFFDish,Price\r\n"Naan, ""big""",120\r\n')).toEqual([
      ['Dish', 'Price'],
      ['Naan, "big"', '120'],
    ]);
    expect(parseCsv('Dish;Price\nNaan;1,250')[1]).toEqual(['Naan', '1,250']);
    expect(parseCsv('Dish\tPrice\nNaan\t120')[1]).toEqual(['Naan', '120']);
  });

  it('the example sheet imports as it is', () => {
    const { dishes, problems } = readMenuRows(TEMPLATE_ROWS);
    expect(problems).toEqual([]);
    expect(dishes).toHaveLength(5);
    expect(dishes.find((d) => d.name === 'Chicken Karahi')).toMatchObject({
      category: 'Karahi',
      pricePaisa: 1295,
      tags: ['SPICY', 'BESTSELLER'],
      sizes: [
        { name: 'Half', pricePaisa: 1295 },
        { name: 'Full', pricePaisa: 2295 },
      ],
    });
  });

  it('empty cells mean "the same as above", and a title row on top is skipped', () => {
    const { dishes, problems } = readMenuRows([
      ['Lahori Bites'],
      [],
      ['Section', 'Item Name', 'Size', 'Rate (Rs)'],
      ['Karahi', 'Chicken Karahi', 'Half', 1500],
      ['', '', 'Full', 2800],
      ['', 'Daal', '', '690'],
      ['Breads', '', '', ''],
      ['', 'Naan', '', 60],
    ]);
    expect(problems).toEqual([]);
    expect(dishes.map((d) => [d.category, d.name, d.sizes.length])).toEqual([
      ['Karahi', 'Chicken Karahi', 2],
      ['Karahi', 'Daal', 0],
      ['Breads', 'Naan', 0],
    ]);
  });

  it('names the row of everything it cannot use', () => {
    const { dishes, problems } = readMenuRows([
      ['Dish', 'Price', 'Size'],
      ['Naan', 60, ''],
      ['Naan', 80, ''],
      ['Kheer', 'ask us', ''],
      ['', 100, ''],
      ['Lassi', 200, 'Big'],
      ['Lassi', 250, 'big'],
    ]);
    expect(dishes.map((d) => d.name)).toEqual(['Naan', 'Lassi']);
    expect(problems.map((p) => p.row)).toEqual([3, 4, 5, 7]);
    expect(readMenuRows([['Food', 'How much']]).problems[0].message).toMatch(/Dish and Price/);
  });
});

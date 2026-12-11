import { describe, expect, it } from 'vitest';
import {
  averageCost,
  daysUntil,
  lotsLeft,
  showAmount,
  stockState,
  valueOf,
  wasteSchema,
} from './schemas/stock.js';

describe('stock (Days 24-25)', () => {
  it('value is quantity × cost, rounded once, the same for plus and minus', () => {
    expect(valueOf(2400, 'KG', 80000)).toBe(192000); // 2.4 kg at Rs 800
    expect(valueOf(-2400, 'KG', 80000)).toBe(-192000);
    expect(valueOf(0.5, 'KG', 1000)).toBe(1); // half a paisa rounds away from zero
    expect(valueOf(-0.5, 'KG', 1000)).toBe(-1);
    expect(valueOf(100_000_000, 'KG', 100_000_000)).toBe(10_000_000_000_000); // no drift when big
  });

  it('goods at another price move the cost to the weighted average', () => {
    const kg = (n: number, rupees: number) => ({ base: n * 1000, costPaisa: rupees * 100 });
    expect(averageCost(kg(4, 800), kg(6, 900))).toBe(86000);
    expect(averageCost(kg(0, 800), kg(6, 900))).toBe(90000);
    expect(averageCost(kg(-3, 800), kg(6, 900))).toBe(90000); // nothing there to average with
  });

  it('shows amounts in the unit they are bought in', () => {
    expect(showAmount(2400, 'KG')).toBe('2.4 kg');
    expect(showAmount(1234567, 'G')).toBe('1,234,567 g');
    expect(showAmount(-30, 'KG')).toBe('-0.03 kg');
    expect(showAmount(12, 'PCS')).toBe('12 pcs');
  });

  it('low, out and below zero', () => {
    expect(stockState(500, null)).toBe('OK');
    expect(stockState(501, 500)).toBe('OK');
    expect(stockState(500, 500)).toBe('LOW');
    expect(stockState(0, 500)).toBe('OUT');
    expect(stockState(-1, null)).toBe('BELOW_ZERO');
  });

  it('the oldest date is used first, so the latest dates are what is left', () => {
    const lots = [
      { id: 'old', quantity: 5, expiresOn: '2026-12-12' },
      { id: 'new', quantity: 5, expiresOn: '2026-12-20' },
    ];
    const left = (stock: number) => lotsLeft(lots, stock).map((l) => [l.id, l.left]);
    expect(left(10)).toEqual([
      ['old', 5],
      ['new', 5],
    ]);
    expect(left(7)).toEqual([
      ['old', 2],
      ['new', 5],
    ]);
    expect(left(5)).toEqual([['new', 5]]);
    expect(left(-2)).toEqual([]);
    expect(daysUntil('2026-12-12', '2026-12-11')).toBe(1);
    expect(daysUntil('2026-11-30', '2026-12-01')).toBe(-1);
  });

  it('"Other" wastage needs a note', () => {
    const w = {
      ingredientId: '5f0c8a52-6a53-4b4c-9d8a-2a3f5a1c9f10',
      quantity: 1,
      unit: 'KG',
      reason: 'OTHER',
    };
    expect(wasteSchema.safeParse(w).success).toBe(false);
    expect(wasteSchema.safeParse({ ...w, note: 'Fridge was off' }).success).toBe(true);
    expect(wasteSchema.safeParse({ ...w, reason: 'VOIDED' }).success).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { calculateTotals } from './cart.js';
import { boardStage } from './schemas/delivery.js';
import { guestPhone, guestTags, normalizePhone } from './schemas/guests.js';
import { marginBp, recipeCost, toBase } from './schemas/inventory.js';

describe('guests (Day 20)', () => {
  it('one number, however it is written', () => {
    for (const p of ['0300 1234567', '+92 300 123-4567', '0092 3001234567', '923001234567'])
      expect(normalizePhone(p)).toBe('03001234567');
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    expect(guestPhone('0300')).toBeNull(); // still typing
    expect(guestPhone('')).toBeNull();
  });

  it('tags follow the visits; VIP is added by hand', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    const ago = (d: number) => new Date(now - d * 86_400_000);
    const t = (visits: number, days: number | null, isVip = false) =>
      guestTags({ isVip, visits, lastVisitAt: days === null ? null : ago(days) }, now);
    expect(t(0, null)).toEqual(['NEW']);
    expect(t(2, 3)).toEqual(['NEW']);
    expect(t(3, 3)).toEqual(['REGULAR']);
    expect(t(9, 45)).toEqual(['REGULAR']);
    expect(t(9, 46)).toEqual(['AT_RISK']);
    expect(t(9, 46, true)).toEqual(['VIP', 'AT_RISK']);
  });
});

describe('order board (Day 21)', () => {
  it('follows the kitchen, then the rider', () => {
    const stage = (statuses: string[], extra = {}) =>
      boardStage({
        type: 'DELIVERY',
        dispatchedAt: null,
        deliveredAt: null,
        items: statuses.map((status) => ({ status: status as 'NEW' })),
        ...extra,
      });
    expect(stage(['NEW', 'NEW'])).toBe('NEW');
    expect(stage(['NEW', 'READY'])).toBe('PREPARING');
    expect(stage(['READY', 'SERVED', 'VOIDED'])).toBe('READY');
    expect(stage(['READY'], { dispatchedAt: new Date() })).toBe('ON_THE_WAY');
    expect(stage(['READY'], { deliveredAt: new Date() })).toBe('DELIVERED');
  });

  it('adds the delivery charge after tax, and no discount touches it', () => {
    const t = calculateTotals({
      lines: [{ unitPaisa: 100000, quantity: 1, taxInclusive: false }],
      discount: { kind: 'percent', bp: 1000 },
      taxRateBp: 1600,
      serviceChargeBp: 0,
      pricesIncludeTax: false,
      deliveryCharge: 15000,
    });
    expect(t).toMatchObject({ discount: 10000, tax: 14400, deliveryCharge: 15000 });
    expect(t.total).toBe(90000 + 14400 + 15000);
  });
});

describe('food cost (Day 23)', () => {
  it('Zinger = 1 fillet, 1 bun, 30 g mayo', () => {
    const cost = recipeCost([
      { baseQuantity: 1, unit: 'PCS', costPaisa: 18000 },
      { baseQuantity: 1, unit: 'PCS', costPaisa: 3500 },
      { baseQuantity: toBase(30, 'G'), unit: 'KG', costPaisa: 80000 }, // Rs 800 a kg -> Rs 24
    ]);
    expect(cost).toBe(18000 + 3500 + 2400);
    expect(marginBp(65000, cost)).toBe(6323); // 63.23%
  });

  it('rounds once at the end, not per pinch', () => {
    // 0.4 paisa each: ten of them are 4 paisa, not 0.
    const pinch = { baseQuantity: 0.4, unit: 'KG' as const, costPaisa: 1000 };
    expect(recipeCost([pinch])).toBe(0);
    expect(recipeCost(Array(10).fill(pinch))).toBe(4);
    expect(toBase(0.03, 'KG')).toBe(30);
    expect(marginBp(0, 100)).toBeNull();
  });
});

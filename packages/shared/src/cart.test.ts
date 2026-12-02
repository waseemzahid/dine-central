import { describe, expect, it } from 'vitest';
import { allocate, amountBeforeTax, calculateTotals, type PricedLine } from './cart.js';

const line = (rupees: number, quantity = 1, taxInclusive: boolean | null = null): PricedLine => ({
  unitPaisa: Math.round(rupees * 100),
  quantity,
  taxInclusive,
});
const base = { taxRateBp: 1600, serviceChargeBp: 0, pricesIncludeTax: false };

/**
 * DONE WHEN (Day 7): totals match a hand calculation on 5 test orders.
 * Each expected figure below was worked out on paper first; the working is in the comments.
 */
describe('calculateTotals: five hand-checked orders', () => {
  it('1. dine-in, GST 16% on top, no discount', () => {
    // Karahi Full 2,800 + Seekh 650×2 + Naan 120×4 + Margarita 340×3 = 5,600
    // GST 16% of 5,600 = 896 → total 6,496
    const t = calculateTotals({
      ...base,
      lines: [line(2800), line(650, 2), line(120, 4), line(340, 3)],
    });
    expect(t).toMatchObject({ itemCount: 10, subtotal: 560000, discount: 0, tax: 89600 });
    expect(t.total).toBe(649600);
  });

  it('2. 10% discount, 5% service charge, GST 16%', () => {
    // 5,600 − 10% (560) = 5,040
    // service 5% of 5,040 = 252 ; GST 16% of 5,040 = 806.40
    // total 5,040 + 252 + 806.40 = 6,098.40
    const t = calculateTotals({
      ...base,
      serviceChargeBp: 500,
      discount: { kind: 'percent', bp: 1000 },
      lines: [line(2800), line(650, 2), line(120, 4), line(340, 3)],
    });
    expect(t).toMatchObject({ discount: 56000, netBeforeTax: 504000, serviceCharge: 25200 });
    expect(t.tax).toBe(80640);
    expect(t.total).toBe(609840);
  });

  it('3. restaurant prices include GST', () => {
    // Biryani 1,150×2 + Lassi 280 = 2,580, GST already inside
    // before tax = 2,580 ÷ 1.16 = 2,224.137… → 2,224.14 ; GST inside = 355.86
    // total stays 2,580
    const t = calculateTotals({
      ...base,
      pricesIncludeTax: true,
      lines: [line(1150, 2), line(280)],
    });
    expect(t).toMatchObject({ subtotal: 258000, netBeforeTax: 222414, tax: 35586 });
    expect(t.total).toBe(258000);
  });

  it('4. mixed inclusive and exclusive dishes, add-ons, flat Rs 225 off', () => {
    // Zinger 650 + cheese 100 + fries 200 = 950 ×2 = 1,900 (GST on top)
    // Kheer 350 (GST inside)                                 subtotal 2,250
    // Rs 225 off shared by value: 1,900/2,250 → 190 ; 350/2,250 → 35
    // Zinger 1,710 + GST 16% 273.60 ; Kheer 315 holds 315 − 315÷1.16 (271.55) = 43.45 GST
    // total 1,710 + 273.60 + 315 = 2,298.60 ; GST 273.60 + 43.45 = 317.05
    const t = calculateTotals({
      ...base,
      discount: { kind: 'flat', paisa: 22500 },
      lines: [line(650 + 100 + 200, 2), line(350, 1, true)],
    });
    expect(t).toMatchObject({ subtotal: 225000, discount: 22500, tax: 31705 });
    expect(t.total).toBe(229860);
  });

  it('5. awkward paisa: 3 × Rs 33.33, 7.5% off, 10% service, GST 16%', () => {
    // 99.99 − 7.5% (7.49925 → 7.50) = 92.49
    // service 10% of 92.49 = 9.249 → 9.25 ; GST 16% of 92.49 = 14.7984 → 14.80
    // total 92.49 + 9.25 + 14.80 = 116.54
    const t = calculateTotals({
      ...base,
      serviceChargeBp: 1000,
      discount: { kind: 'percent', bp: 750 },
      lines: [line(33.33, 3)],
    });
    expect(t).toMatchObject({ discount: 750, serviceCharge: 925, tax: 1480 });
    expect(t.total).toBe(11654);
  });
});

describe('calculateTotals: edges', () => {
  it('an empty cart is all zeros', () => {
    expect(calculateTotals({ ...base, lines: [] }).total).toBe(0);
  });

  it('a flat discount never goes past the subtotal', () => {
    const t = calculateTotals({
      ...base,
      lines: [line(100)],
      discount: { kind: 'flat', paisa: 99999 },
    });
    expect(t.discount).toBe(10000);
    expect(t.total).toBe(0);
  });

  it('refuses fractions of a paisa and zero quantities', () => {
    expect(() =>
      calculateTotals({ ...base, lines: [{ unitPaisa: 10.5, quantity: 1, taxInclusive: null }] }),
    ).toThrow();
    expect(() => calculateTotals({ ...base, lines: [line(10, 0)] })).toThrow();
  });
});

describe('allocate', () => {
  it('always adds back to the amount', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(22500, [190000, 35000])).toEqual([19000, 3500]);
    const shares = allocate(9_999_999, [3, 7, 11, 13]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(9_999_999);
  });

  it('handles bills too big for float maths', () => {
    const shares = allocate(90_000_000, [99_000_000_00, 1]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(90_000_000);
  });
});

describe('amountBeforeTax', () => {
  it('takes GST back out of an inclusive price', () => {
    expect(amountBeforeTax(11600, 1600)).toBe(10000);
    expect(amountBeforeTax(0, 1600)).toBe(0);
  });
});

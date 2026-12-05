import { describe, expect, it } from 'vitest';
import { allocate } from './cart.js';
import { splitEvenly } from './money.js';
import { paymentSchema, shareLines } from './schemas/billing.js';

const lines = [
  { id: 'kebab', quantity: 2, amountPaisa: 66666 },
  { id: 'naan', quantity: 3, amountPaisa: 36000 },
];

describe('shareLines (split by item / guest)', () => {
  it('weights each share by the menu value of what it takes', () => {
    const { weights, problem } = shareLines(lines, [
      [
        { lineId: 'kebab', quantity: 1 },
        { lineId: 'naan', quantity: 1 },
      ],
      [
        { lineId: 'kebab', quantity: 1 },
        { lineId: 'naan', quantity: 2 },
      ],
    ]);
    expect(problem).toBeNull();
    expect(weights).toEqual([33333 + 12000, 33333 + 24000]);
    // Any awkward total still adds back exactly.
    const shares = allocate(119171, weights);
    expect(shares.reduce((a, s) => a + s, 0)).toBe(119171);
  });

  it('refuses items left out, shared twice, or not on the bill', () => {
    expect(
      shareLines(lines, [[{ lineId: 'kebab', quantity: 2 }], [{ lineId: 'naan', quantity: 2 }]])
        .problem,
    ).toMatch(/Every item/);
    expect(
      shareLines(lines, [
        [
          { lineId: 'kebab', quantity: 2 },
          { lineId: 'naan', quantity: 3 },
        ],
        [{ lineId: 'naan', quantity: 1 }],
      ]).problem,
    ).toMatch(/more than once/);
    expect(shareLines(lines, [[{ lineId: 'tea', quantity: 1 }], []]).problem).toMatch(
      /not on this bill/,
    );
  });
});

describe('equal split', () => {
  it('four ways, paisa included', () => {
    const shares = splitEvenly(130683, 4);
    expect(shares).toEqual([32671, 32671, 32671, 32670]);
    expect(shares.reduce((a, s) => a + s, 0)).toBe(130683);
  });
});

describe('paymentSchema', () => {
  it('only cash has change, and cash given covers the amount', () => {
    expect(paymentSchema.safeParse({ method: 'CARD', amount: 100, tendered: 200 }).success).toBe(
      false,
    );
    expect(paymentSchema.safeParse({ method: 'CASH', amount: 300, tendered: 200 }).success).toBe(
      false,
    );
    expect(paymentSchema.safeParse({ method: 'CASH', amount: 200, tendered: 500 }).success).toBe(
      true,
    );
  });
});

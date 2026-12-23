import { describe, expect, it } from 'vitest';
import { formatPaisa, percentOf, rupeesToPaisa, splitEvenly } from './money.js';

describe('money (integer paisa)', () => {
  it('parses rupees into paisa without float error', () => {
    expect(rupeesToPaisa('450')).toBe(45000);
    expect(rupeesToPaisa('0.29')).toBe(29);
    expect(rupeesToPaisa('1,250.5')).toBe(125050);
    expect(() => rupeesToPaisa('12.345')).toThrow();
  });

  it('formats paisa', () => {
    expect(formatPaisa(450)).toBe('£4.50');
    expect(formatPaisa(1200)).toBe('£12.00');
    expect(formatPaisa(18450000)).toBe('£184,500.00');
    expect(formatPaisa(-250)).toBe('-£2.50');
    expect(formatPaisa(45000, 'Rs')).toBe('Rs 450');
    expect(formatPaisa(45050, 'Rs')).toBe('Rs 450.50');
  });

  it('takes a percentage in basis points, rounding half-up', () => {
    expect(percentOf(560000, 1600)).toBe(89600); // 16% GST on Rs 5,600
    expect(percentOf(333, 1500)).toBe(50); // 49.95 -> 50
  });

  it('splits so the parts add back to the exact total', () => {
    const parts = splitEvenly(630001, 4);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(630001);
    expect(splitEvenly(1000, 3)).toEqual([334, 333, 333]);
  });
});

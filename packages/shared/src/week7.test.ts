import { describe, expect, it } from 'vitest';
import { DEFAULT_TIERS, nextTier, pointsFor, tierFor, totalsWithPoints } from './loyalty.js';
import { fillTemplate, templateVariables, toWhatsAppBody, whatsappNumber } from './marketing.js';

describe('loyalty points (Days 31-32)', () => {
  it('earns whole points only', () => {
    expect(pointsFor(250_000, 10_000)).toBe(25);
    expect(pointsFor(259_999, 10_000)).toBe(25);
    expect(pointsFor(9_999, 10_000)).toBe(0);
    expect(pointsFor(-100, 10_000)).toBe(0);
  });

  it('tiers follow lifetime points', () => {
    expect(tierFor(0, DEFAULT_TIERS)).toBe('BRONZE');
    expect(tierFor(500, DEFAULT_TIERS)).toBe('SILVER');
    expect(tierFor(1999, DEFAULT_TIERS)).toBe('SILVER');
    expect(tierFor(5000, DEFAULT_TIERS)).toBe('PLATINUM');
    expect(nextTier(450, DEFAULT_TIERS)).toEqual({ tier: 'SILVER', pointsToGo: 50 });
    expect(nextTier(9000, DEFAULT_TIERS)).toBeNull();
  });

  const base = {
    lines: [{ unitPaisa: 100_000, quantity: 1, taxInclusive: false }],
    taxRateBp: 1600,
    serviceChargeBp: 0,
    pricesIncludeTax: false,
  };

  it('points come off the food before tax, after a staff discount', () => {
    const r = totalsWithPoints({ ...base, discount: { kind: 'percent', bp: 1000 } }, 200, 100);
    expect(r.points).toBe(200);
    expect(r.totals.discount).toBe(10_000 + 20_000);
    expect(r.totals.netBeforeTax).toBe(70_000);
    expect(r.totals.total).toBe(81_200); // 70,000 + 16% tax
  });

  it('never uses more points than the food is worth', () => {
    const r = totalsWithPoints(base, 5_000, 100);
    expect(r).toMatchObject({ points: 1_000, pointsValue: 100_000 });
    expect(r.totals.total).toBe(0);
    expect(totalsWithPoints(base, 0, 100).discount).toBeNull();
  });
});

describe('WhatsApp templates (Day 33)', () => {
  it('turns named blanks into numbered ones', () => {
    const body = 'Hi {name}, table for {party} at {restaurant}. Bye {name}!';
    expect(templateVariables(body)).toEqual(['name', 'party', 'restaurant']);
    expect(toWhatsAppBody(body)).toBe('Hi {{1}}, table for {{2}} at {{3}}. Bye {{1}}!');
    expect(fillTemplate(body, { name: 'Ali', party: '4' })).toBe(
      'Hi Ali, table for 4 at {restaurant}. Bye Ali!',
    );
  });

  it('writes numbers the way WhatsApp wants them', () => {
    expect(whatsappNumber('07700900123')).toBe('447700900123');
    expect(whatsappNumber('07700 900 123')).toBe('447700900123');
    expect(whatsappNumber('0044 7700 900123')).toBe('447700900123');
    expect(whatsappNumber('+447911123456')).toBe('447911123456');
    expect(whatsappNumber('+923001234567')).toBe('923001234567');
    expect(whatsappNumber('12345')).toBeNull();
  });
});

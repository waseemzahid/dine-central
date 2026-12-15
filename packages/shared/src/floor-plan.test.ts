import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DISH_PHOTOS, dishPhotoUrl, isDishPhoto, suggestDishPhoto } from './dish-photos.js';
import { findSpot, inside, layOut, rectsOverlap, zoneOf, type PlanTable } from './floor-plan.js';

const table = (over: Partial<PlanTable> = {}): PlanTable => ({
  capacity: 4,
  shape: 'SQUARE',
  rotated: false,
  posX: null,
  posY: null,
  ...over,
});

describe('floor plan', () => {
  it('finds a place for every table without moving the placed ones or overlapping', () => {
    const tables = [
      table({ posX: 4, posY: 1 }),
      ...Array.from({ length: 60 }, (_, i) => table({ capacity: (i % 12) + 1 })),
    ];
    const { placed, h } = layOut(tables, { w: 24, h: 14 });
    expect(placed[0]).toMatchObject({ x: 4, y: 1 });
    for (const a of placed) {
      expect(inside(a, { w: 24, h })).toBe(true);
      for (const b of placed) if (a !== b) expect(rectsOverlap(a, b)).toBe(false);
    }
    expect(h).toBeGreaterThan(14); // sixty tables do not fit: the plan grows
  });

  it('goes to the closest free place', () => {
    const taken = [{ x: 5, y: 5, w: 3, h: 3 }];
    const spot = findSpot({ w: 3, h: 3 }, taken, { w: 24, h: 14 }, { x: 6, y: 5 });
    expect(spot).toEqual({ x: 8, y: 5 });
  });

  it('puts a table in the smallest portion around its middle', () => {
    const zones = [
      { name: 'Hall', x: 0, y: 0, w: 20, h: 10 },
      { name: 'Window', x: 0, y: 0, w: 6, h: 10 },
    ];
    expect(zoneOf({ x: 4, y: 1, w: 3, h: 3 }, zones)?.name).toBe('Window');
    expect(zoneOf({ x: 12, y: 1, w: 3, h: 3 }, zones)?.name).toBe('Hall');
    expect(zoneOf({ x: 21, y: 1, w: 3, h: 3 }, zones)).toBeNull();
  });
});

describe('dish photos', () => {
  it('has a file and a credit for every photo', () => {
    const dir = fileURLToPath(new URL('../../../apps/pos/public', import.meta.url));
    for (const p of DISH_PHOTOS) {
      expect(existsSync(dir + dishPhotoUrl(p.slug)), p.slug).toBe(true);
      expect(p.source).toMatch(/^https:/);
      expect(p.licenceUrl).toMatch(/^https:/);
    }
    expect(isDishPhoto('/dishes/lassi.webp')).toBe(true);
    expect(isDishPhoto('/dishes/../secret')).toBe(false);
  });

  it.each([
    ['Seekh Kebab (4)', 'seekh-kebab'],
    ['Chicken Tikka', 'chicken-tikka'],
    ['BBQ Platter', 'bbq-platter'],
    ['Mutton Karahi', 'mutton-karahi'],
    ['Chicken Karahi', 'chicken-karahi'],
    ['Daal Makhni', 'daal-makhni'],
    ['Beef Biryani', 'mutton-biryani'],
    ['Chicken Pulao', 'pulao'],
    ['Plain Naan', 'naan'],
    ['Zinger Burger', 'chicken-burger'],
    ['Soft Drink 1.5 L', 'soft-drink'],
    ['Gulab Jamun (2)', 'gulab-jamun'],
    ['Chicken Wings', 'wings'],
    ['Karak Chai', 'tea'],
  ])('%s gets the photo %s', (name, slug) => {
    expect(suggestDishPhoto(name)).toBe(dishPhotoUrl(slug));
  });

  it.each(['Prawn Tempura', 'Keema Naan', 'Chicken Steak', 'Green Tea Iced'])(
    '%s gets no photo rather than a wrong one',
    (name) => expect(suggestDishPhoto(name)).toBeNull(),
  );
});

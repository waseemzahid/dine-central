import { TAGS, type Tag } from './schemas/menu.js';

/**
 * Turning a spreadsheet into a menu (Day 37). One row per dish; a dish with sizes has one row per
 * size. Only Dish and Price are needed. Cells left empty under a category or a dish mean "the
 * same as above", the way people really write menus.
 */
export const IMPORT_MAX_ROWS = 1000;
export const IMPORT_MAX_BYTES = 1024 * 1024;

export interface ImportDish {
  category: string;
  name: string;
  description: string | null;
  tags: Tag[];
  /** The price of a dish without sizes, or of its cheapest size. */
  pricePaisa: number;
  sizes: { name: string; pricePaisa: number }[];
  /** The row it starts on, as the spreadsheet numbers them. */
  row: number;
}
export interface ImportProblem {
  row: number;
  message: string;
}

export const TEMPLATE_ROWS: (string | number)[][] = [
  ['Category', 'Dish', 'Size', 'Price', 'Description', 'Tags'],
  ['BBQ', 'Chicken Tikka', '', 8.95, 'Charcoal grilled leg piece', 'Spicy'],
  ['BBQ', 'Seekh Kebab (4)', '', 7.5, '', 'Bestseller'],
  ['Karahi', 'Chicken Karahi', 'Half', 12.95, 'Fresh tomato and green chilli', 'Spicy, Bestseller'],
  ['Karahi', 'Chicken Karahi', 'Full', 22.95, '', ''],
  ['Breads', 'Garlic Naan', '', 3.5, '', 'Vegetarian'],
  ['Drinks', 'Mint Margarita', '', 4.25, '', 'New'],
];

type Column = 'category' | 'name' | 'size' | 'price' | 'description' | 'tags';
const HEADERS: Record<Column, string[]> = {
  category: ['category', 'section', 'group', 'menu section', 'type'],
  name: ['dish', 'item', 'name', 'item name', 'dish name', 'product', 'menu item'],
  size: ['size', 'variant', 'portion', 'variation'],
  price: [
    'price',
    'rate',
    'amount',
    'cost',
    'price gbp',
    'price rs',
    'price pkr',
    'sale price',
    'selling price',
  ],
  description: ['description', 'details', 'detail', 'note', 'notes'],
  tags: ['tags', 'tag', 'label', 'labels'],
};
const clean = (v: unknown) =>
  v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim();
const headerOf = (v: unknown): Column | null => {
  const h = clean(v)
    .toLowerCase()
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ (gbp|rs|pkr|rupees)$/, '');
  return (Object.keys(HEADERS) as Column[]).find((c) => HEADERS[c].includes(h)) ?? null;
};

/** "£12.50", "12.50 GBP", "1,250" or 12.5 as pence; null when it is not a price. */
export function readPrice(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : null;
  const t = clean(v)
    .replace(/^(£|gbp|rs\.?|pkr|₨)\s*/i, '')
    .replace(/\s*(gbp|rs\.?|pkr|\/-|\/=)$/i, '')
    .replace(/,(?=\d{2,3}(\D|$))/g, '');
  return /^\d+(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : null;
}

/** Commas, semicolons or tabs (a copy straight out of Excel); quotes may hold any of them. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const first = src.slice(0, src.search(/\r|\n|$/));
  const sep = ['\t', ';', ','].reduce((a, b) =>
    first.split(b).length > first.split(a).length ? b : a,
  );
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows;
}

export function readMenuRows(rows: readonly (readonly unknown[])[]): {
  dishes: ImportDish[];
  problems: ImportProblem[];
} {
  const problems: ImportProblem[] = [];
  // The heading is not always on the first line: a restaurant's name may stand above it.
  const at = rows.slice(0, 10).findIndex((r) => {
    const cols = r.map(headerOf);
    return cols.includes('name') && cols.includes('price');
  });
  if (at < 0)
    return {
      dishes: [],
      problems: [{ row: 1, message: 'The first line needs the headings Dish and Price' }],
    };
  const col: Partial<Record<Column, number>> = {};
  rows[at].forEach((v, i) => {
    const c = headerOf(v);
    if (c && col[c] === undefined) col[c] = i;
  });
  const body = rows.slice(at + 1);
  if (body.length > IMPORT_MAX_ROWS)
    return {
      dishes: [],
      problems: [{ row: at + 2, message: `At most ${IMPORT_MAX_ROWS} rows at a time` }],
    };

  const dishes = new Map<string, ImportDish>();
  let category = '';
  let last = '';
  body.forEach((r, i) => {
    const row = at + 2 + i;
    const cell = (c: Column) => (col[c] === undefined ? '' : clean(r[col[c]!]));
    if (r.every((v) => clean(v) === '')) return;
    const bad = (message: string) => void problems.push({ row, message });

    const own = cell('category');
    if (own && own.toLowerCase() !== category.toLowerCase()) last = '';
    if (own) category = own;
    const size = cell('size');
    const name = cell('name') || (size ? last : '');
    const price = readPrice(col.price === undefined ? '' : r[col.price]);
    if (!name) {
      // A line with nothing but a category is a heading in the list, not a mistake.
      if (own && cell('price') === '') return;
      return bad('No dish name');
    }
    last = name;
    if (name.length > 120) return bad(`"${name.slice(0, 30)}…" is too long for a name`);
    if (price === null) return bad(`${name}: "${cell('price') || 'empty'}" is not a price`);
    if (price > 100_000_000) return bad(`${name}: the price is too high`);
    const section = category || 'Menu';
    if (section.length > 60) return bad(`The category "${section.slice(0, 30)}…" is too long`);

    const key = `${section.toLowerCase()}\n${name.toLowerCase()}`;
    const known = dishes.get(key);
    if (known) {
      if (!size || !known.sizes.length)
        return bad(`${name} is listed twice. Give each line a size, or remove one`);
      if (known.sizes.some((s) => s.name.toLowerCase() === size.toLowerCase()))
        return bad(`${name}: the size ${size} is listed twice`);
      if (known.sizes.length >= 10) return bad(`${name} has more than 10 sizes`);
      known.sizes.push({ name: size.slice(0, 60), pricePaisa: price });
      known.pricePaisa = Math.min(known.pricePaisa, price);
      return;
    }
    const tags = [
      ...new Set(
        cell('tags')
          .split(/[,;/|]/)
          .flatMap((t) => {
            const word = t
              .trim()
              .toUpperCase()
              .replace(/[^A-Z]/g, '');
            return TAGS.filter(
              (x) =>
                word &&
                (x === word || x.startsWith(word) || (x === 'VEGETARIAN' && word === 'VEG')),
            );
          }),
      ),
    ];
    dishes.set(key, {
      category: section,
      name,
      description: cell('description').slice(0, 500) || null,
      tags,
      pricePaisa: price,
      sizes: size ? [{ name: size.slice(0, 60), pricePaisa: price }] : [],
      row,
    });
  });
  if (!dishes.size && !problems.length)
    problems.push({ row: at + 2, message: 'There are no dishes under the headings' });
  return { dishes: [...dishes.values()], problems };
}

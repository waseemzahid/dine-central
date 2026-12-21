import { randomUUID } from 'node:crypto';
import {
  parseCsv,
  readMenuRows,
  suggestDishPhoto,
  TEMPLATE_ROWS,
  type ImportDish,
  type ImportProblem,
} from '@dine/shared';
import { readSheet } from 'read-excel-file/node';
import writeXlsxFile from 'write-excel-file/node';
import { badRequest } from './errors.js';
import { prisma } from './prisma.js';

/** A spreadsheet is a zip: refuse one that unpacks to something huge before unpacking it. */
const MAX_UNPACKED = 30 * 1024 * 1024;
function unpackedSize(file: Buffer) {
  let total = 0;
  let at = -1;
  while ((at = file.indexOf('PK\x01\x02', at + 1, 'latin1')) >= 0 && at + 28 <= file.length)
    total += file.readUInt32LE(at + 24);
  return total;
}

/** Reads what was uploaded or pasted: .xlsx by its first bytes, anything else as text. */
export async function readMenuFile(
  file: Buffer,
): Promise<{ dishes: ImportDish[]; problems: ImportProblem[] }> {
  if (file.subarray(0, 4).toString('hex') === 'd0cf11e0')
    throw badRequest('This is an old .xls file. In Excel, save it as .xlsx or .csv', 'OLD_XLS');
  if (file.subarray(0, 2).toString('latin1') === 'PK') {
    if (unpackedSize(file) > MAX_UNPACKED)
      throw badRequest('That spreadsheet is too large', 'TOO_LARGE');
    let rows: unknown[][];
    try {
      rows = await readSheet(file);
    } catch {
      throw badRequest('This file could not be read as an Excel sheet', 'BAD_FILE');
    }
    return readMenuRows(rows);
  }
  if (file.includes(0)) throw badRequest('Upload an Excel (.xlsx) or CSV file', 'BAD_FILE');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(file);
  } catch {
    text = new TextDecoder('windows-1252').decode(file); // what older Excel writes
  }
  return readMenuRows(parseCsv(text));
}

/**
 * Adds the dishes to the menu, making the categories that are missing. A dish that is already in
 * its category is left alone, so importing the same file twice changes nothing.
 */
export async function importMenu(restaurantId: string, dishes: ImportDish[], apply: boolean) {
  return prisma.$transaction(
    async (tx) => {
      // One import at a time per restaurant.
      await tx.$queryRaw`SELECT id FROM restaurants WHERE id = ${restaurantId} FOR UPDATE`;
      const existing = await tx.category.findMany({
        where: { restaurantId, isActive: true },
        include: { items: { where: { isActive: true }, select: { name: true } } },
      });
      const byName = new Map(
        existing.map((c) => [
          c.name.toLowerCase(),
          {
            id: c.id,
            next: c.items.length,
            names: new Set(c.items.map((i) => i.name.toLowerCase())),
          },
        ]),
      );
      let sort = Math.max(-1, ...existing.map((c) => c.sortOrder));
      const newCategories: {
        id: string;
        restaurantId: string;
        name: string;
        sortOrder: number;
      }[] = [];
      const added: (ImportDish & { id: string; categoryId: string; sortOrder: number })[] = [];
      const skipped: string[] = [];
      for (const d of dishes) {
        const key = d.category.toLowerCase();
        let c = byName.get(key);
        if (!c) {
          c = { id: randomUUID(), next: 0, names: new Set() };
          byName.set(key, c);
          newCategories.push({ id: c.id, restaurantId, name: d.category, sortOrder: ++sort });
        }
        if (c.names.has(d.name.toLowerCase())) {
          skipped.push(d.name);
          continue;
        }
        c.names.add(d.name.toLowerCase());
        added.push({ ...d, id: randomUUID(), categoryId: c.id, sortOrder: c.next++ });
      }
      if (apply && added.length) {
        await tx.category.createMany({ data: newCategories });
        await tx.menuItem.createMany({
          data: added.map((d) => ({
            id: d.id,
            restaurantId,
            categoryId: d.categoryId,
            name: d.name,
            description: d.description,
            pricePaisa: d.pricePaisa,
            imageUrl: suggestDishPhoto(d.name),
            sortOrder: d.sortOrder,
          })),
        });
        await tx.itemVariant.createMany({
          data: added.flatMap((d) =>
            d.sizes.map((s, i) => ({
              restaurantId,
              menuItemId: d.id,
              name: s.name,
              pricePaisa: s.pricePaisa,
              isDefault: i === 0,
              sortOrder: i,
            })),
          ),
        });
        await tx.itemTag.createMany({
          data: added.flatMap((d) =>
            d.tags.map((tag) => ({ restaurantId, menuItemId: d.id, tag })),
          ),
        });
      }
      return {
        added: added.map((d) => ({
          category: d.category,
          name: d.name,
          pricePaisa: d.pricePaisa,
          sizes: d.sizes,
          tags: d.tags,
        })),
        newCategories: newCategories.map((c) => c.name),
        skipped,
      };
    },
    { timeout: 20_000 },
  );
}

/** An example sheet to fill in, with sizes and tags shown. */
export function menuTemplate(): Promise<Buffer> {
  return writeXlsxFile(
    TEMPLATE_ROWS.map((r, i) =>
      r.map((value) => ({ value, ...(i === 0 && { fontWeight: 'bold' as const }) })),
    ),
    { sheet: 'Menu', columns: [14, 26, 12, 10, 34, 22].map((width) => ({ width })) },
  ).toBuffer();
}

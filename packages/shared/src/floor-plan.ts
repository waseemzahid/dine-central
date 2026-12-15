/**
 * The drawn floor plan. A floor is a grid of cells; a table covers some of them and its place is
 * the cell of its top left corner. The till, the back office and the server all work it out here,
 * so a table looks the same size and stands in the same spot everywhere.
 */
export const TABLE_SHAPES = ['SQUARE', 'ROUND'] as const;
export type TableShape = (typeof TABLE_SHAPES)[number];

export const PLAN_DEFAULT = { w: 24, h: 14 };
export const PLAN_MIN = { w: 12, h: 8 };
export const PLAN_MAX = { w: 48, h: 40 };
/** A portion can be this small (cells). */
export const ZONE_MIN = { w: 4, h: 3 };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface PlanTable {
  capacity: number;
  shape: TableShape;
  rotated: boolean;
  /** Null: nobody has placed it yet. */
  posX: number | null;
  posY: number | null;
}

/** How many cells a table covers: more seats, bigger table. Turning it swaps the sides. */
export function tableSize(t: Pick<PlanTable, 'capacity' | 'shape' | 'rotated'>) {
  const c = t.capacity;
  if (t.shape === 'ROUND') {
    const d = c <= 2 ? 2 : c <= 5 ? 3 : c <= 9 ? 4 : c <= 14 ? 5 : 6;
    return { w: d, h: d };
  }
  const [long, short] =
    c <= 2
      ? [2, 2]
      : c <= 4
        ? [3, 3]
        : c <= 6
          ? [4, 3]
          : c <= 8
            ? [5, 3]
            : c <= 12
              ? [6, 3]
              : [8, 3];
  return t.rotated ? { w: short, h: long } : { w: long, h: short };
}

export const rectsOverlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const inside = (a: Rect, plan: { w: number; h: number }) =>
  a.x >= 0 && a.y >= 0 && a.x + a.w <= plan.w && a.y + a.h <= plan.h;

/**
 * A free place for something of this size. With `near`, the closest one to that cell on the
 * plan; without, the first one in reading order with a cell of space around it, going below the
 * plan if it is full (the plan then grows).
 */
export function findSpot(
  size: { w: number; h: number },
  taken: readonly Rect[],
  plan: { w: number; h: number },
  near?: { x: number; y: number },
): { x: number; y: number } {
  const free = (x: number, y: number, gap: number) => {
    const r = { x: x - gap, y: y - gap, w: size.w + 2 * gap, h: size.h + 2 * gap };
    return !taken.some((t) => rectsOverlap(t, r));
  };
  if (near) {
    let best: { x: number; y: number; d: number } | null = null;
    for (let y = 0; y + size.h <= plan.h; y++)
      for (let x = 0; x + size.w <= plan.w; x++) {
        const d = (x - near.x) ** 2 + (y - near.y) ** 2;
        if ((!best || d < best.d) && free(x, y, 0)) best = { x, y, d };
      }
    if (best) return { x: best.x, y: best.y };
  }
  for (let y = 1; ; y++)
    for (let x = 1; x + size.w < plan.w; x++) if (free(x, y, 1)) return { x, y };
}

/**
 * Every table with its place on the plan. Tables nobody has placed yet get one, without moving
 * the others. `h` is the height the plan needs to show them all.
 */
export function layOut<T extends PlanTable>(tables: readonly T[], plan: { w: number; h: number }) {
  const taken: Rect[] = [];
  for (const t of tables)
    if (t.posX !== null && t.posY !== null) taken.push({ x: t.posX, y: t.posY, ...tableSize(t) });
  const placed = tables.map((t) => {
    const size = tableSize(t);
    if (t.posX !== null && t.posY !== null) return { ...t, x: t.posX, y: t.posY, ...size };
    const spot = findSpot(size, taken, plan);
    taken.push({ ...spot, ...size });
    return { ...t, ...spot, ...size };
  });
  return { placed, h: Math.max(plan.h, ...taken.map((r) => r.y + r.h)) };
}

/** The portion a table stands in: the smallest one that holds the middle of the table. */
export function zoneOf<Z extends Rect>(table: Rect, zones: readonly Z[]): Z | null {
  const cx = table.x + table.w / 2;
  const cy = table.y + table.h / 2;
  return (
    zones
      .filter((z) => cx >= z.x && cx <= z.x + z.w && cy >= z.y && cy <= z.y + z.h)
      .sort((a, b) => a.w * a.h - b.w * b.h)[0] ?? null
  );
}

/**
 * Where to draw the chairs, in cells from the table's top left corner (`turn` in degrees). Long
 * tables seat people along both sides and one at each end. Past twenty the drawing stops counting.
 */
export function chairSpots(t: Pick<PlanTable, 'capacity' | 'shape' | 'rotated'>) {
  const { w, h } = tableSize(t);
  const n = Math.min(t.capacity, 20);
  const edge = 0.22; // the middle of a chair, from the outside
  if (t.shape === 'ROUND')
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * 2 * Math.PI - Math.PI / 2;
      const r = w / 2 - edge;
      return {
        x: w / 2 + r * Math.cos(a),
        y: h / 2 + r * Math.sin(a),
        turn: (a * 180) / Math.PI + 90,
      };
    });
  const long = Math.max(w, h);
  const short = Math.min(w, h);
  const ends = n >= 6 || (long === short && n >= 3) ? (n % 2 ? 1 : 2) : 0;
  const top = Math.ceil((n - ends) / 2);
  const row = (count: number, y: number) =>
    Array.from({ length: count }, (_, i) => ({ x: ((i + 0.5) * long) / count, y, turn: 0 }));
  const flat = [
    ...row(top, edge),
    ...row(n - ends - top, short - edge),
    ...(ends > 0 ? [{ x: long - edge, y: short / 2, turn: 90 }] : []),
    ...(ends > 1 ? [{ x: edge, y: short / 2, turn: 90 }] : []),
  ];
  return h > w ? flat.map((c) => ({ x: c.y, y: c.x, turn: c.turn + 90 })) : flat;
}

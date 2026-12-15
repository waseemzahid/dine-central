import { PAYMENT_METHOD_LABEL, minToTime, type OrderType, type PaymentMethod } from '@dine/shared';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import writeXlsxFile from 'write-excel-file/node';
import { clean } from './receipt-pdf.js';
import type { SalesReport } from './reports.js';

/**
 * The revenue report as a file (Day 30): an Excel workbook with a sheet per question, real
 * numbers in every cell so it can be added up again, and an A4 PDF to send to a partner or an
 * accountant. Both are made from the same tables, so they cannot say different things.
 */
export interface ExportInfo {
  restaurant: string;
  currency: string;
  timezone: string;
}

type Kind = 'text' | 'money' | 'count' | 'percent' | 'hours';
interface Column {
  title: string;
  kind: Kind;
  /** Share of the PDF's width, and characters in Excel. */
  width: number;
}
type Value = string | number | null;
interface Table {
  title: string;
  note?: string;
  columns: Column[];
  rows: Value[][];
  /** A last line in bold. */
  total?: Value[];
}

const CHANNEL: Record<OrderType, string> = {
  DINE_IN: 'Dine-in',
  TAKEAWAY: 'Takeaway',
  DELIVERY: 'Delivery',
};
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const title = (role: string) => role[0] + role.slice(1).toLowerCase();
const col = (t: string, kind: Kind, width: number): Column => ({ title: t, kind, width });
const bp = (part: number, whole: number) => (whole > 0 ? Math.round((part * 10000) / whole) : null);

export function reportTables(r: SalesReport): Table[] {
  const t = r.totals;
  return [
    {
      title: 'Summary',
      columns: [col('', 'text', 40), col('Amount', 'money', 20)],
      rows: [
        ['Food and drink at menu prices', t.subtotal],
        ['Discounts', -t.discount],
        ['Tax collected', t.tax],
        ['Service charge', t.serviceCharge],
        ['Delivery charges', t.deliveryCharge],
        // Prices that include tax carry it inside the first line already.
        ['Tax already inside menu prices', taxInside(t)],
      ].filter((row) => row[1] !== 0) as Value[][],
      total: ['Net sales', t.total],
    },
    {
      title: 'Key numbers',
      columns: [col('', 'text', 40), col('Value', 'count', 20), col('Amount', 'money', 20)],
      rows: [
        ['Bills paid', t.bills, null],
        ['Guests served', t.guests, null],
        ['Average bill', null, t.averageTicket],
        ['Refunded', null, t.refunded],
        ['Tips for the staff', null, t.tips],
        ['Food cost', null, r.foodCost.cost],
      ],
    },
    {
      title: 'Daily sales',
      columns: [
        col('Date', 'text', 14),
        col('Bills', 'count', 9),
        col('Guests', 'count', 9),
        col('Dine-in', 'money', 16),
        col('Takeaway', 'money', 16),
        col('Delivery', 'money', 16),
        col('Net sales', 'money', 18),
        col('Refunded', 'money', 14),
      ],
      rows: r.days.map((d) => [
        d.date,
        d.bills,
        d.guests,
        d.channels.DINE_IN ?? 0,
        d.channels.TAKEAWAY ?? 0,
        d.channels.DELIVERY ?? 0,
        d.total,
        d.refunded,
      ]),
      total: ['Total', t.bills, t.guests, ...r.channels.map((c) => c.total), t.total, t.refunded],
    },
    {
      title: 'Channels',
      columns: [
        col('Channel', 'text', 24),
        col('Bills', 'count', 12),
        col('Average bill', 'money', 18),
        col('Net sales', 'money', 20),
        col('Share', 'percent', 12),
      ],
      rows: r.channels.map((c) => [
        CHANNEL[c.type],
        c.bills,
        c.averageTicket,
        c.total,
        bp(c.total, t.total),
      ]),
      total: ['Total', t.bills, t.averageTicket, t.total, null],
    },
    {
      title: 'Payment modes',
      note: 'By the day the money moved, deposits included. Tips are on top.',
      columns: [
        col('Mode', 'text', 24),
        col('Payments', 'count', 12),
        col('Received', 'money', 18),
        col('Refunded', 'money', 18),
        col('Net', 'money', 18),
        col('Tips', 'money', 14),
      ],
      rows: r.modes.map((m) => [
        PAYMENT_METHOD_LABEL[m.method as PaymentMethod],
        m.count,
        m.received,
        m.refunded,
        m.net,
        m.tips,
      ]),
      total: [
        'Total',
        r.modes.reduce((a, m) => a + m.count, 0),
        r.modes.reduce((a, m) => a + m.received, 0),
        r.modes.reduce((a, m) => a + m.refunded, 0),
        r.modes.reduce((a, m) => a + m.net, 0),
        t.tips,
      ],
    },
    {
      title: 'Dishes and food cost',
      note: 'Food cost is what the ingredients cost when they were used, against sales without tax and after discount. Empty: no recipe at the time.',
      columns: [
        col('Dish', 'text', 36),
        col('Category', 'text', 18),
        col('Sold', 'count', 8),
        col('Menu price sales', 'money', 18),
        col('Without tax', 'money', 18),
        col('Food cost', 'money', 16),
        col('Cost %', 'percent', 10),
      ],
      rows: r.dishes.map((d) => [
        d.size ? `${d.name} (${d.size})` : d.name,
        d.category,
        d.quantity,
        d.gross,
        d.net,
        d.costBp === null ? null : d.cost,
        d.costBp,
      ]),
      total: [
        'Total',
        '',
        r.dishes.reduce((a, d) => a + d.quantity, 0),
        t.subtotal,
        t.net,
        r.foodCost.cost,
        r.foodCost.bp,
      ],
    },
    {
      title: 'Staff',
      note: 'Sales, orders and tips belong to whoever took the order.',
      columns: [
        col('Name', 'text', 24),
        col('Role', 'text', 12),
        col('Orders', 'count', 9),
        col('Net sales', 'money', 18),
        col('Average bill', 'money', 15),
        col('Tips', 'money', 13),
        col('Delivered', 'count', 10),
        col('Hours', 'hours', 9),
        col('Voids', 'count', 8),
      ],
      rows: r.staff.map((s) => [
        s.name,
        title(s.role),
        s.orders,
        s.sales,
        s.averageTicket,
        s.tips,
        s.delivered,
        s.minutes,
        s.voids,
      ]),
      total: [
        'Total',
        '',
        t.bills,
        t.total,
        t.averageTicket,
        t.tips,
        r.staff.reduce((a, s) => a + s.delivered, 0),
        r.staff.reduce((a, s) => a + s.minutes, 0),
        r.staff.reduce((a, s) => a + s.voids, 0),
      ],
    },
    {
      title: 'Busy hours',
      note: 'When the orders came in, busiest first.',
      columns: [
        col('Day', 'text', 20),
        col('Hour', 'text', 20),
        col('Bills', 'count', 12),
        col('Net sales', 'money', 20),
      ],
      rows: [...r.hours]
        .sort((a, b) => b.bills - a.bills || b.total - a.total)
        .map((h) => [
          WEEKDAYS[h.day],
          `${minToTime(h.hour * 60)} to ${minToTime(h.hour * 60 + 59)}`,
          h.bills,
          h.total,
        ]),
    },
  ];
}

/** With tax-inclusive prices the tax is both in the subtotal and collected: take it off once. */
const taxInside = (t: SalesReport['totals']) =>
  t.total - (t.subtotal - t.discount + t.tax + t.serviceCharge + t.deliveryCharge);

// ───────────────────────── Excel ─────────────────────────

const FORMAT: Partial<Record<Kind, string>> = {
  money: '#,##0.00',
  count: '#,##0',
  percent: '0.0%',
  hours: '0.0',
};
/** Stored as what they are: rupees, a fraction for per cent, hours with a decimal. */
const excelNumber = (v: number, kind: Kind) =>
  kind === 'money' ? v / 100 : kind === 'percent' ? v / 10000 : kind === 'hours' ? v / 60 : v;

function cell(v: Value, c: Column, bold = false) {
  const style = bold ? { fontWeight: 'bold' as const, topBorderStyle: 'thin' as const } : {};
  if (v === null || v === '') return bold ? { value: '', type: String, ...style } : null;
  if (typeof v === 'string') return { value: v, type: String, ...style };
  return { value: excelNumber(v, c.kind), type: Number, format: FORMAT[c.kind], ...style };
}

export async function reportXlsx(r: SalesReport, info: ExportInfo): Promise<Buffer> {
  const sheets = reportTables(r).map((t) => ({
    sheet: t.title,
    columns: t.columns.map((c) => ({ width: c.width })),
    data: [
      [
        {
          value: `${info.restaurant}: ${t.title}, ${r.from} to ${r.to} (amounts in ${info.currency})`,
          type: String,
          fontWeight: 'bold' as const,
        },
      ],
      [t.note ? { value: t.note, type: String, textColor: '#8a7e75' } : null],
      t.columns.map((c) => ({
        value: c.title,
        type: String,
        fontWeight: 'bold' as const,
        textColor: '#ffffff',
        backgroundColor: '#1f1915',
        align: c.kind === 'text' ? ('left' as const) : ('right' as const),
      })),
      ...t.rows.map((row) => row.map((v, i) => cell(v, t.columns[i]))),
      ...(t.total ? [t.total.map((v, i) => cell(v, t.columns[i], true))] : []),
    ],
  }));
  return writeXlsxFile(sheets).toBuffer();
}

// ───────────────────────── PDF ─────────────────────────

const A4 = { w: 595.28, h: 841.89 };
const M = 40;
const ROW = 15;
const INK = rgb(0.11, 0.09, 0.08);
const MUTED = rgb(0.48, 0.43, 0.39);
const EMBER = rgb(0.91, 0.35, 0.05);
const LINE = rgb(0.9, 0.86, 0.81);
/** A PDF is read, not searched: the long tail of dishes and hours stays in the Excel file. */
const MAX_PDF_ROWS: Record<string, number> = { 'Dishes and food cost': 40, 'Busy hours': 15 };

export async function reportPdf(r: SalesReport, info: ExportInfo): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${clean(info.restaurant)} sales report ${r.from} to ${r.to}`);
  doc.setCreator('Dine Central');
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const text = (v: Value, kind: Kind) =>
    v === null
      ? ''
      : typeof v === 'string'
        ? v
        : kind === 'money'
          ? (v / 100).toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })
          : kind === 'percent'
            ? `${(v / 100).toFixed(1)}%`
            : kind === 'hours'
              ? (v / 60).toFixed(1)
              : v.toLocaleString('en-US');

  let page: PDFPage = doc.addPage([A4.w, A4.h]);
  let y = A4.h - M;
  const fit = (s: string, font: PDFFont, size: number, width: number) => {
    let out = clean(s);
    if (font.widthOfTextAtSize(out, size) <= width) return out;
    while (out.length > 1 && font.widthOfTextAtSize(`${out}...`, size) > width)
      out = out.slice(0, -1);
    return `${out}...`;
  };
  const draw = (
    s: string,
    x: number,
    width: number,
    o: { size?: number; bold?: boolean; right?: boolean; color?: typeof INK } = {},
  ) => {
    let size = o.size ?? 8.5;
    const font = o.bold ? bold : regular;
    // A name may be cut short, a number never: it gets smaller until it fits.
    if (o.right) while (size > 4 && font.widthOfTextAtSize(clean(s), size) > width) size -= 0.25;
    const out = fit(s, font, size, width);
    const left = o.right ? x + width - font.widthOfTextAtSize(out, size) : x;
    page.drawText(out, { x: left, y, size, font, color: o.color ?? INK });
  };
  const rule = (color = LINE) =>
    page.drawLine({
      start: { x: M, y: y - 4 },
      end: { x: A4.w - M, y: y - 4 },
      thickness: 0.6,
      color,
    });
  const newPage = () => {
    page = doc.addPage([A4.w, A4.h]);
    y = A4.h - M;
  };

  draw(info.restaurant, M, A4.w - 2 * M, { size: 18, bold: true });
  y -= 18;
  draw(`Sales report, ${r.from === r.to ? r.from : `${r.from} to ${r.to}`}`, M, 400, {
    size: 11,
    color: EMBER,
    bold: true,
  });
  y -= 13;
  draw(`Amounts in ${info.currency}`, M, 400, { color: MUTED });
  y -= 27;

  for (const t of reportTables(r)) {
    const limit = MAX_PDF_ROWS[t.title] ?? Infinity;
    const rows = t.rows.slice(0, limit);
    const total = t.columns.reduce((a, c) => a + c.width, 0);
    const unit = (A4.w - 2 * M) / total;
    let x = M;
    const cols = t.columns.map((c) => {
      const at = { c, x, w: c.width * unit - 6 };
      x += c.width * unit;
      return at;
    });
    const line = (values: Value[], strong = false) =>
      cols.forEach(({ c, x: at, w }, i) =>
        draw(text(values[i] ?? null, c.kind), at, w, { right: c.kind !== 'text', bold: strong }),
      );
    const head = () => {
      cols.forEach(({ c, x: at, w }) =>
        draw(c.title, at, w, { right: c.kind !== 'text', bold: true, size: 7.5, color: MUTED }),
      );
      rule(INK);
      y -= ROW + 1;
    };

    // A heading never stays behind alone at the foot of a page.
    if (y < M + ROW * Math.min(rows.length + 4, 8)) newPage();
    draw(t.title, M, 400, { size: 12.5, bold: true });
    y -= 12;
    if (t.note) {
      for (const part of wrapText(t.note, regular, 7.5, A4.w - 2 * M)) {
        draw(part, M, A4.w - 2 * M, { size: 7.5, color: MUTED });
        y -= 10;
      }
    }
    y -= 6;
    head();
    for (const row of rows) {
      if (y < M + ROW) {
        newPage();
        head();
      }
      line(row);
      rule();
      y -= ROW;
    }
    if (t.rows.length > rows.length) {
      draw(`and ${t.rows.length - rows.length} more in the Excel file`, M, 300, { color: MUTED });
      y -= ROW;
    }
    if (t.total) {
      if (y < M + ROW) {
        newPage();
        head();
      }
      line(t.total, true);
      y -= ROW;
    }
    y -= 16;
  }

  const pages = doc.getPages();
  pages.forEach((p, i) =>
    p.drawText(`Dine Central  ·  page ${i + 1} of ${pages.length}`, {
      x: M,
      y: 20,
      size: 7.5,
      font: regular,
      color: MUTED,
    }),
  );
  return doc.save();
}

function wrapText(s: string, font: PDFFont, size: number, width: number) {
  const out: string[] = [];
  let line = '';
  for (const word of clean(s).split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) {
      out.push(line);
      line = word;
    } else line = next;
  }
  return [...out, line];
}

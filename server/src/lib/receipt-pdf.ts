import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage } from 'pdf-lib';
import { PAYMENT_METHOD_LABEL, UPLOADS_PREFIX, formatPaisa } from '@dine/shared';
import type { InvoiceView } from './invoice.js';
import { sniffImage, storageRoot } from './storage.js';

/**
 * The receipt as a PDF, 80 mm wide like the printed one, for the link shared by WhatsApp / SMS.
 * Built with pdf-lib's standard fonts (no font files to ship with a serverless function).
 */

const MM = 72 / 25.4;
const WIDTH = 80 * MM;
const PAD = 5 * MM;
const INNER = WIDTH - 2 * PAD;

// The standard PDF fonts only cover Western European letters.
const SWAP: Record<string, string> = { '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"', '”': '"' };
export const clean = (s: string) =>
  [...s].map((c) => SWAP[c] ?? (c.charCodeAt(0) > 255 && c !== '•' ? '?' : c)).join('');

type Row =
  | { kind: 'text'; text: string; size: number; bold?: boolean; align?: 'left' | 'center' }
  | { kind: 'pair'; left: string; right: string; size: number; bold?: boolean; indent?: number }
  | { kind: 'rule'; dashed?: boolean }
  | { kind: 'gap'; h: number }
  | { kind: 'image'; image: PDFImage; w: number; h: number };

async function loadLogo(doc: PDFDocument, url: string | null): Promise<PDFImage | null> {
  if (!url) return null;
  try {
    let bytes: Buffer;
    if (url.startsWith(UPLOADS_PREFIX)) {
      bytes = await readFile(join(storageRoot, url.slice(UPLOADS_PREFIX.length)));
    } else if (url.startsWith('https://')) {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return null;
      bytes = Buffer.from(await res.arrayBuffer());
    } else return null;
    const kind = sniffImage(bytes)?.ext;
    if (kind === 'png') return await doc.embedPng(bytes);
    if (kind === 'jpg') return await doc.embedJpg(bytes);
    return null; // WebP cannot go into a PDF; the receipt prints without the logo
  } catch {
    return null;
  }
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of clean(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width || !line) line = next;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

export async function receiptPdf(inv: InvoiceView): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${inv.restaurant.name} ${inv.number}`);
  doc.setCreator('Dine Central');
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const r = inv.restaurant;
  const money = (p: number) => clean(formatPaisa(p, r.currencySymbol));
  const when = (d: Date | string) =>
    new Intl.DateTimeFormat('en-PK', {
      timeZone: r.timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(d));

  const rows: Row[] = [];
  const logo = await loadLogo(doc, r.logoUrl);
  if (logo) {
    const scale = Math.min((34 * MM) / logo.width, (18 * MM) / logo.height, 1);
    rows.push({ kind: 'image', image: logo, w: logo.width * scale, h: logo.height * scale });
    rows.push({ kind: 'gap', h: 4 });
  }
  rows.push({ kind: 'text', text: r.name, size: 13, bold: true, align: 'center' });
  if (r.address) rows.push({ kind: 'text', text: r.address, size: 7.5, align: 'center' });
  if (r.phone) rows.push({ kind: 'text', text: `Tel: ${r.phone}`, size: 7.5, align: 'center' });
  if (r.taxNumber)
    rows.push({ kind: 'text', text: `NTN: ${r.taxNumber}`, size: 7.5, align: 'center' });
  if (r.receiptHeader)
    rows.push({ kind: 'text', text: r.receiptHeader, size: 7.5, align: 'center' });
  rows.push({ kind: 'gap', h: 4 }, { kind: 'rule' });

  const title =
    inv.status === 'CANCELLED'
      ? 'CANCELLED BILL'
      : inv.status === 'PAID'
        ? 'SALES RECEIPT'
        : 'BILL';
  rows.push({ kind: 'text', text: title, size: 11, bold: true, align: 'center' });
  rows.push({ kind: 'pair', left: inv.number, right: when(inv.createdAt), size: 8, bold: true });
  const place =
    inv.orderType === 'DINE_IN'
      ? `Table ${inv.table ?? '-'}${inv.guests ? ` · ${inv.guests} guests` : ''}`
      : inv.orderType === 'TAKEAWAY'
        ? 'Takeaway'
        : 'Delivery';
  rows.push({ kind: 'pair', left: `Order #${inv.orderNo}`, right: place, size: 8 });
  if (inv.customerName) rows.push({ kind: 'text', text: `Guest: ${inv.customerName}`, size: 8 });
  rows.push({ kind: 'text', text: `Served by ${inv.billedBy}`, size: 8 });
  rows.push({ kind: 'rule', dashed: true });

  for (const l of inv.lines) {
    const name = `${l.quantity} x ${l.name}${l.variantName ? ` (${l.variantName})` : ''}`;
    rows.push({ kind: 'pair', left: name, right: money(l.amountPaisa), size: 8.5, bold: true });
    if (l.extras.length) rows.push({ kind: 'text', text: `   ${l.extras.join(', ')}`, size: 7 });
    if (l.quantity > 1) rows.push({ kind: 'text', text: `   ${money(l.unitPaisa)} each`, size: 7 });
  }
  rows.push({ kind: 'rule', dashed: true });

  rows.push({ kind: 'pair', left: 'Subtotal', right: money(inv.subtotal), size: 8.5 });
  if (inv.discount)
    rows.push({
      kind: 'pair',
      left: inv.discountLabel ?? 'Discount',
      right: `- ${money(inv.discount)}`,
      size: 8.5,
    });
  if (inv.serviceCharge)
    rows.push({
      kind: 'pair',
      left: `Service charge (${inv.serviceChargeBp / 100}%)`,
      right: money(inv.serviceCharge),
      size: 8.5,
    });
  rows.push({
    kind: 'pair',
    left: `${inv.taxLabel} (${inv.taxRateBp / 100}%)${inv.pricesIncludeTax ? ' incl.' : ''}`,
    right: money(inv.tax),
    size: 8.5,
  });
  if (inv.deliveryCharge)
    rows.push({ kind: 'pair', left: 'Delivery', right: money(inv.deliveryCharge), size: 8.5 });
  rows.push({ kind: 'rule' });
  rows.push({ kind: 'pair', left: 'TOTAL', right: money(inv.total), size: 12, bold: true });
  rows.push({ kind: 'rule' });

  for (const p of inv.payments) {
    const label = PAYMENT_METHOD_LABEL[p.method];
    if (p.kind === 'REFUND') {
      rows.push({
        kind: 'pair',
        left: `Refund (${label})`,
        right: `- ${money(p.amount)}`,
        size: 8.5,
      });
      continue;
    }
    rows.push({ kind: 'pair', left: `Paid by ${label}`, right: money(p.amount), size: 8.5 });
    if (p.tip)
      rows.push({ kind: 'pair', left: '   Tip, thank you', right: money(p.tip), size: 8.5 });
    if (p.tendered && p.change)
      rows.push({
        kind: 'text',
        text: `   Given ${money(p.tendered)} · change ${money(p.change)}`,
        size: 7,
      });
    if (p.reference) rows.push({ kind: 'text', text: `   Ref ${p.reference}`, size: 7 });
  }
  if (inv.status === 'ISSUED' && inv.balance > 0)
    rows.push({
      kind: 'pair',
      left: 'Balance due',
      right: money(inv.balance),
      size: 9.5,
      bold: true,
    });

  rows.push({ kind: 'gap', h: 6 });
  if (r.receiptFooter) rows.push({ kind: 'text', text: r.receiptFooter, size: 8, align: 'center' });
  rows.push({ kind: 'text', text: 'Powered by Dine Central', size: 6.5, align: 'center' });

  // Lay out once to measure, then draw on a page exactly that tall.
  const lineH = (size: number) => size * 1.35;
  const measure = (row: Row): number => {
    switch (row.kind) {
      case 'text':
        return wrap(row.text, row.bold ? bold : regular, row.size, INNER).length * lineH(row.size);
      case 'pair': {
        const font = row.bold ? bold : regular;
        const rightW = font.widthOfTextAtSize(clean(row.right), row.size);
        return wrap(row.left, font, row.size, INNER - rightW - 6).length * lineH(row.size);
      }
      case 'rule':
        return 7;
      case 'gap':
        return row.h;
      case 'image':
        return row.h;
    }
  };
  const height = PAD * 2 + rows.reduce((a, row) => a + measure(row), 0);
  const page = doc.addPage([WIDTH, height]);
  const ink = rgb(0, 0, 0);
  let y = height - PAD;

  for (const row of rows) {
    const h = measure(row);
    if (row.kind === 'text') {
      const font = row.bold ? bold : regular;
      for (const line of wrap(row.text, font, row.size, INNER)) {
        const w = font.widthOfTextAtSize(line, row.size);
        const x = row.align === 'center' ? (WIDTH - w) / 2 : PAD;
        y -= lineH(row.size);
        page.drawText(line, { x, y: y + row.size * 0.3, size: row.size, font, color: ink });
      }
      continue;
    }
    if (row.kind === 'pair') {
      const font = row.bold ? bold : regular;
      const right = clean(row.right);
      const rightW = font.widthOfTextAtSize(right, row.size);
      const lines = wrap(row.left, font, row.size, INNER - rightW - 6);
      lines.forEach((line, i) => {
        y -= lineH(row.size);
        page.drawText(line, { x: PAD, y: y + row.size * 0.3, size: row.size, font, color: ink });
        if (i === 0)
          page.drawText(right, {
            x: WIDTH - PAD - rightW,
            y: y + row.size * 0.3,
            size: row.size,
            font,
            color: ink,
          });
      });
      continue;
    }
    if (row.kind === 'rule') {
      page.drawLine({
        start: { x: PAD, y: y - h / 2 },
        end: { x: WIDTH - PAD, y: y - h / 2 },
        thickness: row.dashed ? 0.5 : 0.9,
        dashArray: row.dashed ? [2, 2] : undefined,
        color: ink,
      });
    }
    if (row.kind === 'image')
      page.drawImage(row.image, {
        x: (WIDTH - row.w) / 2,
        y: y - row.h,
        width: row.w,
        height: row.h,
      });
    y -= h;
  }
  return doc.save();
}

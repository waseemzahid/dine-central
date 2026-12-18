import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

/** A QR code as SVG markup. Dark modules in the deck's ink, so it prints crisply on any printer. */
export const qrSvg = (text: string) =>
  QRCode.toString(text, {
    type: 'svg',
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#1c1714', light: '#ffffff' },
  });

export function useQrSvg(text: string | null | undefined) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let live = true;
    if (text) void qrSvg(text).then((s) => live && setSvg(s));
    return () => {
      live = false;
    };
  }, [text]);
  return svg;
}

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export interface PrintCard {
  /** Big words on the card: "Scan to join", "Table 4". */
  title: string;
  lines: string[];
  url: string;
}

/**
 * Prints QR cards from a page of their own: one poster, or a sheet of table cards. Opening a
 * window keeps the back office's menus and colours off the paper.
 */
export async function printCards(restaurant: string, cards: PrintCard[], big = false) {
  const svgs = await Promise.all(cards.map((c) => qrSvg(c.url)));
  const w = window.open('', '_blank', 'width=900,height=1000');
  if (!w) return false;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(restaurant)} QR codes</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'DM Sans', system-ui, sans-serif; color: #1c1714; }
  .grid { display: grid; grid-template-columns: ${big ? '1fr' : '1fr 1fr'}; gap: 10mm; }
  .card { border: 1.5px solid #efe4d8; border-radius: 18px; padding: ${big ? '18mm 14mm' : '8mm'}; text-align: center; break-inside: avoid; }
  .brand { font-weight: 800; font-size: ${big ? '20pt' : '12pt'}; letter-spacing: -0.02em; }
  .brand span { color: #e8590c; }
  h1 { margin: ${big ? '8mm 0 2mm' : '3mm 0 1mm'}; font-size: ${big ? '36pt' : '20pt'}; letter-spacing: -0.03em; }
  .qr { width: ${big ? '120mm' : '58mm'}; margin: ${big ? '6mm' : '3mm'} auto; }
  .qr svg { width: 100%; height: auto; display: block; }
  p { margin: 1mm 0; font-size: ${big ? '15pt' : '10pt'}; color: #5c524b; }
  .url { font-size: 8pt; color: #8a7e75; word-break: break-all; margin-top: 3mm; }
</style></head><body><div class="grid">
${cards
  .map(
    (c, i) => `<div class="card"><div class="brand">${esc(restaurant)}</div><h1>${esc(c.title)}</h1>
<div class="qr">${svgs[i]}</div>${c.lines.map((l) => `<p>${esc(l)}</p>`).join('')}<div class="url">${esc(c.url)}</div></div>`,
  )
  .join('')}
</div><script>window.onload = () => setTimeout(() => window.print(), 200);</script></body></html>`);
  w.document.close();
  return true;
}

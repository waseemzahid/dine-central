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

const FRAME_ID = 'qr-print-frame';

/**
 * Prints QR cards: one poster, or a sheet of table cards. The cards are laid out in a hidden
 * frame inside this page, which then opens the print dialog, so the back office's menus stay
 * off the paper. A pop-up window is not used: it would open only after the codes are drawn,
 * no longer counts as the click, and pop-up blockers stop it without a word.
 */
export async function printCards(restaurant: string, cards: PrintCard[], big = false) {
  const svgs = await Promise.all(cards.map((c) => qrSvg(c.url)));
  document.getElementById(FRAME_ID)?.remove();
  const frame = document.createElement('iframe');
  frame.id = FRAME_ID;
  frame.title = 'QR codes to print';
  frame.setAttribute('aria-hidden', 'true');
  // Off screen but full size: some browsers print a zero-size or hidden frame as a blank page.
  frame.style.cssText =
    'position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0;opacity:0;pointer-events:none';
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(restaurant)} QR codes</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #fff; font-family: 'DM Sans', system-ui, sans-serif; color: #1c1714; }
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
</div></body></html>`;
  frame.onload = () => {
    const w = frame.contentWindow;
    if (!w) return;
    // Let the fonts settle so the first page is not printed in a fallback font.
    void w.document.fonts.ready.then(() =>
      setTimeout(() => {
        w.focus();
        w.print();
      }, 100),
    );
  };
  document.body.appendChild(frame);
  return true;
}

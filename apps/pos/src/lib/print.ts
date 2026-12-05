/**
 * Prints 80 mm slips from the browser: kitchen tickets, bills / receipts and the shift report.
 *
 * The slip page loads in a hidden frame inside the current page, which then opens the
 * browser's print dialog. A pop-up window is not used: tablets, Safari and pop-up blockers
 * often stop those without telling anyone, so "Print" seemed to do nothing.
 */
import { toast } from '../components/pos/Toasts';
import { post } from './api';

const FRAME_ID = 'slip-print-frame';

// The slip page reports back if it could not load (PrintKotPage, PrintBillPage...).
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin) return;
    if ((e.data as { type?: string } | null)?.type === 'print-failed')
      toast({
        text: 'Could not print. Check the connection and try again.',
        tone: 'error',
      });
  });
}

function printPath(path: string, title: string) {
  listen();
  document.getElementById(FRAME_ID)?.remove();
  const frame = document.createElement('iframe');
  frame.id = FRAME_ID;
  frame.title = title;
  frame.setAttribute('aria-hidden', 'true');
  // Off screen but full size: some browsers print a zero-size or hidden frame as a blank page.
  frame.style.cssText =
    'position:fixed;left:-10000px;top:0;width:420px;height:640px;border:0;opacity:0;pointer-events:none';
  frame.src = `${path}${path.includes('?') ? '&' : '?'}embed=1`;
  document.body.appendChild(frame);
}

export const printKot = (kotId: string) =>
  printPath(`/print/kot/${encodeURIComponent(kotId)}`, 'Kitchen ticket');

/**
 * The bill before payment, the receipt after. A paid bill's prints are counted, so the
 * second and later receipts say DUPLICATE. `splitId` prints one share of a split bill.
 */
export async function printBill(
  invoiceId: string,
  opts: { paid?: boolean; splitId?: string } = {},
) {
  if (opts.paid && !opts.splitId) await post(`/invoices/${invoiceId}/print`, {}).catch(() => {});
  const q = opts.splitId ? `?split=${encodeURIComponent(opts.splitId)}` : '';
  printPath(`/print/bill/${encodeURIComponent(invoiceId)}${q}`, 'Bill');
}

export const printShift = (shiftId: string) =>
  printPath(`/print/shift/${encodeURIComponent(shiftId)}`, 'Shift report');

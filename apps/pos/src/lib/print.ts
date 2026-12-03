/**
 * Prints a kitchen ticket (80 mm) from the browser.
 *
 * The ticket page loads in a hidden frame inside the current page, which then opens the
 * browser's print dialog. A pop-up window is not used: tablets, Safari and pop-up blockers
 * often stop those without telling anyone, so "Print" seemed to do nothing.
 */
import { toast } from '../components/pos/Toasts';

const FRAME_ID = 'kot-print-frame';

// The ticket page reports back if it could not load the ticket (lib: PrintKotPage).
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (e) => {
    if (e.origin !== window.location.origin) return;
    if ((e.data as { type?: string } | null)?.type === 'kot-print-failed')
      toast({
        text: 'Could not print this ticket. Check the connection and try again.',
        tone: 'error',
      });
  });
}

export function printKot(kotId: string) {
  listen();
  document.getElementById(FRAME_ID)?.remove();
  const frame = document.createElement('iframe');
  frame.id = FRAME_ID;
  frame.title = 'Kitchen ticket';
  frame.setAttribute('aria-hidden', 'true');
  // Off screen but full size: some browsers print a zero-size or hidden frame as a blank page.
  frame.style.cssText =
    'position:fixed;left:-10000px;top:0;width:420px;height:640px;border:0;opacity:0;pointer-events:none';
  frame.src = `/print/kot/${encodeURIComponent(kotId)}?embed=1`;
  document.body.appendChild(frame);
}

/** Opens the ticket in its own tab, for a manual reprint or a look before printing. */
export function openKotTab(kotId: string) {
  window.open(`/print/kot/${encodeURIComponent(kotId)}`, '_blank');
}

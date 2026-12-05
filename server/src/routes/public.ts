import { Router } from 'express';
import { invoiceInclude, serializeInvoice } from '../lib/invoice.js';
import { notFound } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { receiptPdf } from '../lib/receipt-pdf.js';

/**
 * Pages anyone with the link can open, no sign-in (Day 14).
 *
 *   GET /api/public/receipts/:token   the receipt as a PDF (shared by WhatsApp / SMS)
 *
 * The token is 18 random bytes, unique per bill, so links cannot be guessed. On the shared
 * address it is reached as /r/:token (see vercel.json and the till's Vite proxy).
 */
export const publicRouter = Router();

publicRouter.get('/receipts/:token', async (req, res) => {
  const token = String(req.params.token).replace(/\.pdf$/, '');
  if (!/^[\w-]{20,40}$/.test(token)) throw notFound('Receipt not found');
  const inv = await prisma.invoice.findUnique({
    where: { shareToken: token },
    include: invoiceInclude,
  });
  if (!inv) throw notFound('Receipt not found');
  const view = serializeInvoice(inv);
  const pdf = await receiptPdf(view);
  res
    .status(200)
    .set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${view.number}.pdf"`,
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex',
    })
    .send(Buffer.from(pdf));
});

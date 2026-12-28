import { FIRST_MONTH_PENCE, planFeatures, TRIAL_DAYS } from '@dine/shared';
import { Router } from 'express';
import { invoiceInclude, serializeInvoice } from '../lib/invoice.js';
import { notFound } from '../lib/errors.js';
import { ensurePlans } from '../lib/plans.js';
import { stripeOn } from '../lib/stripe.js';
import { prisma } from '../lib/prisma.js';
import { receiptPdf } from '../lib/receipt-pdf.js';

/**
 * Pages anyone with the link can open, no sign-in (Day 14).
 *
 *   GET /api/public/receipts/:token   the receipt as a PDF (shared by WhatsApp / SMS)
 *   GET /api/public/plans             the plans on offer, for the website's price list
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

/** The website's price list follows the plans DineLume sets in its own panel. */
publicRouter.get('/plans', async (_req, res) => {
  await ensurePlans();
  const plans = await prisma.plan.findMany({
    where: { isActive: true },
    orderBy: { pricePaisa: 'asc' },
  });
  res.set('Cache-Control', 'public, max-age=300').json({
    trialDays: TRIAL_DAYS,
    firstMonthPence: FIRST_MONTH_PENCE,
    /** Sign-up takes a card (Stripe) for the £1 first month; otherwise it starts a free trial. */
    card: await stripeOn(),
    plans: plans.map((p) => ({
      code: p.code,
      name: p.name,
      pricePaisa: p.pricePaisa,
      features: planFeatures(p.features),
    })),
  });
});

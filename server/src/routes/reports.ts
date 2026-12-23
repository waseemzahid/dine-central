import { AUDIT_GROUPS, exportSchema, reportRangeSchema } from '@dine/shared';
import { Router, type Request } from 'express';
import { dayRange, timezoneOf } from '../lib/dates.js';
import { badRequest } from '../lib/errors.js';
import { requirePermission } from '../lib/permissions.js';
import { prisma } from '../lib/prisma.js';
import { reportPdf, reportXlsx } from '../lib/report-export.js';
import { salesReport } from '../lib/reports.js';
import { requireFeature } from '../lib/subscription.js';
import { requireAuth, tenant } from '../middleware/auth.js';

/**
 * Reports (Days 27-30), for the owner and managers with 'reports.view'.
 *
 *   GET /api/reports/sales?from&to              revenue from every side
 *   GET /api/reports/export?from&to&format=     the same as an Excel or PDF file
 *   GET /api/reports/activity?from&to&group&by  who voided, discounted and refunded what
 */
export const reportRouter = Router();
reportRouter.use(requireAuth, requirePermission('reports.view'));

// The activity log is in every plan; the revenue reports are not (Day 36).
const analytics = requireFeature('analytics');

const rangeOf = (req: Request) =>
  reportRangeSchema.parse({ from: req.query.from, to: req.query.to });

reportRouter.get('/sales', analytics, async (req, res) => {
  const { from, to } = rangeOf(req);
  res.json(await salesReport(tenant(req).restaurantId, from, to));
});

reportRouter.get('/export', analytics, async (req, res) => {
  const { restaurantId } = tenant(req);
  const { from, to } = rangeOf(req);
  const { format } = exportSchema.parse({ format: req.query.format });
  const [report, restaurant] = await Promise.all([
    salesReport(restaurantId, from, to),
    prisma.restaurant.findUniqueOrThrow({
      where: { id: restaurantId },
      select: { name: true, slug: true, settings: true },
    }),
  ]);
  const info = {
    restaurant: restaurant.name,
    currency: restaurant.settings?.currencySymbol ?? '£',
    timezone: restaurant.settings?.timezone ?? 'Europe/London',
  };
  const xlsx = format === 'xlsx';
  const file = xlsx ? await reportXlsx(report, info) : Buffer.from(await reportPdf(report, info));
  res
    .type(
      xlsx
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'application/pdf',
    )
    .setHeader(
      'Content-Disposition',
      `attachment; filename="${restaurant.slug}-sales-${from}-to-${to}.${format}"`,
    )
    .setHeader('Cache-Control', 'no-store')
    .send(file);
});

const PAGE = 100;

reportRouter.get('/activity', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { from, to } = rangeOf(req);
  const tz = await timezoneOf(restaurantId);
  const group = req.query.group ? String(req.query.group) : null;
  if (group && !(group in AUDIT_GROUPS)) throw badRequest('Unknown kind of activity');
  const by = req.query.by ? String(req.query.by) : null;
  const skip = Math.max(0, Math.floor(Number(req.query.skip ?? 0)) || 0);
  const inRange = {
    restaurantId,
    createdAt: { gte: dayRange(from, tz).from, lt: dayRange(to, tz).to },
    // Someone's activity is what they did and what they approved.
    ...(by && { OR: [{ byId: by }, { approvedById: by }] }),
  };
  const where = {
    ...inRange,
    ...(group && { action: { in: [...AUDIT_GROUPS[group as keyof typeof AUDIT_GROUPS]] } }),
  };
  const [rows, sums] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip,
      take: PAGE + 1,
      include: {
        by: { select: { id: true, name: true, role: true } },
        approvedBy: { select: { id: true, name: true, role: true } },
        order: { select: { type: true, table: { select: { label: true } } } },
      },
    }),
    prisma.auditLog.groupBy({
      by: ['action'],
      where: inRange,
      _count: { _all: true },
      _sum: { amountPaisa: true },
    }),
  ]);
  res.json({
    rows: rows.slice(0, PAGE).map((r) => ({
      id: r.id,
      action: r.action,
      by: r.by,
      approvedBy: r.approvedBy,
      orderNo: r.orderNo,
      invoiceNo: r.invoiceNo,
      table: r.order?.table?.label ?? null,
      summary: r.summary,
      amountPaisa: r.amountPaisa,
      reason: r.reason,
      createdAt: r.createdAt,
    })),
    more: rows.length > PAGE,
    totals: Object.fromEntries(
      Object.entries(AUDIT_GROUPS).map(([key, actions]) => {
        const mine = sums.filter((s) => (actions as readonly string[]).includes(s.action));
        return [
          key,
          {
            count: mine.reduce((a, s) => a + s._count._all, 0),
            amountPaisa: mine.reduce((a, s) => a + (s._sum.amountPaisa ?? 0), 0),
          },
        ];
      }),
    ),
  });
});

import {
  DEFAULT_TEMPLATES,
  MESSAGE_STATUSES,
  PLACEHOLDERS,
  SEGMENTS,
  TIERS,
  automationSettingsSchema,
  campaignSchema,
  templateSchema,
  updateTemplateSchema,
  whatsappConnectSchema,
} from '@dine/shared';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { env } from '../env.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audience } from '../lib/message-jobs.js';
import { prisma } from '../lib/prisma.js';
import { encrypt } from '../lib/secrets.js';
import {
  ensureTemplates,
  newVerifyToken,
  publicUrl,
  sendMessage,
  submitTemplate,
  syncTemplates,
} from '../lib/whatsapp.js';
import { requireFeature } from '../lib/subscription.js';
import { requireAuth, requireRole, tenant } from '../middleware/auth.js';

/**
 * Marketing for owners and managers (Days 33-34): the WhatsApp connection, message templates,
 * automatic messages, campaigns, the message log and guests' feedback.
 */
export const marketingRouter = Router();
marketingRouter.use(requireAuth, requireRole('OWNER', 'MANAGER'), requireFeature('whatsapp'));
const owner = requireRole('OWNER');
const param = (req: Request, name: string) => String(req.params[name]);

// ───────────────────────── Connection ─────────────────────────

async function connectionView(restaurantId: string) {
  const [a, r] = await Promise.all([
    prisma.whatsAppAccount.findUnique({ where: { restaurantId } }),
    prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId }, select: { slug: true } }),
  ]);
  const apiBase = (env.PUBLIC_URL ?? publicUrl()).replace(/\/$/, '');
  return {
    connected: !!a,
    phoneNumberId: a?.phoneNumberId ?? null,
    wabaId: a?.wabaId ?? null,
    displayPhone: a?.displayPhone ?? null,
    hasAppSecret: !!a?.appSecretEnc,
    /** Typed into Meta's webhook settings, with the verify token below. */
    webhookUrl: `${apiBase}/api/public/whatsapp/${r.slug}/webhook`,
    verifyToken: a?.verifyToken ?? null,
    connectedAt: a?.createdAt ?? null,
  };
}

marketingRouter.get('/whatsapp', async (req, res) => {
  res.json(await connectionView(tenant(req).restaurantId));
});

/** Saves the number's IDs and token. The token is encrypted and never sent back. */
marketingRouter.put('/whatsapp', owner, async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = whatsappConnectSchema.parse(req.body);
  const now = await prisma.whatsAppAccount.findUnique({ where: { restaurantId } });
  if (!now && !input.accessToken)
    throw badRequest('Paste the access token from Meta', 'TOKEN_NEEDED');
  const data = {
    phoneNumberId: input.phoneNumberId,
    wabaId: input.wabaId,
    displayPhone: input.displayPhone ?? now?.displayPhone ?? null,
    ...(input.accessToken && { accessTokenEnc: encrypt(input.accessToken) }),
    ...(input.appSecret !== undefined && {
      appSecretEnc: input.appSecret ? encrypt(input.appSecret) : null,
    }),
  };
  // Saving again without the token keeps the one already stored.
  if (now) await prisma.whatsAppAccount.update({ where: { restaurantId }, data });
  else
    await prisma.whatsAppAccount.create({
      data: {
        restaurantId,
        ...data,
        accessTokenEnc: data.accessTokenEnc!,
        verifyToken: newVerifyToken(),
      },
    });
  await ensureTemplates(restaurantId);
  // Reading the templates back proves the token and the account ID work.
  const check = await syncTemplates(restaurantId);
  res.json({
    ...(await connectionView(restaurantId)),
    check: { ok: check.ok, error: check.error },
  });
});

marketingRouter.delete('/whatsapp', owner, async (req, res) => {
  const { restaurantId } = tenant(req);
  await prisma.whatsAppAccount.deleteMany({ where: { restaurantId } });
  res.json(await connectionView(restaurantId));
});

// ───────────────────────── Templates ─────────────────────────

const templateView = (t: Awaited<ReturnType<typeof prisma.messageTemplate.findFirstOrThrow>>) => ({
  id: t.id,
  kind: t.kind,
  name: t.name,
  language: t.language,
  category: t.category,
  body: t.body,
  status: t.status,
  rejectedReason: t.rejectedReason,
  builtIn: DEFAULT_TEMPLATES.some((d) => d.name === t.name),
  updatedAt: t.updatedAt,
});

marketingRouter.get('/templates', async (req, res) => {
  const { restaurantId } = tenant(req);
  await ensureTemplates(restaurantId);
  const rows = await prisma.messageTemplate.findMany({
    where: { restaurantId },
    orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }],
  });
  res.json({ placeholders: PLACEHOLDERS, templates: rows.map(templateView) });
});

marketingRouter.post('/templates', async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = templateSchema.parse(req.body);
  const taken = await prisma.messageTemplate.findUnique({
    where: { restaurantId_name: { restaurantId, name: input.name } },
  });
  if (taken) throw conflict('A template already has that name', 'NAME_TAKEN');
  const t = await prisma.messageTemplate.create({
    data: { restaurantId, kind: 'CUSTOM', ...input },
  });
  res.status(201).json(templateView(t));
});

/** Changing the words means approving it again: WhatsApp checks every version. */
marketingRouter.patch('/templates/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = updateTemplateSchema.parse(req.body);
  const t = await prisma.messageTemplate.findFirst({
    where: { id: param(req, 'id'), restaurantId },
  });
  if (!t) throw notFound('Template not found');
  if (input.body) templateSchema.shape.body.parse(input.body);
  const changed =
    (input.body && input.body !== t.body) || (input.language && input.language !== t.language);
  if (changed && t.status !== 'DRAFT' && t.status !== 'REJECTED')
    throw conflict(
      'WhatsApp does not allow changing a submitted template. Make a new one with another name.',
      'TEMPLATE_LOCKED',
    );
  const saved = await prisma.messageTemplate.update({ where: { id: t.id }, data: input });
  res.json(templateView(saved));
});

marketingRouter.delete('/templates/:id', async (req, res) => {
  const { restaurantId } = tenant(req);
  const t = await prisma.messageTemplate.findFirst({
    where: { id: param(req, 'id'), restaurantId },
    include: { _count: { select: { campaigns: true } } },
  });
  if (!t) throw notFound('Template not found');
  if (t.kind !== 'CUSTOM') throw conflict('Automatic messages need their template', 'BUILT_IN');
  if (t._count.campaigns) throw conflict('A campaign used this template', 'IN_USE');
  await prisma.messageTemplate.delete({ where: { id: t.id } });
  res.status(204).end();
});

marketingRouter.post('/templates/:id/submit', async (req, res) => {
  const { restaurantId } = tenant(req);
  const t = await prisma.messageTemplate.findFirst({
    where: { id: param(req, 'id'), restaurantId },
  });
  if (!t) throw notFound('Template not found');
  const r = await submitTemplate(restaurantId, t.id);
  if (!r.ok) throw badRequest(r.error ?? 'WhatsApp refused the template', 'WHATSAPP_ERROR');
  res.json(templateView(await prisma.messageTemplate.findUniqueOrThrow({ where: { id: t.id } })));
});

marketingRouter.post('/templates/sync', async (req, res) => {
  const { restaurantId } = tenant(req);
  const r = await syncTemplates(restaurantId);
  if (!r.ok) throw badRequest(r.error ?? 'Could not read templates', 'WHATSAPP_ERROR');
  res.json({ updated: r.updated });
});

/** Sends a template with sample words to a phone, to see it on a real handset. */
marketingRouter.post('/templates/:id/test', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { phone } = z
    .object({ phone: z.string().trim().min(7).max(25) })
    .strict()
    .parse(req.body);
  const t = await prisma.messageTemplate.findFirst({
    where: { id: param(req, 'id'), restaurantId },
  });
  if (!t) throw notFound('Template not found');
  const r = await prisma.restaurant.findUniqueOrThrow({ where: { id: restaurantId } });
  const log = await sendMessage({
    restaurantId,
    kind: 'CUSTOM',
    templateId: t.id,
    phone,
    values: { ...PLACEHOLDERS, restaurant: r.name },
  });
  res.json({ status: log.status, error: log.error });
});

// ───────────────────────── Automations ─────────────────────────

const automationFields = {
  remind24h: true,
  remind2h: true,
  feedbackEnabled: true,
  feedbackDelayMin: true,
  birthdayEnabled: true,
  winBackEnabled: true,
} as const;

marketingRouter.get('/automations', async (req, res) => {
  const { restaurantId } = tenant(req);
  res.json(
    await prisma.restaurantSettings.upsert({
      where: { restaurantId },
      create: { restaurantId },
      update: {},
      select: automationFields,
    }),
  );
});

marketingRouter.patch('/automations', async (req, res) => {
  const { restaurantId } = tenant(req);
  const input = automationSettingsSchema.parse(req.body);
  res.json(
    await prisma.restaurantSettings.update({
      where: { restaurantId },
      data: input,
      select: automationFields,
    }),
  );
});

// ───────────────────────── Campaigns ─────────────────────────

const audienceQuery = z.object({
  segment: z.enum(SEGMENTS),
  tier: z.enum(TIERS).optional(),
});

/** How many guests a campaign would reach right now. */
marketingRouter.get('/audience', async (req, res) => {
  const { restaurantId } = tenant(req);
  const q = audienceQuery.parse(req.query);
  res.json({ count: (await audience(restaurantId, q.segment, q.tier ?? null)).length });
});

marketingRouter.get('/campaigns', async (req, res) => {
  const { restaurantId } = tenant(req);
  const rows = await prisma.campaign.findMany({
    where: { restaurantId },
    orderBy: { createdAt: 'desc' },
    take: 50,
    include: { template: { select: { name: true } }, createdBy: { select: { name: true } } },
  });
  res.json(
    rows.map((c) => ({
      id: c.id,
      name: c.name,
      segment: c.segment,
      tier: c.tier,
      template: c.template.name,
      scheduledAt: c.scheduledAt,
      status: c.status,
      audience: c.audience,
      sent: c.sent,
      failed: c.failed,
      skipped: c.skipped,
      createdBy: c.createdBy.name,
      createdAt: c.createdAt,
      finishedAt: c.finishedAt,
    })),
  );
});

marketingRouter.post('/campaigns', async (req, res) => {
  const { restaurantId, userId } = tenant(req);
  const input = campaignSchema.parse(req.body);
  const t = await prisma.messageTemplate.findFirst({
    where: { id: input.templateId, restaurantId },
  });
  if (!t) throw notFound('Template not found');
  if (t.category !== 'MARKETING')
    throw badRequest('Campaigns use a marketing template', 'NOT_MARKETING');
  if (t.status !== 'APPROVED')
    throw conflict('WhatsApp has not approved this template yet', 'TEMPLATE_NOT_APPROVED');
  const c = await prisma.campaign.create({
    data: {
      restaurantId,
      name: input.name,
      segment: input.segment,
      tier: input.segment === 'TIER' ? (input.tier ?? null) : null,
      templateId: t.id,
      scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : new Date(),
      createdById: userId,
      audience: (await audience(restaurantId, input.segment, input.tier ?? null)).length,
    },
  });
  res
    .status(201)
    .json({ id: c.id, status: c.status, audience: c.audience, scheduledAt: c.scheduledAt });
});

/** Stops a campaign: messages not sent yet are dropped. */
marketingRouter.post('/campaigns/:id/cancel', async (req, res) => {
  const { restaurantId } = tenant(req);
  const { count } = await prisma.campaign.updateMany({
    where: { id: param(req, 'id'), restaurantId, status: { in: ['SCHEDULED', 'SENDING'] } },
    data: { status: 'CANCELLED', finishedAt: new Date() },
  });
  if (!count) throw conflict('This campaign has already finished', 'CAMPAIGN_DONE');
  await prisma.messageJob.updateMany({
    where: { campaignId: param(req, 'id'), status: 'PENDING' },
    data: { status: 'SKIPPED', lastError: 'Campaign cancelled', doneAt: new Date() },
  });
  res.json({ ok: true });
});

// ───────────────────────── Log and feedback ─────────────────────────

marketingRouter.get('/messages', async (req, res) => {
  const { restaurantId } = tenant(req);
  const q = z
    .object({
      status: z.enum(MESSAGE_STATUSES).optional(),
      kind: z.string().max(30).optional(),
      take: z.coerce.number().int().min(1).max(500).default(100),
    })
    .parse(req.query);
  const [rows, pending] = await Promise.all([
    prisma.messageLog.findMany({
      where: {
        restaurantId,
        ...(q.status && { status: q.status }),
        ...(q.kind && { kind: q.kind }),
      },
      orderBy: { createdAt: 'desc' },
      take: q.take,
      include: { guest: { select: { name: true } } },
    }),
    prisma.messageJob.findMany({
      where: { restaurantId, status: 'PENDING' },
      orderBy: { runAt: 'asc' },
      take: 20,
      select: { id: true, kind: true, runAt: true, attempts: true, lastError: true },
    }),
  ]);
  res.json({
    messages: rows.map((m) => ({
      id: m.id,
      kind: m.kind,
      phone: m.phone,
      guest: m.guest?.name ?? null,
      body: m.body,
      status: m.status,
      error: m.error,
      createdAt: m.createdAt,
      sentAt: m.sentAt,
      deliveredAt: m.deliveredAt,
      readAt: m.readAt,
    })),
    /** Waiting for their time: reminders, feedback, campaign messages. */
    upcoming: pending,
  });
});

marketingRouter.get('/feedback', async (req, res) => {
  const { restaurantId } = tenant(req);
  const [rows, avg] = await Promise.all([
    prisma.feedback.findMany({
      where: { restaurantId, answeredAt: { not: null } },
      orderBy: { answeredAt: 'desc' },
      take: 100,
      include: {
        guest: { select: { name: true, phone: true } },
        order: { select: { orderNo: true } },
      },
    }),
    prisma.feedback.aggregate({
      where: { restaurantId, answeredAt: { not: null } },
      _avg: { rating: true },
      _count: { rating: true },
    }),
  ]);
  res.json({
    average: avg._avg.rating,
    count: avg._count.rating,
    rows: rows.map((f) => ({
      id: f.id,
      rating: f.rating,
      comment: f.comment,
      guest: f.guest?.name ?? null,
      phone: f.guest?.phone ?? null,
      orderNo: f.order.orderNo,
      answeredAt: f.answeredAt,
    })),
  });
});

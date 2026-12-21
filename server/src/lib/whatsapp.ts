import { randomBytes } from 'node:crypto';
import {
  DEFAULT_TEMPLATES,
  MARKETING_KINDS,
  PLACEHOLDERS,
  fillTemplate,
  templateVariables,
  toWhatsAppBody,
  whatsappNumber,
  type TemplateKind,
} from '@dine/shared';
import { env } from '../env.js';
import type { MessageStatus, TemplateStatus } from '../generated/prisma/client.js';
import { clockText } from './dates.js';
import { prisma } from './prisma.js';
import { decrypt } from './secrets.js';
import { accessFor } from './subscription.js';

/**
 * WhatsApp Cloud API (Day 33). Each restaurant connects its own business number; messages go
 * out as templates Meta has approved, and every attempt is written to message_logs, sent or not.
 */

const DEFAULT_GRAPH = 'https://graph.facebook.com/v23.0';
/** WHATSAPP_GRAPH_URL lets tests point the API at a fake Graph server. */
const graphBase = () => (process.env.WHATSAPP_GRAPH_URL || DEFAULT_GRAPH).replace(/\/$/, '');
/** A booking's confirmation must arrive within 10 seconds, so Meta gets at most 8. */
const TIMEOUT_MS = 8_000;

/** The address guests open: QR menu, loyalty card and feedback links. */
export function publicUrl(): string {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/$/, '');
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;
  return vercel ? `https://${vercel}` : 'http://localhost:5173';
}

export const newVerifyToken = () => randomBytes(18).toString('base64url');

interface GraphResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
  error: string | null;
}

async function graph(
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: object,
): Promise<GraphResult> {
  try {
    const res = await fetch(`${graphBase()}/${path.replace(/^\//, '')}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const err = json.error as { message?: string; error_user_msg?: string } | undefined;
    return {
      ok: res.ok,
      status: res.status,
      body: json,
      error: res.ok
        ? null
        : (err?.error_user_msg ?? err?.message ?? `WhatsApp answered ${res.status}`),
    };
  } catch (e) {
    const timeout = e instanceof Error && e.name === 'TimeoutError';
    return {
      ok: false,
      status: 0,
      body: {},
      error: timeout ? 'WhatsApp did not answer in time' : 'Could not reach WhatsApp',
    };
  }
}

/** The restaurant's connection with its token opened, or null when it is not connected. */
export async function connection(restaurantId: string) {
  const account = await prisma.whatsAppAccount.findUnique({ where: { restaurantId } });
  if (!account) return null;
  const token = decrypt(account.accessTokenEnc);
  return token ? { account, token } : null;
}

/** Puts the ready-made templates in place the first time they are needed. */
export async function ensureTemplates(restaurantId: string) {
  await prisma.messageTemplate.createMany({
    data: DEFAULT_TEMPLATES.map((t) => ({ restaurantId, ...t })),
    skipDuplicates: true,
  });
}

// ───────────────────────── Templates at Meta ─────────────────────────

const STATUS: Record<string, TemplateStatus> = {
  APPROVED: 'APPROVED',
  PENDING: 'PENDING',
  IN_APPEAL: 'PENDING',
  REJECTED: 'REJECTED',
  PAUSED: 'PAUSED',
  DISABLED: 'PAUSED',
};

/** Sends a template to Meta for approval. Usually decided within minutes, sometimes a day. */
export async function submitTemplate(restaurantId: string, templateId: string) {
  const conn = await connection(restaurantId);
  if (!conn) return { ok: false, error: 'Connect WhatsApp first' };
  const t = await prisma.messageTemplate.findFirstOrThrow({
    where: { id: templateId, restaurantId },
  });
  const vars = templateVariables(t.body);
  const r = await graph(conn.token, 'POST', `${conn.account.wabaId}/message_templates`, {
    name: t.name,
    language: t.language,
    category: t.category,
    components: [
      {
        type: 'BODY',
        text: toWhatsAppBody(t.body),
        ...(vars.length && {
          example: { body_text: [vars.map((v) => PLACEHOLDERS[v as keyof typeof PLACEHOLDERS])] },
        }),
      },
    ],
  });
  if (!r.ok) return { ok: false, error: r.error };
  await prisma.messageTemplate.update({
    where: { id: t.id },
    data: {
      providerId: String(r.body.id ?? '') || null,
      status: STATUS[String(r.body.status)] ?? 'PENDING',
      rejectedReason: null,
    },
  });
  return { ok: true, error: null };
}

/** Reads every template's status back from Meta (approved, rejected and why). */
export async function syncTemplates(restaurantId: string) {
  const conn = await connection(restaurantId);
  if (!conn) return { ok: false, error: 'Connect WhatsApp first', updated: 0 };
  const r = await graph(
    conn.token,
    'GET',
    `${conn.account.wabaId}/message_templates?fields=id,name,language,status,rejected_reason&limit=200`,
  );
  if (!r.ok) return { ok: false, error: r.error, updated: 0 };
  const rows = (r.body.data ?? []) as {
    id: string;
    name: string;
    language: string;
    status: string;
    rejected_reason?: string;
  }[];
  let updated = 0;
  for (const row of rows) {
    const status = STATUS[row.status];
    if (!status) continue;
    const { count } = await prisma.messageTemplate.updateMany({
      where: { restaurantId, name: row.name, language: row.language },
      data: {
        status,
        providerId: row.id,
        rejectedReason:
          status === 'REJECTED' && row.rejected_reason !== 'NONE'
            ? (row.rejected_reason ?? null)
            : null,
      },
    });
    updated += count;
  }
  return { ok: true, error: null, updated };
}

// ───────────────────────── Sending ─────────────────────────

export interface SendInput {
  restaurantId: string;
  kind: TemplateKind;
  /** Campaigns name their template; everything else uses the one for its kind. */
  templateId?: string;
  phone: string;
  values: Partial<Record<string, string>>;
  guestId?: string | null;
  reservationId?: string | null;
  campaignId?: string | null;
}

/**
 * Sends one template message and logs it. Never throws for a guest-side reason: a message that
 * cannot go out is logged SKIPPED (not connected, template not approved, guest said stop) or
 * FAILED (WhatsApp refused or did not answer), with the reason.
 */
export async function sendMessage(input: SendInput) {
  const { restaurantId } = input;
  await ensureTemplates(restaurantId);
  const template = input.templateId
    ? await prisma.messageTemplate.findFirst({ where: { id: input.templateId, restaurantId } })
    : await prisma.messageTemplate
        .findMany({ where: { restaurantId, kind: input.kind }, orderBy: { createdAt: 'asc' } })
        // An owner may keep a second version of a template: the approved one is used.
        .then((ts) => ts.find((t) => t.status === 'APPROVED') ?? ts[0] ?? null);
  const guest = input.guestId
    ? await prisma.guest.findFirst({
        where: { id: input.guestId, restaurantId },
        select: { marketingOptOut: true },
      })
    : null;

  const to = whatsappNumber(input.phone);
  const conn = await connection(restaurantId);
  const access = await accessFor(restaurantId);
  const skip: string | null = !access.canOrder
    ? 'The Dine Central plan has ended'
    : !access.features.includes('whatsapp')
      ? 'WhatsApp messages are not in the plan'
      : !template
        ? 'There is no template for this message'
        : !to
          ? 'The phone number cannot get WhatsApp messages'
          : guest?.marketingOptOut && MARKETING_KINDS.includes(input.kind)
            ? 'The guest asked not to get offers'
            : !conn
              ? 'WhatsApp is not connected'
              : template.status !== 'APPROVED'
                ? `The template "${template.name}" is not approved by WhatsApp yet`
                : null;

  const log = await prisma.messageLog.create({
    data: {
      restaurantId,
      kind: input.kind,
      templateId: template?.id ?? null,
      guestId: input.guestId ?? null,
      reservationId: input.reservationId ?? null,
      campaignId: input.campaignId ?? null,
      phone: input.phone,
      body: template ? fillTemplate(template.body, input.values) : '',
      status: skip ? 'SKIPPED' : 'QUEUED',
      error: skip,
    },
  });
  if (skip || !template || !conn || !to) return log;

  const r = await graph(conn.token, 'POST', `${conn.account.phoneNumberId}/messages`, {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: {
      name: template.name,
      language: { code: template.language },
      components: [
        {
          type: 'body',
          parameters: templateVariables(template.body).map((v) => ({
            type: 'text',
            text: input.values[v] || '-',
          })),
        },
      ],
    },
  });
  const wamid = (r.body.messages as { id?: string }[] | undefined)?.[0]?.id ?? null;
  const status: MessageStatus = r.ok ? 'SENT' : 'FAILED';
  return prisma.messageLog.update({
    where: { id: log.id },
    data: { status, providerId: wamid, error: r.error, sentAt: r.ok ? new Date() : null },
  });
}

// ───────────────────────── What goes in the blanks ─────────────────────────

export async function restaurantValues(restaurantId: string) {
  const r = await prisma.restaurant.findUniqueOrThrow({
    where: { id: restaurantId },
    select: { name: true, slug: true, settings: { select: { timezone: true } } },
  });
  return { name: r.name, slug: r.slug, timeZone: r.settings?.timezone ?? 'Asia/Karachi' };
}

export function bookingValues(
  b: { guestName: string; partySize: number; startsAt: Date; code: number },
  r: { name: string; timeZone: string },
) {
  return {
    name: b.guestName.split(' ')[0] || b.guestName,
    restaurant: r.name,
    party: String(b.partySize),
    date: new Intl.DateTimeFormat('en-GB', {
      timeZone: r.timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }).format(b.startsAt),
    time: clockText(b.startsAt, r.timeZone),
    code: `R-${String(b.code).padStart(4, '0')}`,
  };
}

/**
 * The confirmation for a new booking (Day 33 done-when: sent within 10 seconds). Walk-ins are
 * standing at the door and get nothing; bookings without a number cannot get it.
 */
export async function sendBookingConfirmation(restaurantId: string, reservationId: string) {
  const b = await prisma.reservation.findFirst({ where: { id: reservationId, restaurantId } });
  if (!b || !b.guestPhone || b.source === 'WALK_IN') return null;
  const r = await restaurantValues(restaurantId);
  return sendMessage({
    restaurantId,
    kind: 'BOOKING_CONFIRMATION',
    phone: b.guestPhone,
    values: bookingValues(b, r),
    guestId: b.guestId,
    reservationId: b.id,
  });
}

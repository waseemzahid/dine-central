import {
  SEGMENT_LABEL,
  SEGMENTS,
  TEMPLATE_KIND_LABEL,
  TIER_LABEL,
  TIERS,
  fillTemplate,
  type Segment,
  type TemplateKind,
  type Tier,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from '../components/icons';
import { Card, Failed, PageHead, Tabs, Tile } from '../components/page';
import { Field, Modal, Toggle, btn, inputCls } from '../components/ui';
import { api, del, patch, post } from '../lib/api';
import { useSession } from '../lib/session';
import { tr, dateLocale } from '../lib/i18n';

interface Connection {
  connected: boolean;
  phoneNumberId: string | null;
  wabaId: string | null;
  displayPhone: string | null;
  hasAppSecret: boolean;
  webhookUrl: string;
  verifyToken: string | null;
  check?: { ok: boolean; error: string | null };
}
interface Template {
  id: string;
  kind: TemplateKind;
  name: string;
  language: string;
  category: 'UTILITY' | 'MARKETING';
  body: string;
  status: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAUSED';
  rejectedReason: string | null;
  builtIn: boolean;
}
interface Automations {
  remind24h: boolean;
  remind2h: boolean;
  feedbackEnabled: boolean;
  feedbackDelayMin: number;
  birthdayEnabled: boolean;
  winBackEnabled: boolean;
}
interface Campaign {
  id: string;
  name: string;
  segment: Segment;
  tier: Tier | null;
  template: string;
  scheduledAt: string;
  status: 'SCHEDULED' | 'SENDING' | 'SENT' | 'CANCELLED';
  audience: number;
  sent: number;
  failed: number;
  skipped: number;
  createdBy: string;
}
interface Message {
  id: string;
  kind: TemplateKind;
  phone: string;
  guest: string | null;
  body: string;
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED';
  error: string | null;
  createdAt: string;
}

const STATUS_STYLE: Record<string, string> = {
  APPROVED: 'bg-emerald-50 text-emerald-800',
  SENT: 'bg-sky-50 text-sky-800',
  DELIVERED: 'bg-emerald-50 text-emerald-800',
  READ: 'bg-emerald-100 text-emerald-900',
  PENDING: 'bg-amber-50 text-amber-800',
  QUEUED: 'bg-amber-50 text-amber-800',
  SCHEDULED: 'bg-amber-50 text-amber-800',
  SENDING: 'bg-sky-50 text-sky-800',
  DRAFT: 'bg-stone-100 text-stone-600',
  SKIPPED: 'bg-stone-100 text-stone-600',
  CANCELLED: 'bg-stone-100 text-stone-600',
  REJECTED: 'bg-red-50 text-red-700',
  FAILED: 'bg-red-50 text-red-700',
  PAUSED: 'bg-red-50 text-red-700',
};
const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Not submitted',
  PENDING: 'Waiting for WhatsApp',
};

function Status({ s }: { s: string }) {
  return (
    <span
      className={`rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${STATUS_STYLE[s] ?? 'bg-stone-100'}`}
    >
      {STATUS_LABEL[s] ?? s.charAt(0) + s.slice(1).toLowerCase()}
    </span>
  );
}

const when = (d: string) =>
  new Date(d).toLocaleString(dateLocale, {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

/**
 * Marketing (Days 33-34): the restaurant's WhatsApp number, message templates and their approval,
 * automatic messages, campaigns, every message sent, and what guests said after their meal.
 */
export function MarketingPage() {
  const [tab, setTab] = useState<
    'whatsapp' | 'templates' | 'auto' | 'campaigns' | 'log' | 'feedback'
  >('whatsapp');
  const conn = useQuery({
    queryKey: ['wa-connection'],
    queryFn: () => api<Connection>('/marketing/whatsapp'),
  });
  return (
    <div>
      <PageHead kicker={tr('Marketing')} title={tr('WhatsApp messages and campaigns')}>
        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            ['whatsapp', 'WhatsApp number'],
            ['templates', 'Templates'],
            ['auto', 'Automatic messages'],
            ['campaigns', 'Campaigns'],
            ['log', 'Message log'],
            ['feedback', 'Feedback'],
          ]}
        />
      </PageHead>
      {conn.data && !conn.data.connected && tab !== 'whatsapp' && (
        <p className="mt-5 rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {tr('WhatsApp is not connected yet: messages are written to the log as')}{' '}
          <b>{tr('skipped')}</b> {tr('until it is.')}{' '}
          <button className="font-bold underline" onClick={() => setTab('whatsapp')}>
            {tr('Connect it')}
          </button>
        </p>
      )}
      <div className="mt-6">
        {tab === 'whatsapp' && <ConnectionCard conn={conn.data} error={conn.error} />}
        {tab === 'templates' && <Templates />}
        {tab === 'auto' && <AutomationsCard />}
        {tab === 'campaigns' && <Campaigns />}
        {tab === 'log' && <Log />}
        {tab === 'feedback' && <FeedbackCard />}
      </div>
    </div>
  );
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <span className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-lg bg-sand px-2.5 py-1.5 text-sm">
        {text}
      </code>
      <button
        type="button"
        className={btn.ghost}
        onClick={() => void navigator.clipboard.writeText(text).then(() => setDone(true))}
      >
        {done ? tr('Copied') : tr('Copy')}
      </button>
    </span>
  );
}

function ConnectionCard({ conn, error }: { conn?: Connection; error: unknown }) {
  const qc = useQueryClient();
  const isOwner = useSession((s) => s.session?.user.role) === 'OWNER';
  const [form, setForm] = useState({
    phoneNumberId: '',
    wabaId: '',
    accessToken: '',
    appSecret: '',
    displayPhone: '',
  });
  const [result, setResult] = useState<Connection['check'] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (conn?.connected)
      setForm((f) => ({
        ...f,
        phoneNumberId: conn.phoneNumberId ?? '',
        wabaId: conn.wabaId ?? '',
        displayPhone: conn.displayPhone ?? '',
      }));
  }, [conn]);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  async function save(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await api<Connection>('/marketing/whatsapp', {
        method: 'PUT',
        body: JSON.stringify({
          phoneNumberId: form.phoneNumberId,
          wabaId: form.wabaId,
          displayPhone: form.displayPhone || null,
          ...(form.accessToken && { accessToken: form.accessToken }),
          ...(form.appSecret && { appSecret: form.appSecret }),
        }),
      });
      setResult(r.check ?? null);
      setForm((f) => ({ ...f, accessToken: '', appSecret: '' }));
      await qc.invalidateQueries({ queryKey: ['wa-connection'] });
      await qc.invalidateQueries({ queryKey: ['wa-templates'] });
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  }
  async function disconnect() {
    if (!confirm(tr('Disconnect WhatsApp? Messages stop until it is connected again.'))) return;
    await del('/marketing/whatsapp');
    await qc.invalidateQueries({ queryKey: ['wa-connection'] });
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
      <Card
        title={
          conn?.connected
            ? tr('Connected{0}', [conn.displayPhone ? `: ${conn.displayPhone}` : ''])
            : tr('Connect your WhatsApp Business number')
        }
        note={tr(
          "Uses Meta's WhatsApp Cloud API with your own number. Your access token is stored encrypted and never shown again.",
        )}
      >
        <Failed error={error} />
        <form onSubmit={save}>
          <fieldset disabled={!isOwner || busy} className="grid gap-4 sm:grid-cols-2">
            <Field label={tr('Phone number ID')}>
              <input
                className={inputCls}
                value={form.phoneNumberId}
                onChange={set('phoneNumberId')}
                inputMode="numeric"
                required
              />
            </Field>
            <Field label={tr('WhatsApp Business account ID')}>
              <input
                className={inputCls}
                value={form.wabaId}
                onChange={set('wabaId')}
                inputMode="numeric"
                required
              />
            </Field>
            <Field
              label={tr('Access token')}
              hint={
                conn?.connected
                  ? tr('Leave empty to keep the saved one')
                  : tr('Permanent system user token')
              }
            >
              <input
                className={inputCls}
                type="password"
                value={form.accessToken}
                onChange={set('accessToken')}
                autoComplete="off"
                required={!conn?.connected}
              />
            </Field>
            <Field
              label={tr('App secret')}
              hint={conn?.hasAppSecret ? tr('Saved') : tr('Optional')}
            >
              <input
                className={inputCls}
                type="password"
                value={form.appSecret}
                onChange={set('appSecret')}
                autoComplete="off"
              />
            </Field>
            <Field label={tr('Number shown to guests')} hint={tr('Optional')}>
              <input
                className={inputCls}
                value={form.displayPhone}
                onChange={set('displayPhone')}
                placeholder="+44 7700 900123"
              />
            </Field>
          </fieldset>
          {isOwner ? (
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button className={btn.primary} disabled={busy}>
                {conn?.connected ? tr('Save') : tr('Connect')}
              </button>
              {conn?.connected && (
                <button type="button" className={btn.ghost} onClick={disconnect}>
                  {tr('Disconnect')}
                </button>
              )}
              {result && (
                <span
                  className={`text-sm font-semibold ${result.ok ? 'text-emerald-700' : 'text-red-600'}`}
                >
                  {result.ok
                    ? tr('WhatsApp answered: the details work.')
                    : tr('WhatsApp said: {0}', [result.error])}
                </span>
              )}
            </div>
          ) : (
            <p className="mt-4 text-sm text-muted">
              {tr('Only the owner can change the connection.')}
            </p>
          )}
          <Failed error={err} />
        </form>
      </Card>
      <Card
        title={tr('Delivery receipts and STOP replies')}
        note={tr(
          'Paste these into Meta: WhatsApp → Configuration → Webhook. Subscribe to “messages”.',
        )}
      >
        <div className="space-y-3">
          <Field label={tr('Callback URL')}>
            <Copy text={conn?.webhookUrl ?? ''} />
          </Field>
          <Field label={tr('Verify token')}>
            {conn?.verifyToken ? (
              <Copy text={conn.verifyToken} />
            ) : (
              <p className="text-sm text-muted">{tr('Shown once connected.')}</p>
            )}
          </Field>
        </div>
        <ol className="mt-5 list-decimal space-y-2 ps-5 text-sm text-muted">
          <li>
            {tr(
              'In Meta Business, add your number to WhatsApp and create a permanent system user token with',
            )}{' '}
            <i>{tr('whatsapp_business_messaging')}</i> {tr('and')}{' '}
            <i>{tr('whatsapp_business_management')}</i>.
          </li>
          <li>
            {tr(
              'Connect here, then submit the templates on the next tab. Meta usually approves them within minutes.',
            )}
          </li>
          <li>
            {tr('Guests who reply')} <b>{tr('STOP')}</b>{' '}
            {tr('get no more offers. Booking messages still reach them.')}
          </li>
        </ol>
      </Card>
    </div>
  );
}

function Templates() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['wa-templates'],
    queryFn: () =>
      api<{ templates: Template[]; placeholders: Record<string, string> }>('/marketing/templates'),
  });
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const [testing, setTesting] = useState<Template | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['wa-templates'] });

  async function run(id: string, fn: () => Promise<unknown>) {
    setError(null);
    setBusy(id);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }
  const samples = list.data?.placeholders ?? {};
  return (
    <Card
      title={tr('Message templates')}
      note={tr(
        'WhatsApp only lets a business start a chat with a template it has approved. Words in braces, like {name}, are filled in for each guest.',
      )}
      action={
        <span className="flex gap-2">
          <button
            className={btn.secondary}
            disabled={!!busy}
            onClick={() => run('sync', () => post('/marketing/templates/sync', {}))}
          >
            {tr('Check approvals')}
          </button>
          <button className={btn.primary} onClick={() => setEditing('new')}>
            <Icon name="plus" size={18} /> {tr('New template')}
          </button>
        </span>
      }
    >
      <Failed error={list.error ?? error} />
      <ul className="grid gap-3 lg:grid-cols-2">
        {list.data?.templates.map((t) => (
          <li key={t.id} className="flex flex-col rounded-2xl border border-line p-4">
            <div className="flex flex-wrap items-center gap-2">
              <b>{tr(TEMPLATE_KIND_LABEL[t.kind])}</b>
              <code className="text-xs text-muted">{t.name}</code>
              <span className="ms-auto">
                <Status s={t.status} />
              </span>
            </div>
            <p className="mt-2 flex-1 rounded-xl bg-[#e7f8dc] px-3 py-2 text-sm leading-relaxed text-[#1f2c1a]">
              {fillTemplate(t.body, samples)}
            </p>
            {t.rejectedReason && (
              <p className="mt-2 text-sm text-red-700">
                {tr('Rejected:')} {t.rejectedReason}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {(t.status === 'DRAFT' || t.status === 'REJECTED') && (
                <>
                  <button
                    className={btn.primary}
                    disabled={busy === t.id}
                    onClick={() => run(t.id, () => post(`/marketing/templates/${t.id}/submit`, {}))}
                  >
                    {tr('Submit for approval')}
                  </button>
                  <button className={btn.ghost} onClick={() => setEditing(t)}>
                    {tr('Edit words')}
                  </button>
                </>
              )}
              {t.status === 'APPROVED' && (
                <button className={btn.ghost} onClick={() => setTesting(t)}>
                  <Icon name="send" size={16} /> {tr('Send a test')}
                </button>
              )}
              {!t.builtIn && t.kind === 'CUSTOM' && (
                <button
                  className={`${btn.ghost} ms-auto`}
                  onClick={() =>
                    confirm(tr('Delete {0}?', [t.name])) &&
                    run(t.id, () => del(`/marketing/templates/${t.id}`))
                  }
                >
                  <Icon name="trash" size={16} />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {editing && (
        <TemplateForm
          template={editing === 'new' ? null : editing}
          samples={samples}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      )}
      {testing && <TestSend template={testing} onClose={() => setTesting(null)} />}
    </Card>
  );
}

function TemplateForm(props: {
  template: Template | null;
  samples: Record<string, string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = props.template;
  const [name, setName] = useState(t?.name ?? '');
  const [body, setBody] = useState(t?.body ?? 'Hi {name}, ');
  const [category, setCategory] = useState<'MARKETING' | 'UTILITY'>(t?.category ?? 'MARKETING');
  const [error, setError] = useState<unknown>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      if (t) await patch(`/marketing/templates/${t.id}`, { body, category });
      else await post('/marketing/templates', { name, body, category, language: 'en' });
      props.onSaved();
      props.onClose();
    } catch (err) {
      setError(err);
    }
  }
  return (
    <Modal
      title={t ? tr('Edit {0}', [t.name]) : tr('New template')}
      subtitle={tr('After saving, submit it to WhatsApp for approval.')}
      onClose={props.onClose}
      footer={
        <button form="tpl" className={btn.primary}>
          {tr('Save')}
        </button>
      }
    >
      <form id="tpl" onSubmit={save} className="space-y-4">
        {!t && (
          <Field label={tr('Name')} hint={tr('small letters, numbers and _')}>
            <input
              className={inputCls}
              value={name}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))}
              placeholder={tr('eid_offer')}
              required
            />
          </Field>
        )}
        <Field label={tr('Message')}>
          <textarea
            className={`${inputCls} min-h-32`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            required
          />
        </Field>
        <p className="flex flex-wrap gap-1.5 text-xs">
          {Object.keys(props.samples).map((k) => (
            <button
              type="button"
              key={k}
              onClick={() => setBody((b) => `${b}{${k}}`)}
              className="rounded-full bg-sand px-2.5 py-1 font-semibold hover:bg-brand-100"
            >
              {`{${k}}`}
            </button>
          ))}
        </p>
        <Field label={tr('Kind')}>
          <select
            className={inputCls}
            value={category}
            onChange={(e) => setCategory(e.target.value as 'MARKETING')}
          >
            <option value="MARKETING">{tr('Offer or news (marketing)')}</option>
            <option value="UTILITY">{tr('About a booking or order (utility)')}</option>
          </select>
        </Field>
        <div>
          <p className="mb-1 text-sm font-semibold text-stone-700">{tr('Preview')}</p>
          <p className="rounded-xl bg-[#e7f8dc] px-3 py-2 text-sm">
            {fillTemplate(body, props.samples)}
          </p>
        </div>
        <Failed error={error} />
      </form>
    </Modal>
  );
}

function TestSend({ template, onClose }: { template: Template; onClose: () => void }) {
  const [phone, setPhone] = useState('');
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  async function send(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await post<{ status: string; error: string | null }>(
        `/marketing/templates/${template.id}/test`,
        { phone },
      );
      setResult(r.status === 'SENT' ? 'Sent. Check the phone.' : `Not sent: ${r.error}`);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <Modal
      title={tr('Test {0}', [template.name])}
      subtitle={tr('Sent with sample words.')}
      onClose={onClose}
      footer={
        <button form="test" className={btn.primary}>
          {tr('Send')}
        </button>
      }
    >
      <form id="test" onSubmit={send} className="space-y-3">
        <Field label={tr('Your phone number')}>
          <input
            className={inputCls}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            inputMode="tel"
            required
          />
        </Field>
        {result && <p className="rounded-xl bg-sand px-3 py-2 text-sm">{result}</p>}
        <Failed error={error} />
      </form>
    </Modal>
  );
}

function AutomationsCard() {
  const qc = useQueryClient();
  const a = useQuery({
    queryKey: ['wa-auto'],
    queryFn: () => api<Automations>('/marketing/automations'),
  });
  const [error, setError] = useState<unknown>(null);
  async function change(data: Partial<Automations>) {
    setError(null);
    try {
      qc.setQueryData(['wa-auto'], await patch<Automations>('/marketing/automations', data));
    } catch (e) {
      setError(e);
    }
  }
  const row = (key: keyof Automations, title: string, note: string, extra?: ReactNode) => (
    <li className="flex items-center gap-4 py-4">
      <span className="min-w-0 flex-1">
        <b className="block">{title}</b>
        <span className="text-sm text-muted">{note}</span>
        {extra}
      </span>
      <Toggle
        checked={!!a.data?.[key]}
        onChange={(v) => change({ [key]: v })}
        label={title}
        disabled={!a.data}
      />
    </li>
  );
  return (
    <Card
      title={tr('Automatic messages')}
      note={tr(
        'Sent by themselves at the right time. Every one is checked again just before it goes: a cancelled or moved booking gets no reminder.',
      )}
    >
      <Failed error={a.error ?? error} />
      <ul className="divide-y divide-line">
        {row('remind24h', 'Reminder a day before', '24 hours before the booking.')}
        {row(
          'remind2h',
          'Reminder 2 hours before',
          'Not sent if the booking is less than 30 minutes away.',
        )}
        {row(
          'feedbackEnabled',
          'Feedback after the meal',
          'A one-tap rating link after the bill is paid.',
          a.data && (
            <label className="mt-2 flex items-center gap-2 text-sm">
              {tr('Send it')}
              <select
                className="rounded-lg border border-line px-2 py-1"
                value={a.data.feedbackDelayMin}
                onChange={(e) => change({ feedbackDelayMin: Number(e.target.value) })}
              >
                {[30, 60, 90, 120, 180, 24 * 60].map((m) => (
                  <option key={m} value={m}>
                    {m < 60
                      ? tr('{0} minutes', [m])
                      : m === 1440
                        ? tr('the next day')
                        : tr('{0} hours', [m / 60])}
                  </option>
                ))}
              </select>
              {tr('after paying')}
            </label>
          ),
        )}
        {row(
          'birthdayEnabled',
          'Birthday offer',
          'In the morning on the guest’s birthday, once a year.',
        )}
        {row(
          'winBackEnabled',
          'We miss you',
          'Once, when a guest has not been back for 45 days. Mentions their points.',
        )}
      </ul>
      <p className="mt-2 text-sm text-muted">
        {tr('Offers never go to guests who replied STOP or said no on their loyalty card.')}
      </p>
    </Card>
  );
}

function Campaigns() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['wa-campaigns'],
    queryFn: () => api<Campaign[]>('/marketing/campaigns'),
    refetchInterval: 15_000,
  });
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card
      title={tr('Campaigns')}
      note={tr('One message to a group of guests, now or later.')}
      action={
        <button className={btn.primary} onClick={() => setOpen(true)}>
          <Icon name="plus" size={18} /> {tr('New campaign')}
        </button>
      }
    >
      <Failed error={list.error ?? error} />
      {list.data?.length === 0 && (
        <p className="py-8 text-center text-muted">{tr('No campaigns yet.')}</p>
      )}
      <ul className="divide-y divide-line">
        {list.data?.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <span className="min-w-0 flex-1">
              <b className="block text-base">{c.name}</b>
              <span className="text-muted">
                {c.segment === 'TIER' && c.tier
                  ? tr('{0} members', [TIER_LABEL[c.tier]])
                  : SEGMENT_LABEL[c.segment]}{' '}
                · {c.template} · {when(c.scheduledAt)} {tr('· by')} {c.createdBy}
              </span>
            </span>
            <span className="num text-muted">
              {c.sent}/{c.audience} {tr('sent')}
              {c.failed ? tr(' · {0} failed', [c.failed]) : ''}
              {c.skipped ? tr(' · {0} skipped', [c.skipped]) : ''}
            </span>
            <Status s={c.status} />
            {(c.status === 'SCHEDULED' || c.status === 'SENDING') && (
              <button
                className={btn.ghost}
                onClick={async () => {
                  try {
                    await post(`/marketing/campaigns/${c.id}/cancel`, {});
                    await qc.invalidateQueries({ queryKey: ['wa-campaigns'] });
                  } catch (e) {
                    setError(e);
                  }
                }}
              >
                {tr('Stop')}
              </button>
            )}
          </li>
        ))}
      </ul>
      {open && (
        <CampaignForm
          onClose={() => setOpen(false)}
          onSaved={() => qc.invalidateQueries({ queryKey: ['wa-campaigns'] })}
        />
      )}
    </Card>
  );
}

function CampaignForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const templates = useQuery({
    queryKey: ['wa-templates'],
    queryFn: () =>
      api<{ templates: Template[]; placeholders: Record<string, string> }>('/marketing/templates'),
  });
  const usable = (templates.data?.templates ?? []).filter(
    (t) => t.category === 'MARKETING' && t.status === 'APPROVED' && t.kind === 'CUSTOM',
  );
  const [name, setName] = useState('');
  const [segment, setSegment] = useState<Segment>('MEMBERS');
  const [tier, setTier] = useState<Tier>('GOLD');
  const [templateId, setTemplateId] = useState('');
  const [later, setLater] = useState('');
  const [error, setError] = useState<unknown>(null);
  const count = useQuery({
    queryKey: ['wa-audience', segment, tier],
    queryFn: () =>
      api<{ count: number }>(
        `/marketing/audience?segment=${segment}${segment === 'TIER' ? `&tier=${tier}` : ''}`,
      ),
  });
  useEffect(() => {
    if (!templateId && usable[0]) setTemplateId(usable[0].id);
  }, [usable, templateId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await post('/marketing/campaigns', {
        name,
        segment,
        tier: segment === 'TIER' ? tier : null,
        templateId,
        scheduledAt: later ? new Date(later).toISOString() : null,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err);
    }
  }
  const chosen = usable.find((t) => t.id === templateId);
  return (
    <Modal
      title={tr('New campaign')}
      onClose={onClose}
      footer={
        <button form="cmp" className={btn.primary} disabled={!templateId}>
          {later ? tr('Schedule') : tr('Send now')}
        </button>
      }
    >
      <form id="cmp" onSubmit={save} className="space-y-4">
        <Field label={tr('Name')}>
          <input
            className={inputCls}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tr('Weekend BBQ night')}
            required
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tr('Who')}>
            <select
              className={inputCls}
              value={segment}
              onChange={(e) => setSegment(e.target.value as Segment)}
            >
              {SEGMENTS.map((s) => (
                <option key={s} value={s}>
                  {tr(SEGMENT_LABEL[s])}
                </option>
              ))}
            </select>
          </Field>
          {segment === 'TIER' && (
            <Field label={tr('Tier')}>
              <select
                className={inputCls}
                value={tier}
                onChange={(e) => setTier(e.target.value as Tier)}
              >
                {TIERS.map((t) => (
                  <option key={t} value={t}>
                    {tr(TIER_LABEL[t])}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <p className="rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-700">
          {tr('Reaches')} <b className="num">{count.data?.count ?? '…'}</b>{' '}
          {tr('guests (anyone who said STOP is left out).')}
        </p>
        <Field label={tr('Message')}>
          {usable.length === 0 ? (
            <p className="text-sm text-muted">
              {tr(
                'No approved campaign template yet. Make one on the Templates tab and submit it.',
              )}
            </p>
          ) : (
            <select
              className={inputCls}
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
            >
              {usable.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {chosen && (
          <p className="rounded-xl bg-[#e7f8dc] px-3 py-2 text-sm">
            {fillTemplate(chosen.body, templates.data?.placeholders ?? {})}
          </p>
        )}
        <Field label={tr('When')} hint={tr('Empty: now')}>
          <input
            className={inputCls}
            type="datetime-local"
            value={later}
            onChange={(e) => setLater(e.target.value)}
          />
        </Field>
        <Failed error={error} />
      </form>
    </Modal>
  );
}

function Log() {
  const [status, setStatus] = useState('');
  const log = useQuery({
    queryKey: ['wa-log', status],
    queryFn: () =>
      api<{ messages: Message[]; upcoming: { id: string; kind: TemplateKind; runAt: string }[] }>(
        `/marketing/messages${status ? `?status=${status}` : ''}`,
      ),
    refetchInterval: 15_000,
  });
  const m = log.data?.messages ?? [];
  const count = (s: string[]) => m.filter((x) => s.includes(x.status)).length;
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Tile
          label={tr('Sent')}
          value={String(count(['SENT', 'DELIVERED', 'READ']))}
          sub="in the list below"
          dark
        />
        <Tile label={tr('Read')} value={String(count(['READ']))} />
        <Tile label={tr('Skipped')} value={String(count(['SKIPPED']))} />
        <Tile label={tr('Failed')} value={String(count(['FAILED']))} />
      </dl>
      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <Card
          title={tr('Message log')}
          note={tr('Every message, sent or not, with the reason.')}
          action={
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="rounded-full border border-line bg-white px-3 py-1.5 text-sm font-semibold text-ink"
              aria-label={tr('Status')}
            >
              <option value="">{tr('All')}</option>
              {['SENT', 'DELIVERED', 'READ', 'SKIPPED', 'FAILED'].map((s) => (
                <option key={s} value={s}>
                  {s.charAt(0) + s.slice(1).toLowerCase()}
                </option>
              ))}
            </select>
          }
        >
          <Failed error={log.error} />
          {m.length === 0 && (
            <p className="py-8 text-center text-muted">{tr('No messages yet.')}</p>
          )}
          <ul className="divide-y divide-line text-sm">
            {m.map((x) => (
              <li key={x.id} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <b>{TEMPLATE_KIND_LABEL[x.kind] ?? x.kind}</b>
                  <span className="num text-muted">
                    {x.guest ? `${x.guest} · ` : ''}
                    {x.phone}
                  </span>
                  <span className="ms-auto text-xs text-muted">{when(x.createdAt)}</span>
                  <Status s={x.status} />
                </div>
                <p className="mt-1 text-muted">{x.body}</p>
                {x.error && <p className="mt-1 text-xs font-semibold text-amber-800">{x.error}</p>}
              </li>
            ))}
          </ul>
        </Card>
        <Card title={tr('Coming up')} note={tr('Waiting for their time.')}>
          {log.data?.upcoming.length === 0 && (
            <p className="text-sm text-muted">{tr('Nothing waiting.')}</p>
          )}
          <ul className="divide-y divide-line text-sm">
            {log.data?.upcoming.map((u) => (
              <li key={u.id} className="flex justify-between gap-3 py-2.5">
                <span>{TEMPLATE_KIND_LABEL[u.kind] ?? u.kind}</span>
                <span className="text-muted">{when(u.runAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function FeedbackCard() {
  const f = useQuery({
    queryKey: ['wa-feedback'],
    queryFn: () =>
      api<{
        average: number | null;
        count: number;
        rows: {
          id: string;
          rating: number;
          comment: string | null;
          guest: string | null;
          phone: string | null;
          orderNo: number;
          answeredAt: string;
        }[];
      }>('/marketing/feedback'),
  });
  const stars = (n: number) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Tile
          label={tr('Average rating')}
          value={f.data?.average ? `${f.data.average.toFixed(1)} ★` : '—'}
          dark
        />
        <Tile label={tr('Answers')} value={String(f.data?.count ?? 0)} />
      </dl>
      <Card title={tr('What guests said')} note={tr('From the link in the after-meal message.')}>
        <Failed error={f.error} />
        {f.data?.rows.length === 0 && (
          <p className="py-8 text-center text-muted">{tr('No answers yet.')}</p>
        )}
        <ul className="divide-y divide-line">
          {f.data?.rows.map((r) => (
            <li key={r.id} className="py-3">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span
                  className={`text-lg ${r.rating >= 4 ? 'text-amber-500' : r.rating <= 2 ? 'text-red-500' : 'text-stone-500'}`}
                >
                  {stars(r.rating)}
                </span>
                <b>{r.guest ?? tr('Guest')}</b>
                <span className="num text-muted">
                  {r.phone} {tr('· order #')}
                  {r.orderNo}
                </span>
                <span className="ms-auto text-xs text-muted">{when(r.answeredAt)}</span>
              </div>
              {r.comment && <p className="mt-1 text-[15px]">{r.comment}</p>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

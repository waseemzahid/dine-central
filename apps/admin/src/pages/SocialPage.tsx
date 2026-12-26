import {
  CAPTION_MAX,
  SOCIAL_PLATFORMS,
  SOCIAL_PLATFORM_LABEL,
  SOCIAL_PLATFORM_URL,
  SOCIAL_STATUS_LABEL,
  type SocialPlatform,
  type SocialStatus,
} from '@dine/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { Icon } from '../components/icons';
import { Failed, PageHead, localToday } from '../components/page';
import { Field, Modal, btn, inputCls } from '../components/ui';
import { api, del, patch, post } from '../lib/api';
import { tr, dateLocale } from '../lib/i18n';

export interface SocialPost {
  id: string;
  platforms: SocialPlatform[];
  caption: string;
  imageUrl: string | null;
  menuItemId: string | null;
  scheduledAt: string;
  status: SocialStatus;
  postedAt: string | null;
}
interface Idea {
  id: string;
  name: string;
  imageUrl: string | null;
  captions: string[];
}

const DAY = 86_400_000;
const iso = (d: Date) => d.toLocaleDateString('en-CA');
/** Monday of the week a date falls in. */
function mondayOf(date: string) {
  const d = new Date(`${date}T12:00:00`);
  return iso(new Date(d.getTime() - ((d.getDay() + 6) % 7) * DAY));
}
const addDays = (date: string, n: number) =>
  iso(new Date(new Date(`${date}T12:00:00`).getTime() + n * DAY));
const time = (d: string) =>
  new Date(d).toLocaleTimeString(dateLocale, { hour: '2-digit', minute: '2-digit' });

const STATUS_CLS: Record<SocialStatus, string> = {
  DRAFT: 'bg-stone-100 text-stone-600',
  PLANNED: 'bg-amber-100 text-amber-800',
  POSTED: 'bg-emerald-100 text-emerald-800',
};

/** Social media planner (Popular and Premium): plan the week's posts, publish them by hand. */
export function SocialPage() {
  const [week, setWeek] = useState(() => mondayOf(localToday()));
  const [editing, setEditing] = useState<SocialPost | 'new' | null>(null);
  const [newDay, setNewDay] = useState<string | null>(null);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week]);
  const q = useQuery({
    queryKey: ['social', week],
    queryFn: () => api<SocialPost[]>(`/social?from=${days[0]}&to=${days[6]}`),
  });
  const today = localToday();
  const range = tr('{0} to {1}', [
    new Date(`${days[0]}T12:00:00`).toLocaleDateString(dateLocale, {
      day: 'numeric',
      month: 'short',
    }),
    new Date(`${days[6]}T12:00:00`).toLocaleDateString(dateLocale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }),
  ]);

  return (
    <div>
      <PageHead kicker={tr('Marketing')} title={tr('Social planner')}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-full border border-line bg-white">
            <button
              onClick={() => setWeek(addDays(week, -7))}
              aria-label={tr('Previous week')}
              className="rounded-full p-2.5 text-muted hover:text-ink"
            >
              <Icon name="chevronLeft" size={18} />
            </button>
            <span className="min-w-44 text-center text-sm font-semibold">{range}</span>
            <button
              onClick={() => setWeek(addDays(week, 7))}
              aria-label={tr('Next week')}
              className="rounded-full p-2.5 text-muted hover:text-ink"
            >
              <Icon name="chevronRight" size={18} />
            </button>
          </div>
          {week !== mondayOf(today) && (
            <button onClick={() => setWeek(mondayOf(today))} className={btn.ghost}>
              {tr('This week')}
            </button>
          )}
          <button
            onClick={() => {
              setNewDay(today >= days[0] && today <= days[6] ? today : days[0]);
              setEditing('new');
            }}
            className={btn.primary}
          >
            <Icon name="plus" size={18} />
            {tr('New post')}
          </button>
        </div>
      </PageHead>

      <p className="mt-2 max-w-2xl text-sm text-muted">
        {tr(
          'Plan your Instagram, Facebook and TikTok posts for the week. When a post is due, DineLume reminds you here: copy the caption, open the app and post it, then mark it as posted.',
        )}
      </p>

      <Due />
      <Failed error={q.error} />

      <div className="mt-6 grid gap-3 md:grid-cols-7">
        {days.map((d) => {
          const posts = (q.data ?? []).filter((p) => iso(new Date(p.scheduledAt)) === d);
          const date = new Date(`${d}T12:00:00`);
          return (
            <section
              key={d}
              className={`flex min-h-40 flex-col rounded-3xl border bg-white p-3 shadow-card ${d === today ? 'border-brand-500 ring-4 ring-brand-100' : 'border-line'}`}
            >
              <header className="flex items-baseline justify-between px-1">
                <span className="text-xs font-bold tracking-wide text-muted uppercase">
                  {date.toLocaleDateString(dateLocale, { weekday: 'short' })}
                </span>
                <span className="num text-lg font-extrabold">{date.getDate()}</span>
              </header>
              <div className="mt-2 flex flex-1 flex-col gap-2">
                {posts.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => setEditing(p)}
                    className="overflow-hidden rounded-2xl border border-line text-start hover:border-stone-300"
                  >
                    {p.imageUrl && (
                      <img src={p.imageUrl} alt="" className="aspect-square w-full object-cover" />
                    )}
                    <span className="block p-2">
                      <span className="flex items-center justify-between gap-1">
                        <b className="num text-xs">{time(p.scheduledAt)}</b>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${STATUS_CLS[p.status]}`}
                        >
                          {tr(SOCIAL_STATUS_LABEL[p.status])}
                        </span>
                      </span>
                      <span className="mt-1 line-clamp-2 block text-xs text-stone-600">
                        {p.caption}
                      </span>
                      <span className="mt-1 block text-[10px] font-semibold text-muted">
                        {p.platforms.map((x) => SOCIAL_PLATFORM_LABEL[x]).join(' · ')}
                      </span>
                    </span>
                  </button>
                ))}
                <button
                  onClick={() => {
                    setNewDay(d);
                    setEditing('new');
                  }}
                  className="mt-auto rounded-2xl border border-dashed border-line py-2 text-xs font-semibold text-muted hover:border-stone-300 hover:text-ink"
                >
                  {tr('+ Add')}
                </button>
              </div>
            </section>
          );
        })}
      </div>

      {editing && (
        <Editor
          post={editing === 'new' ? null : editing}
          day={newDay ?? today}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

/** Posts whose time has come: the reminder, with everything needed to publish by hand. */
export function Due({ compact = false }: { compact?: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['social', 'due'],
    queryFn: () => api<SocialPost[]>('/social/due'),
    refetchInterval: 5 * 60_000,
  });
  const [copied, setCopied] = useState<string | null>(null);
  if (!q.data?.length) return null;

  async function copy(p: SocialPost) {
    await navigator.clipboard.writeText(p.caption).catch(() => {});
    setCopied(p.id);
    setTimeout(() => setCopied(null), 2000);
  }
  async function posted(p: SocialPost) {
    await patch(`/social/${p.id}`, { status: 'POSTED' });
    await qc.invalidateQueries({ queryKey: ['social'] });
  }

  return (
    <section
      className={`rounded-[28px] border border-amber-200 bg-amber-50 ${compact ? 'p-4' : 'mt-6 p-5'}`}
    >
      <h2 className="flex items-center gap-2 font-bold text-amber-900">
        <Icon name="bell" size={18} />
        {q.data.length === 1 ? tr('A post is due') : tr('{0} posts are due', [q.data.length])}
      </h2>
      <ul className="mt-3 space-y-3">
        {q.data.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-white p-3">
            {p.imageUrl && (
              <img src={p.imageUrl} alt="" className="size-14 shrink-0 rounded-xl object-cover" />
            )}
            <span className="min-w-0 flex-1">
              <span className="line-clamp-2 block text-sm">{p.caption}</span>
              <span className="text-xs text-muted">
                {new Date(p.scheduledAt).toLocaleString(dateLocale, {
                  weekday: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}{' '}
                · {p.platforms.map((x) => SOCIAL_PLATFORM_LABEL[x]).join(', ')}
              </span>
            </span>
            <span className="flex flex-wrap gap-2">
              <button onClick={() => copy(p)} className={`${btn.secondary} px-3.5 py-1.5 text-sm`}>
                <Icon name={copied === p.id ? 'check' : 'note'} size={16} />
                {copied === p.id ? tr('Copied') : tr('Copy caption')}
              </button>
              {p.imageUrl && (
                <a
                  href={p.imageUrl}
                  download
                  target="_blank"
                  rel="noreferrer"
                  className={`${btn.secondary} px-3.5 py-1.5 text-sm`}
                >
                  <Icon name="download" size={16} />
                  {tr('Photo')}
                </a>
              )}
              {p.platforms.map((x) => (
                <a
                  key={x}
                  href={SOCIAL_PLATFORM_URL[x]}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => void navigator.clipboard.writeText(p.caption).catch(() => {})}
                  className={`${btn.secondary} px-3.5 py-1.5 text-sm`}
                >
                  <Icon name="external" size={16} />
                  {tr(SOCIAL_PLATFORM_LABEL[x])}
                </a>
              ))}
              <button onClick={() => posted(p)} className={`${btn.primary} px-3.5 py-1.5 text-sm`}>
                <Icon name="check" size={16} />
                {tr('Posted')}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Editor(props: { post: SocialPost | null; day: string; onClose: () => void }) {
  const qc = useQueryClient();
  const p = props.post;
  const [platforms, setPlatforms] = useState<SocialPlatform[]>(
    p?.platforms ?? ['INSTAGRAM', 'FACEBOOK'],
  );
  const [date, setDate] = useState(p ? iso(new Date(p.scheduledAt)) : props.day);
  const [at, setAt] = useState(p ? time(p.scheduledAt) : '12:00');
  const [caption, setCaption] = useState(p?.caption ?? '');
  const [imageUrl, setImageUrl] = useState<string | null>(p?.imageUrl ?? null);
  const [menuItemId, setMenuItemId] = useState<string | null>(p?.menuItemId ?? null);
  const [status, setStatus] = useState<SocialStatus>(p?.status ?? 'PLANNED');
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const file = useRef<HTMLInputElement>(null);
  const ideas = useQuery({
    queryKey: ['social', 'ideas'],
    queryFn: () => api<Idea[]>('/social/ideas'),
  });
  const dish = ideas.data?.find((d) => d.id === menuItemId);

  const toggle = (x: SocialPlatform) =>
    setPlatforms((s) => (s.includes(x) ? s.filter((y) => y !== x) : [...s, x]));

  async function upload(f: File) {
    setError(null);
    try {
      const r = await api<{ imageUrl: string }>('/social/photo', {
        method: 'POST',
        body: f,
        headers: { 'Content-Type': f.type },
      });
      setImageUrl(r.imageUrl);
      setMenuItemId(null);
    } catch (e) {
      setError(e);
    }
  }
  async function save() {
    setBusy(true);
    setError(null);
    const body = {
      platforms,
      caption,
      imageUrl,
      menuItemId,
      status,
      scheduledAt: new Date(`${date}T${at}:00`).toISOString(),
    };
    try {
      if (p) await patch(`/social/${p.id}`, body);
      else await post('/social', body);
      await qc.invalidateQueries({ queryKey: ['social'] });
      props.onClose();
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }
  async function remove() {
    if (!p || !confirm(tr('Delete this post?'))) return;
    await del(`/social/${p.id}`);
    await qc.invalidateQueries({ queryKey: ['social'] });
    props.onClose();
  }

  return (
    <Modal
      title={p ? tr('Edit post') : tr('New post')}
      subtitle={tr('DineLume reminds you when it is time to post.')}
      onClose={props.onClose}
      width="max-w-2xl"
      footer={
        <div className="flex items-center gap-3">
          {p && (
            <button onClick={remove} className={`${btn.ghost} text-red-700`}>
              <Icon name="trash" size={16} />
              {tr('Delete')}
            </button>
          )}
          <button
            onClick={save}
            disabled={busy || !caption.trim() || !platforms.length}
            className={`${btn.primary} ms-auto`}
          >
            {busy ? tr('Saving…') : tr('Save post')}
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <div>
          <p className="mb-1.5 text-sm font-semibold text-stone-700">{tr('Post on')}</p>
          <div className="flex flex-wrap gap-2">
            {SOCIAL_PLATFORMS.map((x) => (
              <button
                key={x}
                type="button"
                onClick={() => toggle(x)}
                aria-pressed={platforms.includes(x)}
                className={`rounded-full border px-4 py-2 text-sm font-semibold ${platforms.includes(x) ? 'border-ink bg-ink text-white' : 'border-line bg-white text-muted'}`}
              >
                {tr(SOCIAL_PLATFORM_LABEL[x])}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <Field label={tr('Day')}>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label={tr('Time')}>
            <input
              type="time"
              value={at}
              onChange={(e) => setAt(e.target.value)}
              className={inputCls}
            />
          </Field>
          <Field label={tr('Status')}>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as SocialStatus)}
              className={inputCls}
            >
              {(['DRAFT', 'PLANNED', 'POSTED'] as const).map((s) => (
                <option key={s} value={s}>
                  {tr(SOCIAL_STATUS_LABEL[s])}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div>
          <p className="mb-1.5 text-sm font-semibold text-stone-700">{tr('Photo')}</p>
          <div className="flex flex-wrap items-center gap-3">
            {imageUrl ? (
              <img src={imageUrl} alt="" className="size-24 rounded-2xl object-cover" />
            ) : (
              <span className="flex size-24 items-center justify-center rounded-2xl bg-sand text-muted">
                <Icon name="image" size={28} />
              </span>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setPicking(!picking)} className={btn.secondary}>
                {tr('Choose a dish')}
              </button>
              <button type="button" onClick={() => file.current?.click()} className={btn.secondary}>
                <Icon name="upload" size={16} />
                {tr('Upload')}
              </button>
              {imageUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setImageUrl(null);
                    setMenuItemId(null);
                  }}
                  className={btn.ghost}
                >
                  {tr('Remove')}
                </button>
              )}
              <input
                ref={file}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
              />
            </div>
          </div>
          {picking && (
            <div className="mt-3 grid max-h-64 grid-cols-4 gap-2 overflow-y-auto rounded-2xl border border-line p-2 sm:grid-cols-6">
              {(ideas.data ?? []).map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    setImageUrl(d.imageUrl);
                    setMenuItemId(d.id);
                    if (!caption.trim()) setCaption(d.captions[0] ?? '');
                    setPicking(false);
                  }}
                  className="text-start"
                  title={d.name}
                >
                  <img
                    src={d.imageUrl ?? ''}
                    alt=""
                    className="aspect-square w-full rounded-xl object-cover"
                  />
                  <span className="mt-1 line-clamp-1 block text-[11px] font-semibold">
                    {d.name}
                  </span>
                </button>
              ))}
              {ideas.data?.length === 0 && (
                <p className="col-span-full p-3 text-sm text-muted">
                  {tr(
                    'No dish photos yet. Add photos to your dishes under Menu, or upload one here.',
                  )}
                </p>
              )}
            </div>
          )}
        </div>

        <Field label={tr('Caption')} hint={`${caption.length} / ${CAPTION_MAX}`}>
          <textarea
            value={caption}
            onChange={(e) => setCaption(e.target.value.slice(0, CAPTION_MAX))}
            rows={6}
            className={inputCls}
            placeholder={tr('What would you like to say?')}
          />
        </Field>
        {dish && (
          <div>
            <p className="mb-1.5 text-sm font-semibold text-stone-700">
              {tr('Caption ideas for')} {dish.name}
            </p>
            <div className="space-y-2">
              {dish.captions.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setCaption(c)}
                  className="block w-full rounded-2xl border border-line p-3 text-start text-sm whitespace-pre-line hover:border-stone-300 hover:bg-cream"
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        )}
        <Failed error={error} />
      </div>
    </Modal>
  );
}

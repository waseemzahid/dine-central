import {
  AUDIT_LABEL,
  PASSWORD_ROLES,
  ROLES,
  addDays,
  minToTime,
  timeToMin,
  weekStart,
  type AuditAction,
  type Permission,
  type Role,
} from '@dine/shared';
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { Fragment, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Icon } from '../components/icons';
import {
  Card,
  Failed,
  PageHead,
  ROLE_LABEL,
  Tabs,
  dayText,
  hoursText,
  localToday,
  timeText,
} from '../components/page';
import { Field, Modal, Toggle, btn, initials, inputCls } from '../components/ui';
import { api, del, patch, post } from '../lib/api';
import { useCan } from '../lib/me';
import { useMoney } from '../lib/menuData';
import { useSession } from '../lib/session';
import { tr } from '../lib/i18n';

interface Person {
  id: string;
  name: string;
  role: Role;
  email: string | null;
  phone: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  lastLoginAt: string | null;
  hasPin: boolean;
  hasPassword: boolean;
}

const TABS: { id: string; label: string; needs: Permission }[] = [
  { id: 'team', label: tr('Team'), needs: 'staff.manage' },
  { id: 'roster', label: tr('Roster'), needs: 'staff.manage' },
  { id: 'attendance', label: tr('Attendance'), needs: 'staff.manage' },
  { id: 'activity', label: tr('Activity log'), needs: 'reports.view' },
  { id: 'permissions', label: tr('Permissions'), needs: 'staff.manage' },
];

const ROLE_TONE: Record<Role, string> = {
  OWNER: 'bg-espresso text-white',
  MANAGER: 'bg-brand-100 text-brand-700',
  CASHIER: 'bg-blue-50 text-blue-800',
  WAITER: 'bg-emerald-50 text-emerald-800',
  RIDER: 'bg-violet-50 text-violet-800',
  CHEF: 'bg-amber-50 text-amber-900',
};
const RolePill = ({ role }: { role: Role }) => (
  <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${ROLE_TONE[role]}`}>
    {tr(ROLE_LABEL[role])}
  </span>
);

const usePeople = () => useQuery({ queryKey: ['staff'], queryFn: () => api<Person[]>('/staff') });

/** Staff (Days 26-27): who works here, when, what they may do, and what they did. */
export function StaffPage() {
  const [params, setParams] = useSearchParams();
  const can = useCan();
  const tabs = TABS.filter((t) => can(t.needs));
  const tab = tabs.find((t) => t.id === params.get('tab'))?.id ?? tabs[0]?.id;
  return (
    <div>
      <PageHead kicker={tr('Staff')} title={tabs.find((t) => t.id === tab)?.label ?? tr('Staff')}>
        <Tabs
          tabs={tabs.map((t) => [t.id, t.label] as const)}
          value={tab ?? ''}
          onChange={(id) => setParams({ tab: id }, { replace: true })}
        />
      </PageHead>
      <div className="mt-6">
        {tab === 'team' && <Team />}
        {tab === 'roster' && <Roster />}
        {tab === 'attendance' && <Attendance />}
        {tab === 'activity' && <Activity />}
        {tab === 'permissions' && <Permissions />}
      </div>
    </div>
  );
}

// ───────────────────────── Team (Day 26) ─────────────────────────

function Team() {
  const q = usePeople();
  const me = useSession((s) => s.session?.user);
  const [edit, setEdit] = useState<Person | 'new' | null>(null);
  const people = q.data ?? [];
  const here = people.filter((p) => p.status === 'ACTIVE');
  const left = people.filter((p) => p.status === 'INACTIVE');
  const mayEdit = (p: Person) =>
    p.role === 'OWNER' ? p.id === me?.id : me?.role === 'OWNER' || p.role !== 'MANAGER';

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <p className="text-muted">
          {here.length} {tr('people work here')}
        </p>
        <button onClick={() => setEdit('new')} className={btn.primary}>
          <Icon name="plus" size={18} /> {tr('Add person')}
        </button>
      </div>
      <Failed error={q.error} />
      <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="team">
        {here.map((p) => (
          <PersonCard key={p.id} p={p} onEdit={mayEdit(p) ? () => setEdit(p) : undefined} />
        ))}
      </ul>
      {left.length > 0 && (
        <Card title={tr('Left')} note={tr('Kept so old bills and voids still show who it was')}>
          <ul className="divide-y divide-line text-sm">
            {left.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2.5">
                <b className="min-w-0 flex-1 truncate text-muted">{p.name}</b>
                <RolePill role={p.role} />
                {mayEdit(p) && (
                  <button
                    onClick={() => setEdit(p)}
                    className="min-h-10 px-2 font-semibold text-brand-600"
                  >
                    {tr('Open')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {edit && <PersonModal person={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PersonCard({ p, onEdit }: { p: Person; onEdit?: () => void }) {
  return (
    <li className="flex items-start gap-3.5 rounded-[24px] border border-line bg-white p-5 shadow-card">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-sand font-extrabold">
        {initials(p.name)}
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <p className="truncate text-base font-extrabold">{p.name}</p>
        <p className="mt-1">
          <RolePill role={p.role} />
        </p>
        <p className="num mt-2 truncate text-muted">
          {p.phone ? <a href={`tel:${p.phone}`}>{p.phone}</a> : tr('No phone')}
          {p.email && ` · ${p.email}`}
        </p>
        <p className="text-muted">
          {p.hasPassword
            ? PASSWORD_ROLES.includes(p.role)
              ? tr('Signs in with email and password')
              : tr('Signs in with PIN or email')
            : tr('Signs in with a PIN')}
          {p.lastLoginAt && tr(', last on {0}', [dayText(p.lastLoginAt.slice(0, 10))])}
        </p>
      </div>
      {onEdit && (
        <button
          onClick={onEdit}
          aria-label={tr('Edit {0}', [p.name])}
          className="-mt-1 -me-1 flex size-10 items-center justify-center rounded-full text-muted hover:bg-sand hover:text-ink"
        >
          <Icon name="pencil" size={18} />
        </button>
      )}
    </li>
  );
}

function PersonModal({ person: p, onClose }: { person: Person | null; onClose: () => void }) {
  const qc = useQueryClient();
  const owner = useSession((s) => s.session?.user.role === 'OWNER');
  const [f, setF] = useState({
    name: p?.name ?? '',
    role: p?.role ?? ('WAITER' as Role),
    phone: p?.phone ?? '',
    email: p?.email ?? '',
    pin: '',
    password: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const isOwner = p?.role === 'OWNER';
  const manager = f.role === 'MANAGER';
  const roles = ROLES.filter((r) => r !== 'OWNER' && (owner || r !== 'MANAGER'));
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });

  async function send(data: object) {
    setBusy(true);
    setError(null);
    try {
      if (p) await patch(`/staff/${p.id}`, data);
      else await post('/staff', data);
      await Promise.all(
        [['staff'], ['roster']].map((queryKey) => qc.invalidateQueries({ queryKey })),
      );
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  function save() {
    const name = f.name.trim();
    const phone = f.phone.trim();
    const email = f.email.trim();
    if (isOwner) return send({ name, phone: phone || null });
    return send({
      name,
      role: f.role,
      phone: p ? phone || null : phone || undefined,
      email: p ? email || null : email || undefined,
      ...(f.pin && { pin: f.pin }),
      ...(f.password && { password: f.password }),
    });
  }

  return (
    <Modal
      title={p ? p.name : tr('Add person')}
      subtitle={
        p && !isOwner ? tr('A new role, PIN or password signs them out everywhere') : undefined
      }
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={save}
            disabled={busy || f.name.trim().length < 2}
            className={btn.primary}
          >
            {p ? tr('Save') : tr('Add')}
          </button>
          {p && !isOwner && p.status === 'INACTIVE' && (
            <button
              onClick={() => send({ status: 'ACTIVE' })}
              disabled={busy}
              className={btn.secondary}
            >
              {tr('Works here again')}
            </button>
          )}
          {p && !isOwner && p.status === 'ACTIVE' && (
            <button
              onClick={() => (leaving ? send({ status: 'INACTIVE' }) : setLeaving(true))}
              disabled={busy}
              className="ms-auto min-h-10 px-2 font-semibold text-red-600"
            >
              {leaving
                ? tr('Yes, {0} has left', [p.name.split(' ')[0]])
                : tr('No longer works here')}
            </button>
          )}
        </div>
      }
    >
      <form
        className="grid gap-4 sm:grid-cols-2"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label={tr('Name')}>
          <input value={f.name} onChange={set('name')} autoFocus={!p} className={inputCls} />
        </Field>
        <Field label={tr('Phone')}>
          <input value={f.phone} onChange={set('phone')} type="tel" className={inputCls} />
        </Field>
        {!isOwner && (
          <>
            <div className="sm:col-span-2">
              <p className="mb-1.5 text-sm font-semibold text-stone-700">{tr('Role')}</p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={tr('Role')}>
                {roles.map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="radio"
                    aria-checked={f.role === r}
                    onClick={() => setF({ ...f, role: r })}
                    className={`min-h-10 rounded-full px-4 text-sm font-bold ${
                      f.role === r ? 'bg-ink text-white' : 'bg-sand text-muted'
                    }`}
                  >
                    {tr(ROLE_LABEL[r])}
                  </button>
                ))}
              </div>
            </div>
            <Field
              label={p?.hasPin ? tr('New PIN') : tr('PIN')}
              hint={manager ? tr('Only approves on the till') : tr('4 digits, to sign in')}
            >
              <input
                value={f.pin}
                onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '').slice(0, 4) })}
                inputMode="numeric"
                autoComplete="off"
                placeholder={p?.hasPin ? tr('Leave empty to keep it') : ''}
                className={`num ${inputCls}`}
              />
            </Field>
            <Field label={tr('Email')} hint={manager ? tr('To sign in here') : tr('Optional')}>
              <input value={f.email} onChange={set('email')} type="email" className={inputCls} />
            </Field>
            <Field
              label={p?.hasPassword ? tr('New password') : tr('Password')}
              hint={manager ? tr('At least 8 characters') : tr('Optional')}
            >
              <input
                value={f.password}
                onChange={set('password')}
                type="password"
                autoComplete="new-password"
                placeholder={p?.hasPassword ? tr('Leave empty to keep it') : ''}
                className={inputCls}
              />
            </Field>
          </>
        )}
        <button className="hidden" />
      </form>
      {leaving && (
        <p className="mt-4 text-sm text-muted">
          {tr(
            'They are signed out and clocked out, and their planned shifts after today are removed.',
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 text-sm font-semibold text-red-600">
          {error}
        </p>
      )}
    </Modal>
  );
}

// ───────────────────────── Roster (Day 26) ─────────────────────────

interface Shift {
  id: string;
  userId: string;
  date: string;
  startMin: number;
  endMin: number;
  note: string | null;
}
interface RosterWeek {
  from: string;
  people: { id: string; name: string; role: Role; phone: string | null }[];
  shifts: Shift[];
}
type Draft = {
  id?: string;
  userId: string;
  date: string;
  start: string;
  end: string;
  note: string;
};

const shiftText = (s: { startMin: number; endMin: number }) =>
  `${minToTime(s.startMin)} – ${minToTime(s.endMin)}`;

function Roster() {
  const qc = useQueryClient();
  const [week, setWeek] = useState(() => weekStart(localToday()));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['roster', week],
    queryFn: () => api<RosterWeek>(`/staff/roster?from=${week}`),
    placeholderData: keepPreviousData,
  });
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const today = localToday();
  const r = q.data;
  // New shifts start as the last one that was typed: a roster is mostly repetition.
  const [usual, setUsual] = useState({ start: '12:00', end: '20:00' });
  const go = (w: string) => {
    setMsg(null);
    setWeek(w);
  };

  async function copy() {
    setMsg(null);
    try {
      const { copied } = await post<{ copied: number }>('/staff/roster/copy', {
        from: addDays(week, -7),
        to: week,
      });
      setMsg(
        copied ? `${copied} shifts copied from the week before.` : 'Everyone is already planned.',
      );
      await qc.invalidateQueries({ queryKey: ['roster'] });
    } catch (e) {
      setMsg((e as Error).message);
    }
  }
  const open = (userId: string, date: string, s?: Shift) =>
    setDraft(
      s
        ? {
            id: s.id,
            userId,
            date,
            start: minToTime(s.startMin),
            end: minToTime(s.endMin),
            note: s.note ?? '',
          }
        : { userId, date, ...usual, note: '' },
    );
  const of = (userId: string, date: string) =>
    r?.shifts.filter((s) => s.userId === userId && s.date === date) ?? [];
  const round =
    'flex size-10 items-center justify-center rounded-full border border-line bg-white hover:bg-sand';
  const chip =
    'num block w-full rounded-xl bg-brand-100 px-2 py-1.5 text-center text-xs font-bold text-brand-700 hover:bg-brand-200';

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={() => go(addDays(week, -7))}
          aria-label={tr('Week before')}
          className={round}
        >
          <Icon name="chevronRight" size={18} className="rotate-180" />
        </button>
        <b className="num min-w-36 text-center">
          {dayText(week)} – {dayText(addDays(week, 6))}
        </b>
        <button
          onClick={() => go(addDays(week, 7))}
          aria-label={tr('Week after')}
          className={round}
        >
          <Icon name="chevronRight" size={18} />
        </button>
        {week !== weekStart(today) && (
          <button
            onClick={() => go(weekStart(today))}
            className="min-h-10 text-sm font-semibold text-brand-600"
          >
            {tr('This week')}
          </button>
        )}
        <button onClick={copy} className={`${btn.secondary} sm:ms-auto`}>
          {tr('Copy the week before')}
        </button>
      </div>
      {msg && (
        <p role="status" className="mt-3 text-sm font-semibold text-muted">
          {msg}
        </p>
      )}
      <Failed error={q.error} />

      {/* A grid where there is room; day by day on a phone. */}
      <div className="mt-5 hidden overflow-x-auto rounded-[28px] border border-line bg-white p-4 shadow-card md:block">
        <table className="w-full min-w-[820px] table-fixed text-sm" data-testid="roster">
          <thead>
            <tr>
              <th className="w-40" />
              {days.map((d) => (
                <th
                  key={d}
                  className={`num pb-3 font-semibold ${d === today ? 'text-brand-600' : 'text-muted'}`}
                >
                  {dayText(d, { weekday: 'short' })}
                </th>
              ))}
              <th className="w-20 pb-3 font-semibold text-muted">{tr('Planned')}</th>
            </tr>
          </thead>
          <tbody>
            {r?.people.map((p) => (
              <tr key={p.id} className="border-t border-line align-top">
                <td className="py-3 pe-2">
                  <b className="block truncate">{p.name}</b>
                  <span className="text-xs text-muted">{tr(ROLE_LABEL[p.role])}</span>
                </td>
                {days.map((d) => (
                  <td key={d} className="group space-y-1 px-1 py-2.5">
                    {of(p.id, d).map((s) => (
                      <button key={s.id} onClick={() => open(p.id, d, s)} className={chip}>
                        {shiftText(s)}
                        {s.note && <span className="block truncate font-normal">{s.note}</span>}
                      </button>
                    ))}
                    <button
                      onClick={() => open(p.id, d)}
                      aria-label={tr('Plan {0} on {1}', [p.name, dayText(d, { weekday: 'long' })])}
                      className={`flex w-full items-center justify-center rounded-xl border border-dashed border-line text-stone-400 hover:border-brand-400 hover:text-brand-600 ${
                        of(p.id, d).length
                          ? 'h-5 opacity-0 group-hover:opacity-100 focus:opacity-100'
                          : 'h-9'
                      }`}
                    >
                      <Icon name="plus" size={14} />
                    </button>
                  </td>
                ))}
                <td className="num py-4 text-center font-semibold">
                  {plannedHours(r.shifts.filter((s) => s.userId === p.id))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-5 space-y-4 md:hidden">
        {days.map((d) => {
          const shifts = r?.shifts.filter((s) => s.date === d) ?? [];
          return (
            <section key={d} className="rounded-[24px] border border-line bg-white p-4 shadow-card">
              <div className="flex items-center justify-between">
                <h2 className={`font-extrabold ${d === today ? 'text-brand-600' : ''}`}>
                  {dayText(d, { weekday: 'long' })}
                </h2>
                <button
                  onClick={() => r?.people[0] && open(r.people[0].id, d)}
                  aria-label={tr('Plan someone on {0}', [dayText(d, { weekday: 'long' })])}
                  className="flex size-10 items-center justify-center rounded-full bg-sand"
                >
                  <Icon name="plus" size={18} />
                </button>
              </div>
              {!shifts.length && <p className="text-sm text-muted">{tr('Nobody planned')}</p>}
              <ul className="divide-y divide-line">
                {shifts.map((s) => {
                  const p = r?.people.find((x) => x.id === s.userId);
                  return (
                    <li key={s.id}>
                      <button
                        onClick={() => open(s.userId, d, s)}
                        className="flex min-h-12 w-full items-center justify-between gap-3 text-start text-sm"
                      >
                        <span className="min-w-0 truncate">
                          <b>{p?.name}</b>{' '}
                          <span className="text-muted">{p && ROLE_LABEL[p.role]}</span>
                        </span>
                        <b className="num shrink-0 text-brand-700">{shiftText(s)}</b>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      {draft && r && (
        <ShiftModal
          draft={draft}
          people={r.people}
          onClose={() => setDraft(null)}
          onSaved={(d) => {
            setUsual({ start: d.start, end: d.end });
            setDraft(null);
            void qc.invalidateQueries({ queryKey: ['roster'] });
          }}
        />
      )}
    </div>
  );
}

const plannedHours = (shifts: Shift[]) => {
  const min = shifts.reduce((a, s) => a + s.endMin - s.startMin, 0);
  return min ? `${+(min / 60).toFixed(1)} h` : '';
};

function ShiftModal(props: {
  draft: Draft;
  people: RosterWeek['people'];
  onClose: () => void;
  onSaved: (d: Draft) => void;
}) {
  const [d, setD] = useState(props.draft);
  const [error, setError] = useState<string | null>(null);
  const start = timeToMin(d.start || '0:0');
  const end = timeToMin(d.end || '0:0');
  const overnight = end <= start;
  const endMin = overnight ? end + 1440 : end;

  async function run(work: () => Promise<unknown>) {
    setError(null);
    try {
      await work();
      props.onSaved(d);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const save = () =>
    run(() => {
      const body = { userId: d.userId, date: d.date, startMin: start, endMin, note: d.note.trim() };
      return d.id
        ? api(`/staff/roster/${d.id}`, { method: 'PUT', body: JSON.stringify(body) })
        : post('/staff/roster', body);
    });

  return (
    <Modal
      title={d.id ? tr('Change shift') : tr('Plan a shift')}
      subtitle={dayText(d.date, { weekday: 'long' })}
      width="max-w-md"
      onClose={props.onClose}
      footer={
        <div className="flex items-center gap-3">
          <button onClick={save} disabled={!d.start || !d.end} className={btn.primary}>
            {tr('Save')}
          </button>
          {d.id && (
            <button
              onClick={() => run(() => del(`/staff/roster/${d.id}`))}
              className="ms-auto min-h-10 px-2 font-semibold text-red-600"
            >
              {tr('Remove')}
            </button>
          )}
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <Field label={tr('Who')}>
            <select
              value={d.userId}
              onChange={(e) => setD({ ...d, userId: e.target.value })}
              className={inputCls}
            >
              {props.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({tr(ROLE_LABEL[p.role])})
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={tr('From')}>
          <input
            type="time"
            value={d.start}
            onChange={(e) => setD({ ...d, start: e.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Until')}>
          <input
            type="time"
            value={d.end}
            onChange={(e) => setD({ ...d, end: e.target.value })}
            className={inputCls}
          />
        </Field>
        <div className="col-span-2">
          <Field label={tr('Note')} hint={tr('Optional')}>
            <input
              value={d.note}
              onChange={(e) => setD({ ...d, note: e.target.value })}
              maxLength={80}
              placeholder={tr('e.g. opens the kitchen')}
              className={inputCls}
            />
          </Field>
        </div>
      </div>
      <p className="num mt-4 text-sm text-muted">
        {hoursText(endMin - start)}
        {overnight && tr(', ends the next morning')}
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm font-semibold text-red-600">
          {error}
        </p>
      )}
    </Modal>
  );
}

// ───────────────────────── Attendance (Day 27) ─────────────────────────

interface Attended {
  id: string;
  userId: string;
  name: string;
  role: Role;
  date: string;
  clockIn: string;
  clockOut: string | null;
  corrected: boolean;
  forgot: boolean;
  minutes: number;
  planned: { startMin: number; endMin: number } | null;
  lateMin: number | null;
}
interface AttendanceList {
  rows: Attended[];
  missing: {
    id: string;
    userId: string;
    name: string;
    role: Role;
    date: string;
    startMin: number;
    endMin: number;
  }[];
}

/** A few minutes late is not late. */
const GRACE_MIN = 5;
const clock = (d: string) => new Date(d).toTimeString().slice(0, 5);

function DateRange(props: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}) {
  const today = localToday();
  const ranges = [
    ['Today', today],
    ['This week', weekStart(today)],
    ['This month', `${today.slice(0, 8)}01`],
  ] as const;
  const on = ranges.find(([, from]) => props.to === today && props.from === from)?.[0];
  const date =
    'h-10 min-w-0 rounded-full border border-line bg-white px-3 text-sm font-semibold outline-none focus:border-brand-400';
  return (
    <div className="flex flex-wrap items-center gap-2">
      {ranges.map(([label, from]) => (
        <button
          key={label}
          aria-pressed={on === label}
          onClick={() => props.onChange(from, today)}
          className={`min-h-10 rounded-full px-3.5 text-sm font-bold ${
            on === label ? 'bg-brand-600 text-white' : 'border border-line bg-white hover:bg-sand'
          }`}
        >
          {label}
        </button>
      ))}
      <span className="flex items-center gap-1.5">
        <input
          type="date"
          aria-label={tr('From')}
          value={props.from}
          max={today}
          onChange={(e) => {
            const v = e.target.value;
            if (v) props.onChange(v, v > props.to ? v : props.to);
          }}
          className={date}
        />
        <span className="text-sm text-muted">{tr('to')}</span>
        <input
          type="date"
          aria-label={tr('To')}
          value={props.to}
          max={today}
          onChange={(e) => {
            const v = e.target.value;
            if (v) props.onChange(v < props.from ? v : props.from, v);
          }}
          className={date}
        />
      </span>
    </div>
  );
}

type Correction = { id?: string; userId: string; date: string; in: string; out: string };

function Attendance() {
  const qc = useQueryClient();
  const [[from, to], setRange] = useState(() => [weekStart(localToday()), localToday()]);
  const [fix, setFix] = useState<Correction | null>(null);
  const people = usePeople();
  const q = useQuery({
    queryKey: ['attendance', from, to],
    queryFn: () => api<AttendanceList>(`/attendance?from=${from}&to=${to}`),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const a = q.data;
  const totals = new Map<
    string,
    { name: string; role: Role; minutes: number; shifts: number; late: number }
  >();
  for (const r of a?.rows ?? []) {
    const t = totals.get(r.userId) ?? {
      name: r.name,
      role: r.role,
      minutes: 0,
      shifts: 0,
      late: 0,
    };
    t.minutes += r.minutes;
    t.shifts += 1;
    if ((r.lateMin ?? 0) > GRACE_MIN) t.late += 1;
    totals.set(r.userId, t);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DateRange from={from} to={to} onChange={(f, t) => setRange([f, t])} />
        <button
          onClick={() =>
            setFix({ userId: people.data?.[0]?.id ?? '', date: to, in: '12:00', out: '20:00' })
          }
          className={btn.secondary}
        >
          <Icon name="plus" size={18} /> {tr('Add a forgotten shift')}
        </button>
      </div>
      <Failed error={q.error} />

      {!!a?.missing.length && (
        <Card title={tr('Did not clock in')} count={a.missing.length}>
          <ul className="divide-y divide-line text-sm">
            {a.missing.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <span className="min-w-0 flex-1">
                  <b>{m.name}</b> <span className="text-muted">{tr(ROLE_LABEL[m.role])}</span>
                </span>
                <span className="num text-muted">
                  {dayText(m.date, { weekday: 'short' })}
                  {tr(', planned')} {shiftText(m)}
                </span>
                <button
                  onClick={() =>
                    setFix({
                      userId: m.userId,
                      date: m.date,
                      in: minToTime(m.startMin),
                      out: minToTime(m.endMin),
                    })
                  }
                  className="min-h-10 font-semibold text-brand-600"
                >
                  {tr('They were here')}
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[1.9fr_1fr]">
        <Card title={tr('Clocked in and out')}>
          {a && !a.rows.length && (
            <p className="text-muted">
              {tr(
                'Nobody clocked in. Staff do it with their PIN on the sign-in page, under Clock in / out.',
              )}
            </p>
          )}
          <ul className="divide-y divide-line text-sm" data-testid="attendance">
            {a?.rows.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate">
                    <b>{r.name}</b>{' '}
                    <span className="text-muted">{dayText(r.date, { weekday: 'short' })}</span>
                  </p>
                  <p className="num text-muted">
                    {timeText(r.clockIn)} –{' '}
                    {r.clockOut ? timeText(r.clockOut) : r.forgot ? '?' : tr('still at work')}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-1.5 empty:hidden">
                    {r.forgot && <Flag tone="bad">{tr('Forgot to clock out')}</Flag>}
                    {(r.lateMin ?? 0) > GRACE_MIN && (
                      <Flag tone="warn">
                        {r.lateMin} {tr('min late')}
                      </Flag>
                    )}
                    {r.corrected && <Flag>{tr('Corrected')}</Flag>}
                  </p>
                </div>
                <b className="num">{r.forgot ? '' : hoursText(r.minutes)}</b>
                <button
                  onClick={() =>
                    setFix({
                      id: r.id,
                      userId: r.userId,
                      date: r.date,
                      in: clock(r.clockIn),
                      out: r.clockOut
                        ? clock(r.clockOut)
                        : r.forgot && r.planned
                          ? minToTime(r.planned.endMin)
                          : '',
                    })
                  }
                  aria-label={tr('Correct {0}, {1}', [r.name, dayText(r.date)])}
                  className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted hover:bg-sand hover:text-ink"
                >
                  <Icon name="pencil" size={16} />
                </button>
              </li>
            ))}
          </ul>
        </Card>
        <Card title={tr('Hours per person')}>
          <ul className="num divide-y divide-line text-sm">
            {[...totals.entries()]
              .sort((x, y) => y[1].minutes - x[1].minutes)
              .map(([id, t]) => (
                <li key={id} className="flex justify-between gap-3 py-2.5">
                  <span className="min-w-0">
                    <b className="block truncate">{t.name}</b>
                    <span className="text-xs text-muted">
                      {t.shifts} {tr('shift')}
                      {t.shifts === 1 ? '' : 's'}
                      {t.late > 0 && tr(', late {0}×', [t.late])}
                    </span>
                  </span>
                  <b>{hoursText(t.minutes)}</b>
                </li>
              ))}
            {!totals.size && <li className="text-muted">{tr('No hours yet.')}</li>}
          </ul>
        </Card>
      </div>
      {fix && (
        <CorrectionModal
          fix={fix}
          people={people.data ?? []}
          onClose={() => setFix(null)}
          onSaved={() => {
            setFix(null);
            void qc.invalidateQueries({ queryKey: ['attendance'] });
          }}
        />
      )}
    </div>
  );
}

function Flag({ tone, children }: { tone?: 'bad' | 'warn'; children: ReactNode }) {
  const cls =
    tone === 'bad'
      ? 'bg-red-50 text-red-700'
      : tone === 'warn'
        ? 'bg-amber-50 text-amber-900'
        : 'bg-sand text-muted';
  return (
    <span className={`num rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>{children}</span>
  );
}

function CorrectionModal(props: {
  fix: Correction;
  people: Person[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState(props.fix);
  const [error, setError] = useState<string | null>(null);
  async function run(work: () => Promise<unknown>) {
    setError(null);
    try {
      await work();
      props.onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const save = () =>
    run(() => {
      const body = JSON.stringify({ userId: f.userId, date: f.date, in: f.in, out: f.out || null });
      return api(f.id ? `/attendance/${f.id}` : '/attendance', {
        method: f.id ? 'PUT' : 'POST',
        body,
      });
    });
  return (
    <Modal
      title={f.id ? tr('Correct the times') : tr('Add a shift')}
      subtitle={tr('Corrections are marked, and kept in the activity log with your name')}
      width="max-w-md"
      onClose={props.onClose}
      footer={
        <div className="flex items-center gap-3">
          <button onClick={save} disabled={!f.in || !f.userId} className={btn.primary}>
            {tr('Save')}
          </button>
          {f.id && (
            <button
              onClick={() => run(() => del(`/attendance/${f.id}`))}
              className="ms-auto min-h-10 px-2 font-semibold text-red-600"
            >
              {tr('Remove')}
            </button>
          )}
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <Field label={tr('Who')}>
            <select
              value={f.userId}
              disabled={!!f.id}
              onChange={(e) => setF({ ...f, userId: e.target.value })}
              className={inputCls}
            >
              {props.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({tr(ROLE_LABEL[p.role])})
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="col-span-2">
          <Field label={tr('Day')}>
            <input
              type="date"
              value={f.date}
              max={localToday()}
              onChange={(e) => e.target.value && setF({ ...f, date: e.target.value })}
              className={inputCls}
            />
          </Field>
        </div>
        <Field label={tr('Came')}>
          <input
            type="time"
            value={f.in}
            onChange={(e) => setF({ ...f, in: e.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label={tr('Left')} hint={tr('Empty: still here')}>
          <input
            type="time"
            value={f.out}
            onChange={(e) => setF({ ...f, out: e.target.value })}
            className={inputCls}
          />
        </Field>
      </div>
      {f.out && f.out <= f.in && (
        <p className="mt-3 text-sm text-muted">{tr('Ends the next morning.')}</p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm font-semibold text-red-600">
          {error}
        </p>
      )}
    </Modal>
  );
}

// ───────────────────────── Activity log (Day 27) ─────────────────────────

interface Who {
  id: string;
  name: string;
  role: Role;
}
interface ActivityPage {
  rows: {
    id: string;
    action: AuditAction;
    by: Who;
    approvedBy: Who | null;
    orderNo: number | null;
    invoiceNo: string | null;
    table: string | null;
    summary: string;
    amountPaisa: number | null;
    reason: string | null;
    createdAt: string;
  }[];
  more: boolean;
  totals: Record<string, { count: number; amountPaisa: number }>;
}

const GROUPS = [
  ['voids', 'Voids'],
  ['discounts', 'Discounts'],
  ['refunds', 'Refunds'],
  ['bills', 'Reopened bills, short cash'],
  ['staff', 'Staff and permissions'],
] as const;
const ACTION_TONE: Partial<Record<AuditAction, string>> = {
  ITEM_VOID: 'bg-red-50 text-red-700',
  ORDER_VOID: 'bg-red-50 text-red-700',
  DISCOUNT: 'bg-amber-50 text-amber-900',
  REFUND: 'bg-violet-50 text-violet-800',
  DEPOSIT_REFUND: 'bg-violet-50 text-violet-800',
};

/** Who voided, discounted and refunded what, and when. Nothing here can be edited. */
function Activity() {
  const money = useMoney();
  const can = useCan();
  const [[from, to], setRange] = useState(() => [weekStart(localToday()), localToday()]);
  const [group, setGroup] = useState('');
  const [by, setBy] = useState('');
  const people = useQuery({
    queryKey: ['staff'],
    queryFn: () => api<Person[]>('/staff'),
    enabled: can('staff.manage'),
  });
  const q = useInfiniteQuery({
    queryKey: ['activity', from, to, group, by],
    queryFn: ({ pageParam }) =>
      api<ActivityPage>(
        `/reports/activity?${new URLSearchParams({
          from,
          to,
          skip: String(pageParam),
          ...(group && { group }),
          ...(by && { by }),
        })}`,
      ),
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.more ? all.reduce((a, p) => a + p.rows.length, 0) : undefined,
    placeholderData: keepPreviousData,
  });
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const totals = q.data?.pages[0].totals;
  let day = '';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <DateRange from={from} to={to} onChange={(f, t) => setRange([f, t])} />
        {people.data && (
          <select
            value={by}
            onChange={(e) => setBy(e.target.value)}
            aria-label={tr('Who')}
            className="h-10 rounded-full border border-line bg-white px-3 text-sm font-semibold"
          >
            <option value="">{tr('Everyone')}</option>
            {people.data.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {GROUPS.map(([id, label]) => {
          const t = totals?.[id];
          const on = group === id;
          return (
            <button
              key={id}
              aria-pressed={on}
              onClick={() => setGroup(on ? '' : id)}
              className={`num rounded-2xl border px-4 py-2.5 text-start text-sm ${
                on ? 'border-brand-600 bg-brand-50' : 'border-line bg-white hover:bg-sand'
              }`}
            >
              <span className="block text-muted">{label}</span>
              <b className="text-base">{t?.count ?? 0}</b>
              {!!t?.amountPaisa && <span className="text-muted"> · {money(t.amountPaisa)}</span>}
            </button>
          );
        })}
      </div>
      <Failed error={q.error} />
      <Card title={GROUPS.find(([id]) => id === group)?.[1] ?? tr('Everything')}>
        {q.data && !rows.length && <p className="text-muted">{tr('Nothing in these days.')}</p>}
        <ul className="text-sm" data-testid="activity">
          {rows.map((r) => {
            const d = new Date(r.createdAt).toLocaleDateString('en-CA');
            const head = d !== day;
            day = d;
            return (
              <Fragment key={r.id}>
                {head && (
                  <li className="border-b border-line pt-5 pb-2 font-bold first:pt-0">
                    {dayText(d, { weekday: 'long' })}
                  </li>
                )}
                <li className="flex gap-3 border-b border-line py-3 last:border-0">
                  <span className="num w-16 shrink-0 text-muted">{timeText(r.createdAt)}</span>
                  <div className="min-w-0 flex-1">
                    <p>
                      <span
                        className={`me-2 inline-block rounded-full px-2 py-0.5 text-xs font-bold ${
                          ACTION_TONE[r.action] ?? 'bg-sand text-stone-600'
                        }`}
                      >
                        {tr(AUDIT_LABEL[r.action])}
                      </span>
                      <b>{r.summary}</b>
                    </p>
                    <p className="mt-1 text-muted">
                      {r.by.name}
                      {r.approvedBy && tr(', approved by {0}', [r.approvedBy.name])}
                      {r.orderNo !== null && tr(' · order #{0}', [r.orderNo])}
                      {r.table && tr(', table {0}', [r.table])}
                      {r.invoiceNo && tr(' · bill {0}', [r.invoiceNo])}
                    </p>
                    {r.reason && <p className="text-muted">“{r.reason}”</p>}
                  </div>
                  {r.amountPaisa !== null && <b className="num shrink-0">{money(r.amountPaisa)}</b>}
                </li>
              </Fragment>
            );
          })}
        </ul>
        {q.hasNextPage && (
          <button
            onClick={() => void q.fetchNextPage()}
            disabled={q.isFetchingNextPage}
            className={`mt-4 ${btn.secondary}`}
          >
            {tr('Show more')}
          </button>
        )}
      </Card>
    </div>
  );
}

// ───────────────────────── Permission matrix (Day 26) ─────────────────────────

interface MatrixRow {
  key: Permission;
  group: string;
  kind: 'approve' | 'access';
  label: string;
  hint: string;
  roles: Role[];
  allowed: Role[];
}

function Permissions() {
  const qc = useQueryClient();
  const owner = useSession((s) => s.session?.user.role === 'OWNER');
  const q = useQuery({
    queryKey: ['permissions'],
    queryFn: () => api<MatrixRow[]>('/staff/permissions'),
  });
  const [role, setRole] = useState<Role>('WAITER');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const rows = q.data ?? [];
  const groups = [...new Set(rows.map((r) => r.group))];
  const roles = ROLES.filter((r) => rows.some((p) => p.roles.includes(r)));

  async function flip(p: MatrixRow, r: Role, allowed: boolean) {
    setBusy(`${p.key}${r}`);
    setError(null);
    try {
      const next = await api<MatrixRow[]>('/staff/permissions', {
        method: 'PUT',
        body: JSON.stringify({ role: r, permission: p.key, allowed }),
      });
      qc.setQueryData(['permissions'], next);
      void qc.invalidateQueries({ queryKey: ['me'] });
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(null);
    }
  }
  const cell = (p: MatrixRow, r: Role) =>
    p.roles.includes(r) ? (
      <Toggle
        checked={p.allowed.includes(r)}
        disabled={!owner || busy === `${p.key}${r}`}
        onChange={(v) => void flip(p, r, v)}
        label={`${ROLE_LABEL[r]}: ${p.label}`}
      />
    ) : (
      <span className="text-stone-400" title={tr('Never for a {0}', [ROLE_LABEL[r].toLowerCase()])}>
        –
      </span>
    );
  const name = (p: MatrixRow) => (
    <>
      <b>{tr(p.label)}</b>
      <span className="block text-muted">{tr(p.hint)}</span>
      {p.kind === 'approve' && (
        <span className="block text-xs text-muted">{tr('Without it: needs an approval PIN')}</span>
      )}
    </>
  );

  return (
    <div className="space-y-5">
      <p className="max-w-2xl text-muted">
        {tr('The owner can always do everything.')}{' '}
        {owner
          ? tr('A change works at once, on every till.')
          : tr('Only the owner can change what is set here.')}
      </p>
      <Failed error={error ?? q.error} />

      {/* Phone: one role at a time. */}
      <div className="md:hidden">
        <Tabs
          tabs={roles.map((r) => [r, ROLE_LABEL[r]] as const)}
          value={role}
          onChange={setRole}
        />
      </div>
      <div className="space-y-5 md:hidden">
        {groups.map((g) => {
          const mine = rows.filter((p) => p.group === g && p.roles.includes(role));
          return mine.length ? (
            <Card key={g} title={g}>
              <ul className="divide-y divide-line text-sm">
                {mine.map((p) => (
                  <li key={p.key} className="flex items-center gap-4 py-3">
                    <span className="min-w-0 flex-1">{name(p)}</span>
                    {cell(p, role)}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null;
        })}
      </div>

      <div className="hidden rounded-[28px] border border-line bg-white p-6 shadow-card md:block">
        <table className="w-full text-sm" data-testid="matrix">
          <thead>
            <tr className="text-muted">
              <th />
              {roles.map((r) => (
                <th key={r} className="w-24 pb-3 font-semibold">
                  {tr(ROLE_LABEL[r])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g}>
                <tr>
                  <th
                    colSpan={roles.length + 1}
                    className="pt-5 pb-1 text-start text-base font-extrabold"
                  >
                    {g}
                  </th>
                </tr>
                {rows
                  .filter((p) => p.group === g)
                  .map((p) => (
                    <tr key={p.key} className="border-t border-line">
                      <td className="py-3 pe-4">{name(p)}</td>
                      {roles.map((r) => (
                        <td key={r} className="text-center">
                          {cell(p, r)}
                        </td>
                      ))}
                    </tr>
                  ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

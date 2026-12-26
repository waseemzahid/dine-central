import { PLAN_MAX, PLAN_MIN, zoneOf, type Rect, type TableShape } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import {
  useFloorSetup,
  type SetupArea,
  type SetupTable,
  type SetupZone,
} from '../components/bookings/data';
import { Plan, TableDrawing, type Picked } from '../components/floor/Plan';
import { Icon } from '../components/icons';
import { PageHead } from '../components/page';
import { btn, Field, inputCls, Modal } from '../components/ui';
import { api, del, patch, post } from '../lib/api';
import { tr } from '../lib/i18n';

/** Does something on the server, then reads the plan again. False when it was refused. */
type Run = (fn: () => Promise<unknown>) => Promise<boolean>;

/**
 * The floor plan: drag tables to where they stand, add and remove them, draw portions, and keep
 * a plan per floor. Every change is saved at once and the tills redraw their table map.
 */
export function FloorPage() {
  const qc = useQueryClient();
  const setup = useFloorSetup();
  const [floorId, setFloorId] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked>(null);
  const [adding, setAdding] = useState<'floor' | 'table' | 'zone' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const floors = setup.data ?? [];
  const floor = floors.find((f) => f.id === floorId) ?? floors[0];
  const shown = floors.flatMap((f) => f.tables).filter((t) => t.isActive);
  const refresh = () => qc.invalidateQueries({ queryKey: ['floor-setup'] });

  const run: Run = async (fn) => {
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      await refresh();
    }
  };

  /** Puts something where it was dropped: on screen now, then on the server. */
  function place(kind: 'table' | 'zone', id: string, to: Rect) {
    if (!floor) return;
    const put = <T extends { id: string }>(list: T[]) =>
      list.map((x) => (x.id === id ? { ...x, ...to } : x));
    void qc.cancelQueries({ queryKey: ['floor-setup'] });
    qc.setQueryData<SetupArea[]>(['floor-setup'], (old) =>
      old?.map((f) =>
        f.id !== floor.id
          ? f
          : kind === 'table'
            ? { ...f, tables: put(f.tables) }
            : { ...f, zones: put(f.zones) },
      ),
    );
    const body =
      kind === 'table' ? { tables: [{ id, x: to.x, y: to.y }] } : { zones: [{ id, ...to }] };
    void run(() =>
      api(`/floor/areas/${floor.id}/layout`, { method: 'PUT', body: JSON.stringify(body) }),
    );
  }

  return (
    <div className="mx-auto max-w-[1400px]">
      <PageHead kicker={tr('Tables')} title={tr('Floor plan')}>
        {floor && (
          <div className="flex flex-wrap gap-2">
            <button onClick={() => setAdding('zone')} className={btn.secondary}>
              <Icon name="layers" size={16} /> {tr('Add portion')}
            </button>
            <button onClick={() => setAdding('table')} className={btn.primary}>
              <Icon name="plus" size={16} /> {tr('Add table')}
            </button>
          </div>
        )}
      </PageHead>
      <p className="mt-2 text-sm text-muted">
        {shown.length} {tr('tables ·')} {shown.reduce((s, t) => s + t.capacity, 0)}{' '}
        {tr('seats. Drag a table to where it stands; every till shows the same plan.')}
      </p>

      <div
        className="mt-5 flex flex-wrap items-center gap-2"
        role="tablist"
        aria-label={tr('Floors')}
      >
        {floors.map((f) => (
          <button
            key={f.id}
            role="tab"
            aria-selected={f.id === floor?.id}
            onClick={() => {
              setFloorId(f.id);
              setPicked(null);
            }}
            className={`flex min-h-11 items-center gap-2 rounded-full border px-5 text-sm font-bold transition ${
              f.id === floor?.id
                ? 'border-ink bg-ink text-white'
                : 'border-line bg-white text-muted hover:text-ink'
            }`}
          >
            {f.name}
            <span
              className={`num rounded-full px-1.5 text-xs ${f.id === floor?.id ? 'bg-white/15' : 'bg-sand'}`}
            >
              {f.tables.filter((t) => t.isActive).length}
            </span>
          </button>
        ))}
        <button
          onClick={() => setAdding('floor')}
          className="flex min-h-11 items-center gap-1.5 rounded-full border-2 border-dashed border-line px-4 text-sm font-bold text-brand-600 hover:bg-white"
        >
          <Icon name="plus" size={16} /> {tr('Add floor')}
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="mt-4 flex items-center gap-3 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)} className="font-semibold">
            {tr('Dismiss')}
          </button>
        </p>
      )}
      {setup.isLoading && <div className="mt-5 h-96 animate-pulse rounded-[28px] bg-white" />}
      {setup.error && <p className="mt-5 text-red-700">{setup.error.message}</p>}
      {setup.data && !floor && (
        <div className="mt-5 rounded-[28px] border border-line bg-white p-12 text-center shadow-card">
          <p className="text-lg font-bold">{tr('No floors yet')}</p>
          <p className="mt-1 text-muted">
            {tr('Start with one, such as Ground floor, then add tables.')}
          </p>
        </div>
      )}

      {floor && (
        <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_290px]">
          <Plan floor={floor} picked={picked} onPick={setPicked} onPlace={place} />
          <Panel
            key={picked ? picked.id : floor.id}
            floor={floor}
            floors={floors}
            picked={picked}
            onPick={setPicked}
            onFloor={setFloorId}
            run={run}
          />
        </div>
      )}

      {adding === 'table' && floor && (
        <AddTables
          floor={floor}
          labels={floors.flatMap((f) => f.tables).map((t) => t.label)}
          onClose={() => setAdding(null)}
          onAdded={(id) => setPicked({ kind: 'table', id })}
        />
      )}
      {adding === 'floor' && (
        <AddName
          title={tr('Add floor')}
          label={tr('Floor name')}
          ideas={['Ground floor', 'First floor', 'Basement', 'Rooftop', 'Garden']}
          used={floors.map((f) => f.name)}
          onClose={() => setAdding(null)}
          onSave={async (name) => {
            const made = await post<{ id: string }>('/floor/areas', { name });
            await refresh();
            setFloorId(made.id);
            setPicked(null);
          }}
        />
      )}
      {adding === 'zone' && floor && (
        <AddName
          title={tr('Add portion to {0}', [floor.name])}
          label={tr('Portion name')}
          hint={tr(
            'A named part of the floor. Drag it by its name and pull the corner to size it.',
          )}
          ideas={['Family hall', 'Window side', 'AC hall', 'Smoking', 'Private room']}
          used={floor.zones.map((z) => z.name)}
          onClose={() => setAdding(null)}
          onSave={async (name) => {
            const made = await post<{ id: string }>(`/floor/areas/${floor.id}/zones`, { name });
            await refresh();
            setPicked({ kind: 'zone', id: made.id });
          }}
        />
      )}
    </div>
  );
}

// ───────────────────────── The side panel ─────────────────────────

interface PanelProps {
  floor: SetupArea;
  floors: SetupArea[];
  picked: Picked;
  onPick: (p: Picked) => void;
  onFloor: (id: string) => void;
  run: Run;
}

function Panel(props: PanelProps) {
  const { floor, picked } = props;
  const table = floor.tables.find((t) => picked?.kind === 'table' && t.id === picked.id);
  const zone = floor.zones.find((z) => picked?.kind === 'zone' && z.id === picked.id);
  return (
    <aside className="rounded-[28px] border border-line bg-white p-5 shadow-card">
      {table ? (
        <TablePanel {...props} table={table} />
      ) : zone ? (
        <ZonePanel {...props} zone={zone} />
      ) : (
        <FloorPanel {...props} />
      )}
    </aside>
  );
}

function TablePanel({
  table: t,
  floor,
  floors,
  run,
  onPick,
  onFloor,
}: PanelProps & { table: SetupTable }) {
  const save = (data: object) => run(() => patch(`/floor/tables/${t.id}`, data));
  const portion = zoneOf(t, floor.zones);
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-extrabold">
          {tr('Table')} {tr(t.label)}
        </h2>
        <p className="text-sm text-muted">
          {floor.name}
          {portion && ` · ${portion.name}`}
        </p>
      </div>
      <NameInput
        label={tr('Table name')}
        value={t.label}
        max={12}
        onSave={(label) => save({ label })}
      />
      <Stepper
        label={tr('Seats')}
        value={t.capacity}
        min={1}
        max={50}
        onChange={(capacity) => save({ capacity })}
      />
      <ShapePick value={t.shape} onChange={(shape) => void save({ shape })} />
      {t.w !== t.h && (
        <button
          onClick={() => void save({ rotated: !t.rotated })}
          className={`${btn.secondary} w-full`}
        >
          <Icon name="table" size={16} className="rotate-90" /> {tr('Turn the table')}
        </button>
      )}
      {floors.length > 1 && (
        <Field label={tr('Floor')}>
          <select
            value={t.areaId}
            onChange={async (e) => {
              const areaId = e.target.value;
              if (await save({ areaId })) onFloor(areaId);
            }}
            className={inputCls}
          >
            {floors.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <RemoveButton
        onClick={async () => {
          if (
            confirm(tr('Remove table {0}? Its old bills are kept.', [t.label])) &&
            (await run(() => del(`/floor/tables/${t.id}`)))
          )
            onPick(null);
        }}
      >
        {tr('Remove table')}
      </RemoveButton>
    </div>
  );
}

function ZonePanel({ zone: z, floor, run, onPick }: PanelProps & { zone: SetupZone }) {
  const inIt = floor.tables.filter((t) => t.isActive && zoneOf(t, floor.zones)?.id === z.id);
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-extrabold">{z.name}</h2>
        <p className="text-sm text-muted">
          {tr('Portion of')} {floor.name} · {inIt.length} {tr('tables ·')}{' '}
          {inIt.reduce((s, t) => s + t.capacity, 0)} {tr('seats')}
        </p>
      </div>
      <NameInput
        label={tr('Portion name')}
        value={z.name}
        max={40}
        onSave={(name) => run(() => patch(`/floor/zones/${z.id}`, { name }))}
      />
      <p className="rounded-2xl bg-cream p-3 text-sm text-muted">
        {tr(
          'Drag it by its name and pull the bottom right corner to size it. A table belongs to the portion it stands in.',
        )}
      </p>
      <RemoveButton
        onClick={async () => {
          if (
            confirm(tr('Remove {0}? The tables stay where they are.', [z.name])) &&
            (await run(() => del(`/floor/zones/${z.id}`)))
          )
            onPick(null);
        }}
      >
        {tr('Remove portion')}
      </RemoveButton>
    </div>
  );
}

function FloorPanel({ floor: f, floors, run, onFloor }: PanelProps) {
  const i = floors.findIndex((x) => x.id === f.id);
  const active = f.tables.filter((t) => t.isActive);
  const hidden = f.tables.filter((t) => !t.isActive);
  const save = (data: object) => run(() => patch(`/floor/areas/${f.id}`, data));
  function move(by: number) {
    const ids = floors.map((x) => x.id);
    const [id] = ids.splice(i, 1);
    ids.splice(i + by, 0, id!);
    void run(() => api('/floor/areas/order', { method: 'PUT', body: JSON.stringify({ ids }) }));
  }
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-extrabold">{f.name}</h2>
        <p className="text-sm text-muted">
          {active.length} {tr('tables ·')} {active.reduce((s, t) => s + t.capacity, 0)}{' '}
          {tr('seats. Tap a table or portion to change it.')}
        </p>
      </div>
      <NameInput
        label={tr('Floor name')}
        value={f.name}
        max={40}
        onSave={(name) => save({ name })}
      />
      <Stepper
        label={tr('Plan width')}
        value={f.planW}
        step={2}
        min={PLAN_MIN.w}
        max={PLAN_MAX.w}
        onChange={(planW) => save({ planW })}
      />
      <Stepper
        label={tr('Plan length')}
        value={f.planH}
        step={2}
        min={PLAN_MIN.h}
        max={PLAN_MAX.h}
        onChange={(planH) => save({ planH })}
      />
      {floors.length > 1 && (
        <div>
          <p className="mb-1.5 text-sm font-semibold text-stone-700">{tr('Order of the floors')}</p>
          <div className="grid grid-cols-2 gap-2">
            <button className={btn.secondary} disabled={i === 0} onClick={() => move(-1)}>
              <Icon name="chevronRight" size={16} className="rotate-180" /> {tr('Earlier')}
            </button>
            <button
              className={btn.secondary}
              disabled={i === floors.length - 1}
              onClick={() => move(1)}
            >
              {tr('Later')} <Icon name="chevronRight" size={16} />
            </button>
          </div>
        </div>
      )}
      {hidden.length > 0 && (
        <div className="text-sm text-muted">
          <p>{tr('Removed, kept for old bills:')}</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {hidden.map((t) => (
              <button
                key={t.id}
                onClick={() => void run(() => patch(`/floor/tables/${t.id}`, { isActive: true }))}
                className="rounded-full border border-line px-3 py-1.5 text-xs font-semibold text-brand-600 hover:bg-sand"
              >
                {tr('Bring back')} {tr(t.label)}
              </button>
            ))}
          </div>
        </div>
      )}
      <RemoveButton
        disabled={active.length > 0}
        onClick={async () => {
          if (
            confirm(tr('Remove {0} and its portions?', [f.name])) &&
            (await run(() => del(`/floor/areas/${f.id}`)))
          )
            onFloor('');
        }}
      >
        {tr('Remove floor')}
      </RemoveButton>
      {active.length > 0 && (
        <p className="text-xs text-muted">
          {tr('Move or remove its tables first, then the floor can go.')}
        </p>
      )}
    </div>
  );
}

// ───────────────────────── Adding ─────────────────────────

/** T12 → T13, and "Family 3" → "Family 4": the next free names in the same style. */
function nextLabels(labels: string[], count: number) {
  const numbered = labels.flatMap((l) => {
    const m = /^(.*?)(\d+)$/.exec(l);
    return m ? [{ prefix: m[1]!, n: Number(m[2]), width: m[2]!.length }] : [];
  });
  const last = numbered.sort((a, b) => a.n - b.n).at(-1) ?? { prefix: 'T', n: 0, width: 2 };
  return Array.from(
    { length: count },
    (_, i) => last.prefix + String(last.n + 1 + i).padStart(last.width, '0'),
  );
}

function AddTables(props: {
  floor: SetupArea;
  labels: string[];
  onClose: () => void;
  onAdded: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(() => nextLabels(props.labels, 1)[0]!);
  const [seats, setSeats] = useState(4);
  const [shape, setShape] = useState<TableShape>('SQUARE');
  const [count, setCount] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const names = [name.trim(), ...nextLabels([...props.labels, name.trim()], count - 1)];

  async function save() {
    setBusy(true);
    setError(null);
    let id = '';
    try {
      for (const label of names) {
        const made = await post<{ id: string }>('/floor/tables', {
          areaId: props.floor.id,
          label,
          capacity: seats,
          shape,
        });
        id = made.id;
      }
      props.onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    } finally {
      await qc.invalidateQueries({ queryKey: ['floor-setup'] });
      if (id) props.onAdded(id);
    }
  }

  return (
    <Modal
      title={tr('Add table to {0}', [props.floor.name])}
      subtitle={tr('It appears in a free place; drag it to where it stands.')}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={props.onClose} className={btn.ghost}>
            {tr('Cancel')}
          </button>
          <button form="add-table" disabled={busy || !name.trim()} className={btn.primary}>
            {busy ? tr('Adding…') : count > 1 ? tr('Add {0} tables', [count]) : tr('Add table')}
          </button>
        </div>
      }
    >
      <form
        id="add-table"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <Field label={tr('Table name')}>
              <input
                autoFocus
                value={name}
                maxLength={12}
                onChange={(e) => setName(e.target.value)}
                className={inputCls}
              />
            </Field>
          </div>
          <div className="flex h-28 w-40 shrink-0 items-center justify-center rounded-2xl bg-cream">
            <TableDrawing
              cell={18}
              table={{ label: name, capacity: seats, shape, rotated: false }}
            />
          </div>
        </div>
        <Stepper label={tr('Seats')} value={seats} min={1} max={50} onChange={setSeats} />
        <ShapePick value={shape} onChange={setShape} />
        <Stepper label={tr('How many tables')} value={count} min={1} max={20} onChange={setCount} />
        {count > 1 && (
          <p className="text-sm text-muted">
            {tr('Named')} {names.join(', ')}.
          </p>
        )}
        {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      </form>
    </Modal>
  );
}

function AddName(props: {
  title: string;
  label: string;
  hint?: string;
  ideas: string[];
  used: string[];
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await props.onSave(name.trim());
      props.onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={props.title}
      subtitle={props.hint}
      onClose={props.onClose}
      width="max-w-md"
      footer={
        <div className="flex justify-end gap-2">
          <button onClick={props.onClose} className={btn.ghost}>
            {tr('Cancel')}
          </button>
          <button form="add-name" disabled={busy || !name.trim()} className={btn.primary}>
            {busy ? tr('Adding…') : tr('Add')}
          </button>
        </div>
      }
    >
      <form
        id="add-name"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label={props.label}>
          <input
            autoFocus
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            className={inputCls}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          {props.ideas
            .filter((x) => !props.used.includes(x))
            .map((x) => (
              <button
                key={x}
                type="button"
                onClick={() => setName(x)}
                className="rounded-full bg-sand px-3.5 py-2 text-sm font-semibold hover:bg-line"
              >
                {x}
              </button>
            ))}
        </div>
        {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      </form>
    </Modal>
  );
}

// ───────────────────────── Small parts ─────────────────────────

function NameInput(props: {
  label: string;
  value: string;
  max: number;
  onSave: (v: string) => Promise<boolean>;
}) {
  const [v, setV] = useState(props.value);
  async function save() {
    const next = v.trim();
    if (!next) return setV(props.value);
    if (next !== props.value && !(await props.onSave(next))) setV(props.value);
  }
  return (
    <Field label={props.label}>
      <input
        value={v}
        maxLength={props.max}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        className={inputCls}
      />
    </Field>
  );
}

function Stepper(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (n: number) => unknown;
}) {
  const step = props.step ?? 1;
  const set = (n: number) => props.onChange(Math.min(props.max, Math.max(props.min, n)));
  const round =
    'flex size-11 items-center justify-center rounded-full border border-line hover:bg-sand disabled:opacity-30';
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm font-semibold text-stone-700">{tr(props.label)}</span>
      <span className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label={tr('{0}: less', [props.label])}
          disabled={props.value <= props.min}
          onClick={() => set(props.value - step)}
          className={round}
        >
          <Icon name="minus" size={16} />
        </button>
        <span className="num w-9 text-center text-lg font-extrabold">{props.value}</span>
        <button
          type="button"
          aria-label={tr('{0}: more', [props.label])}
          disabled={props.value >= props.max}
          onClick={() => set(props.value + step)}
          className={round}
        >
          <Icon name="plus" size={16} />
        </button>
      </span>
    </div>
  );
}

function ShapePick(props: { value: TableShape; onChange: (s: TableShape) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={tr('Shape')}>
      {(
        [
          ['SQUARE', 'Straight', 'rounded-md'],
          ['ROUND', 'Round', 'rounded-full'],
        ] as const
      ).map(([id, text, look]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={props.value === id}
          onClick={() => props.value !== id && props.onChange(id)}
          className={`flex min-h-11 items-center justify-center gap-2 rounded-2xl border-2 text-sm font-bold ${
            props.value === id ? 'border-brand-600 bg-brand-50' : 'border-line hover:bg-sand'
          }`}
        >
          <span className={`size-4 border-2 border-current ${look}`} /> {text}
        </button>
      ))}
    </div>
  );
}

function RemoveButton(props: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-red-200 text-sm font-bold text-red-600 hover:bg-red-50 disabled:opacity-40"
    >
      <Icon name="trash" size={16} /> {props.children}
    </button>
  );
}

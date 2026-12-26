import { IMPORT_MAX_BYTES, type ImportProblem } from '@dine/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, download } from '../lib/api';
import { useMoney } from '../lib/menuData';
import { Icon } from './icons';
import { Failed } from './page';
import { Field, btn, inputCls } from './ui';
import { tr } from '../lib/i18n';

interface ImportResult {
  added: {
    category: string;
    name: string;
    pricePaisa: number;
    sizes: { name: string; pricePaisa: number }[];
  }[];
  newCategories: string[];
  skipped: string[];
  problems: ImportProblem[];
}

const send = (body: Blob, apply: boolean) =>
  api<ImportResult>(`/menu/import${apply ? '?apply=1' : ''}`, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/octet-stream' },
  });

/**
 * A menu from a spreadsheet (Day 37): reads it, shows what it would add, then adds it.
 * In the setup wizard and on the Menu page.
 */
export function MenuImport({ onDone }: { onDone: (added: number) => unknown }) {
  const qc = useQueryClient();
  const money = useMoney();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [text, setText] = useState('');
  const [read, setRead] = useState<{ body: Blob; name: string; result: ImportResult } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const check = (body: Blob, name: string) =>
    run(async () => {
      if (body.size > IMPORT_MAX_BYTES) throw new Error('The file must be 1 MB or smaller');
      setRead({ body, name, result: await send(body, false) });
    });

  if (read) {
    const { added, skipped, problems } = read.result;
    const sections = [...new Set(added.map((d) => d.category))];
    return (
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-lg font-extrabold">
            {added.length} {tr('new dish')}
            {added.length === 1 ? '' : tr('es')} {tr('in')} {read.name}
          </p>
          <button
            onClick={() => {
              setRead(null);
              setError(null);
            }}
            className="text-sm font-semibold text-brand-600"
          >
            {tr('Use another list')}
          </button>
        </div>
        {problems.length > 0 && (
          <div role="alert" className="mt-4 rounded-2xl bg-red-50 p-4 text-sm text-red-800">
            <b>{tr('Fix these in your list, then choose it again. Nothing was added.')}</b>
            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
              {problems.map((p) => (
                <li key={`${p.row}${p.message}`}>
                  {tr('Row')} {p.row}: {p.message}
                </li>
              ))}
            </ul>
          </div>
        )}
        {skipped.length > 0 && (
          <p className="mt-4 rounded-2xl bg-sand px-4 py-3 text-sm">
            {tr('Already on your menu, left as they are:')} {skipped.slice(0, 8).join(', ')}
            {skipped.length > 8 && tr(' and {0} more', [skipped.length - 8])}
          </p>
        )}
        <div className="mt-4 max-h-96 space-y-4 overflow-y-auto pe-2">
          {sections.map((s) => (
            <div key={s}>
              <p className="text-sm font-bold text-brand-600">{s}</p>
              <ul className="divide-y divide-line">
                {added
                  .filter((d) => d.category === s)
                  .map((d) => (
                    <li key={d.name} className="flex justify-between gap-4 py-2 text-[15px]">
                      <span className="min-w-0 font-medium">{d.name}</span>
                      <span className="num text-end text-sm">
                        {d.sizes.length
                          ? d.sizes.map((z) => `${z.name} ${money(z.pricePaisa)}`).join(' · ')
                          : money(d.pricePaisa)}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
        <Failed error={error} />
        <button
          disabled={busy || !added.length || problems.length > 0}
          onClick={() =>
            run(async () => {
              const done = await send(read.body, true);
              void qc.invalidateQueries({ queryKey: ['categories'] });
              void qc.invalidateQueries({ queryKey: ['items'] });
              setRead(null);
              setText('');
              await onDone(done.added.length);
            })
          }
          className={`${btn.primary} mt-5 w-full`}
        >
          {busy
            ? tr('Adding…')
            : tr('Add {0} dish{1} to the menu', [added.length, added.length === 1 ? '' : 'es'])}
        </button>
      </div>
    );
  }

  return (
    <div>
      <button
        onClick={() => input.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files[0];
          if (f) void check(f, f.name);
        }}
        disabled={busy}
        className="flex w-full flex-col items-center rounded-[22px] border-2 border-dashed border-brand-400 bg-brand-50 px-6 py-8 text-center transition hover:bg-brand-100"
      >
        <Icon name="upload" size={28} className="text-brand-600" />
        <b className="mt-2">{busy ? tr('Reading…') : tr('Choose your Excel or CSV file')}</b>
        <span className="text-sm text-muted">{tr('Columns: Category, Dish, Size, Price')}</span>
      </button>
      <input
        ref={input}
        type="file"
        accept=".xlsx,.csv,.tsv,.txt"
        className="hidden"
        aria-label={tr('Menu file')}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void check(f, f.name);
        }}
      />
      <button
        onClick={() => run(() => download('/menu/import/template'))}
        className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-brand-600"
      >
        <Icon name="download" size={16} /> {tr('Get an example sheet to fill in')}
      </button>
      <div className="mt-5 border-t border-line pt-5">
        <Field label={tr('Or paste rows here')}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            placeholder={tr('Category,Dish,Price BBQ,Chicken Tikka,780 BBQ,Seekh Kebab,650')}
            className={`font-mono text-sm ${inputCls}`}
          />
        </Field>
        <button
          onClick={() => check(new Blob([text]), 'the pasted rows')}
          disabled={busy || !text.trim()}
          className={`${btn.secondary} mt-3`}
        >
          {tr('Check the rows')}
        </button>
      </div>
      <Failed error={error} />
    </div>
  );
}

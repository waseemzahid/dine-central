import { LANGUAGES, type Translations } from '@dine/shared';
import { useMe } from '../../lib/me';
import { tr } from '../../lib/i18n';
import { Field, inputCls } from '../ui';

const OTHER = LANGUAGES.filter((l) => l.code !== 'en');
type Code = Exclude<(typeof LANGUAGES)[number]['code'], 'en'>;

/** Whether the plan has languages (Premium), so the menu can be typed in them. */
export const useLanguagesOn = () =>
  useMe().data?.access.features.includes('multiLanguage') ?? false;

/** Blank boxes are dropped, so an untyped language simply shows the English name. */
export function cleanTranslations(t: Translations): Translations {
  const out: Translations = {};
  for (const { code } of OTHER) {
    const c = code as Code;
    const name = t[c]?.name?.trim();
    const description = t[c]?.description?.trim();
    if (name || description)
      out[c] = { ...(name ? { name } : {}), ...(description ? { description } : {}) };
  }
  return out;
}

/** The name (and description) in Arabic, Urdu and Hindi. */
export function TranslationsFields(props: {
  value: Translations;
  onChange: (next: Translations) => void;
  withDescription?: boolean;
}) {
  const set = (code: Code, field: 'name' | 'description', text: string) =>
    props.onChange({ ...props.value, [code]: { ...props.value[code], [field]: text } });
  return (
    <div className="space-y-3">
      {OTHER.map((l) => {
        const code = l.code as Code;
        return (
          <div key={code} dir={l.dir} lang={code} className="grid gap-2 sm:grid-cols-2">
            <Field label={`${l.label} · ${tr(l.english)}`}>
              <input
                value={props.value[code]?.name ?? ''}
                onChange={(e) => set(code, 'name', e.target.value)}
                className={inputCls}
                maxLength={120}
                placeholder={tr('Name')}
              />
            </Field>
            {props.withDescription && (
              <Field label={tr('Description')} hint={tr('optional')}>
                <input
                  value={props.value[code]?.description ?? ''}
                  onChange={(e) => set(code, 'description', e.target.value)}
                  className={inputCls}
                  maxLength={500}
                />
              </Field>
            )}
          </div>
        );
      })}
    </div>
  );
}

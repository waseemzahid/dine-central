import { LANGUAGES, isLang } from '@dine/shared';
import { lang, languagesAllowed, setLanguage, tr } from '../lib/i18n';

/** The screen language, for plans with languages (Premium). Hidden otherwise. */
export function LanguagePicker({
  allowed = languagesAllowed(),
  dark = false,
  className = '',
}: {
  allowed?: boolean;
  /** On a dark bar (till rail, kitchen, rider, guest header). */
  dark?: boolean;
  className?: string;
}) {
  if (!allowed) return null;
  return (
    <select
      aria-label={tr('Language')}
      value={lang}
      onChange={(e) => isLang(e.target.value) && setLanguage(e.target.value)}
      className={`rounded-full border px-3 py-1.5 text-sm font-semibold [&>option]:text-ink ${
        dark ? 'border-white/20 bg-white/10 text-white' : 'border-line bg-white text-ink'
      } ${className}`}
    >
      {LANGUAGES.map((l) => (
        <option key={l.code} value={l.code}>
          {l.label}
        </option>
      ))}
    </select>
  );
}

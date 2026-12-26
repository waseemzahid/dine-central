/**
 * Languages (Premium): the till, kitchen, rider screen, back office and guest pages in English,
 * Arabic, Urdu or Hindi. The English text itself is the key, so a string without a translation
 * simply stays in English and nothing ever shows a blank.
 */
export const LANGUAGES = [
  { code: 'en', label: 'English', english: 'English', dir: 'ltr', locale: 'en-GB' },
  { code: 'ar', label: 'العربية', english: 'Arabic', dir: 'rtl', locale: 'ar-u-nu-latn' },
  { code: 'ur', label: 'اردو', english: 'Urdu', dir: 'rtl', locale: 'ur-PK-u-nu-latn' },
  { code: 'hi', label: 'हिन्दी', english: 'Hindi', dir: 'ltr', locale: 'hi-IN-u-nu-latn' },
] as const;
export type Lang = (typeof LANGUAGES)[number]['code'];
export const LANG_CODES = LANGUAGES.map((l) => l.code) as [Lang, ...Lang[]];
export const isLang = (x: unknown): x is Lang => LANG_CODES.includes(x as Lang);
export const languageOf = (code: Lang) => LANGUAGES.find((l) => l.code === code)!;

/** Loaded on demand, so a screen in English never downloads the other languages. */
const CATALOGS: Partial<Record<Lang, Record<string, string>>> = {};

/** Fetches one language's text. Call (and wait) before the first `translate` in that language. */
export async function loadLanguage(lang: Lang): Promise<void> {
  if (lang === 'en' || CATALOGS[lang]) return;
  CATALOGS[lang] =
    lang === 'ar'
      ? (await import('./ar.js')).ar
      : lang === 'ur'
        ? (await import('./ur.js')).ur
        : (await import('./hi.js')).hi;
}

/**
 * The text in a language. {0}, {1}… are filled from `args` in order, so a translation can put
 * them where its own word order needs them. Anything that is not a string comes back as it is.
 */
export function translate<T>(lang: Lang, text: T, args?: readonly unknown[]): T | string {
  if (typeof text !== 'string') return text;
  const found = lang === 'en' ? text : (CATALOGS[lang]?.[text] ?? text);
  if (!args?.length) return found;
  return found.replace(/\{(\d+)\}/g, (m, i) =>
    args[Number(i)] === undefined ? m : String(args[Number(i)]),
  );
}

/** Dish and category names typed in by the owner for each language (Premium). */
export type Translations = Partial<
  Record<Exclude<Lang, 'en'>, { name?: string; description?: string }>
>;
export function localName(
  lang: Lang,
  item: { name: string; translations?: unknown },
  field: 'name' | 'description' = 'name',
): string {
  if (lang === 'en')
    return field === 'name'
      ? item.name
      : ((item as { description?: string | null }).description ?? '');
  const t = (item.translations ?? {}) as Translations;
  const own = t[lang]?.[field]?.trim();
  if (own) return own;
  return field === 'name'
    ? item.name
    : ((item as { description?: string | null }).description ?? '');
}

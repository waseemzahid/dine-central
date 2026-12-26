import { isLang, languageOf, loadLanguage, localName, translate, type Lang } from '@dine/shared';

/**
 * The screen language (multi-language, Premium). Each person keeps their own choice on this
 * device, so a cashier and a chef sharing a till each see their language after their PIN.
 * Guests choose on the QR menu. Changing it reloads the page, so every label (also the ones
 * worked out once when a file loads) comes back in the new language.
 * Keep this file identical in apps/pos and apps/admin.
 */
const KEY = 'dine-lang';
const ALLOWED_KEY = 'dine-lang-allowed';
/** Staff follow their restaurant's plan; guests follow the restaurant whose page is open. */
const allowedKey = () => (who() === 'guest' ? `${ALLOWED_KEY}:guest` : ALLOWED_KEY);

/** Whose choice this is: the signed-in person, or "guest" on the guest pages. */
function who(): string {
  if (/^\/(m|j|c|f)\//.test(location.pathname)) return 'guest';
  try {
    const s = JSON.parse(localStorage.getItem('dine-session') ?? 'null');
    return s?.state?.session?.user?.id ?? 'device';
  } catch {
    return 'device';
  }
}
function choices(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
}

function initial(): Lang {
  if (typeof window === 'undefined') return 'en';
  const c = choices();
  const l = c[who()] ?? c.device;
  // Only a plan with languages may show another one.
  const allowed = localStorage.getItem(allowedKey()) === '1';
  return isLang(l) && allowed ? l : 'en';
}

export const lang: Lang = initial();
// Only the chosen language is downloaded; English needs nothing.
await loadLanguage(lang);
const meta = languageOf(lang);
/** For dates and times: the language's month and day names, with ordinary digits. */
export const dateLocale = meta.locale;
export const rtl = meta.dir === 'rtl';
if (typeof document !== 'undefined') {
  document.documentElement.lang = lang;
  document.documentElement.dir = meta.dir;
}

/** The text in the screen language. `args` fill {0}, {1}… in order. */
export function tr(text: string, args?: readonly unknown[]): string;
export function tr<T>(text: T, args?: readonly unknown[]): T | string;
export function tr(text: unknown, args?: readonly unknown[]) {
  return translate(lang, text, args);
}

/** A dish or category name in the screen language, if the owner typed one. */
export const local = (
  item: { name: string; translations?: unknown },
  field?: 'name' | 'description',
) => localName(lang, item, field);

export function setLanguage(next: Lang) {
  const c = choices();
  c[who()] = next;
  localStorage.setItem(KEY, JSON.stringify(c));
  if (next !== lang) location.reload();
}

/**
 * Called with the plan's answer once it is known. Without languages in the plan, the screens
 * go back to English (and remember that, so the next load starts in English).
 */
export function setLanguagesAllowed(allowed: boolean) {
  const was = localStorage.getItem(allowedKey()) === '1';
  localStorage.setItem(allowedKey(), allowed ? '1' : '0');
  const wanted = choices()[who()];
  if (allowed && !was && isLang(wanted) && wanted !== lang) location.reload();
  if (!allowed && lang !== 'en') location.reload();
}

/** Whether the plan offers other languages (as last heard from the server). */
export const languagesAllowed = () =>
  typeof localStorage !== 'undefined' && localStorage.getItem(allowedKey()) === '1';

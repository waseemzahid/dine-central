import { useEffect, type ReactNode } from 'react';
import { Icon } from './icons';
import { tr } from '../lib/i18n';

/* Building blocks shared by admin and POS (apps/pos keeps a copy). */

// ───────── Dish art: the deck's plate-on-a-tinted-tile, or the dish photo ─────────

const TINTS = [
  { tile: 'bg-blush', food: '#d9693b', rim: '#c45a30' },
  { tile: 'bg-wheat', food: '#d6a04f', rim: '#c08a3a' },
  { tile: 'bg-sage', food: '#7aa96a', rim: '#5f8f52' },
  { tile: 'bg-mocha', food: '#9c5639', rim: '#844630' },
  { tile: 'bg-wheat', food: '#e0bf7a', rim: '#c9a35d' },
  { tile: 'bg-blush', food: '#c4793f', rim: '#a9652f' },
];

/** Same name, same colours, every time and on every screen. */
function tintFor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}

export function DishArt({
  name,
  imageUrl,
  className = '',
  plate = 'size-16',
}: {
  name: string;
  imageUrl?: string | null;
  className?: string;
  plate?: string;
}) {
  if (imageUrl) {
    return (
      <div className={`overflow-hidden ${className}`}>
        <img src={imageUrl} alt="" className="size-full object-cover" loading="lazy" />
      </div>
    );
  }
  const t = tintFor(name);
  return (
    <div className={`flex items-center justify-center ${t.tile} ${className}`}>
      <svg viewBox="0 0 64 64" className={`${plate} drop-shadow-[0_6px_8px_rgb(80_40_10/0.18)]`}>
        <circle cx="32" cy="32" r="30" fill="#fff" />
        <circle cx="32" cy="32" r="25.5" fill="#fbf7f2" />
        <circle cx="32" cy="32" r="19" fill={t.food} />
        <circle cx="32" cy="32" r="19" fill="none" stroke={t.rim} strokeWidth="1.5" opacity=".5" />
        <circle cx="25.5" cy="26" r="4.2" fill="#fff" opacity=".42" />
        <circle cx="38" cy="36" r="3" fill="#fff" opacity=".3" />
        <circle cx="30" cy="39" r="1.8" fill="#fff" opacity=".28" />
      </svg>
    </div>
  );
}

function Plate({ name, className = '' }: { name: string; className?: string }) {
  const t = tintFor(name);
  return (
    <svg viewBox="0 0 64 64" className={`drop-shadow-[0_6px_8px_rgb(80_40_10/0.2)] ${className}`}>
      <circle cx="32" cy="32" r="30" fill="#fff" />
      <circle cx="32" cy="32" r="25.5" fill="#fbf7f2" />
      <circle cx="32" cy="32" r="19" fill={t.food} />
      <circle cx="25.5" cy="26" r="4.2" fill="#fff" opacity=".42" />
      <circle cx="38" cy="36" r="3" fill="#fff" opacity=".3" />
    </svg>
  );
}

/** A combo: its own photo, or its dishes' photos side by side, or their plates fanned out. */
export function ComboArt({
  names,
  photos = [],
  imageUrl,
  className = '',
}: {
  names: string[];
  /** The photos of its dishes, where they have one. */
  photos?: (string | null)[];
  imageUrl?: string | null;
  className?: string;
}) {
  if (imageUrl || !names.length) {
    return <DishArt name={names.join('+')} imageUrl={imageUrl} className={className} />;
  }
  const pictures = [...new Set(photos.filter((p) => p !== null))].slice(0, 3);
  if (pictures.length) {
    return (
      <div className={`flex gap-0.5 overflow-hidden ${className}`}>
        {pictures.map((p) => (
          <img
            key={p}
            src={p}
            alt=""
            className="h-full min-w-0 flex-1 object-cover"
            loading="lazy"
          />
        ))}
      </div>
    );
  }
  const shown = names.slice(0, 3);
  return (
    <div
      className={`flex items-center justify-center bg-gradient-to-br from-wheat via-blush to-mocha ${className}`}
    >
      {shown.map((n, i) => (
        <Plate
          key={i}
          name={n}
          className={`h-[52%] w-auto ${i ? '-ms-[6%]' : ''} ${
            i === 1 && shown.length === 3 ? 'z-10 h-[62%]' : ''
          }`}
        />
      ))}
    </div>
  );
}

// ───────── Tags ─────────

const TAG_STYLE = {
  BESTSELLER: { label: tr('Bestseller'), cls: 'bg-brand-100 text-brand-700' },
  SPICY: { label: tr('Spicy'), cls: 'bg-red-100 text-red-700' },
  VEGETARIAN: { label: tr('Veg'), cls: 'bg-emerald-100 text-emerald-700' },
  NEW: { label: tr('New'), cls: 'bg-teal-100 text-teal-700' },
} as const;
export type TagName = keyof typeof TAG_STYLE;
export const tagLabel = (t: TagName) => TAG_STYLE[t].label;

export function TagPill({ tag, className = '' }: { tag: TagName; className?: string }) {
  const s = TAG_STYLE[tag];
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${s.cls} ${className}`}
    >
      {tr(s.label)}
    </span>
  );
}

// ───────── Toggle ─────────

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
        checked ? 'bg-brand-600' : 'bg-stone-300'
      }`}
    >
      <span
        className={`size-5 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-5.5' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}

// ───────── Modal ─────────

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  width = 'max-w-xl',
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-40 flex animate-fade items-end justify-center bg-espresso/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-label={title}
        className={`flex max-h-[92vh] w-full ${width} animate-rise flex-col overflow-hidden rounded-t-[28px] bg-white shadow-lift sm:rounded-[28px]`}
      >
        <header className="flex items-start gap-4 border-b border-line px-6 pt-5 pb-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-bold tracking-tight">{title}</h2>
            {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('Close')}
            className="-me-2 rounded-full p-2 text-muted hover:bg-sand hover:text-ink"
          >
            <Icon name="x" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <footer className="border-t border-line bg-cream/60 px-6 py-4">{footer}</footer>}
      </div>
    </div>
  );
}

// ───────── Little helpers ─────────

/** Input look without a width, for inputs sized by their row. */
export const inputBase =
  'rounded-xl border border-line bg-white px-3.5 py-2.5 text-[15px] outline-none transition placeholder:text-stone-400 focus:border-brand-400 focus:ring-4 focus:ring-brand-100';
export const inputCls = `w-full ${inputBase}`;

export const btn = {
  primary:
    'inline-flex items-center justify-center gap-2 rounded-full bg-brand-600 px-5 py-2.5 font-semibold text-white shadow-ember transition hover:bg-brand-700 active:scale-[.98] disabled:opacity-40 disabled:shadow-none',
  secondary:
    'inline-flex items-center justify-center gap-2 rounded-full border border-line bg-white px-5 py-2.5 font-semibold text-ink transition hover:border-stone-300 hover:bg-sand active:scale-[.98] disabled:opacity-40',
  ghost:
    'inline-flex items-center justify-center gap-2 rounded-full px-4 py-2 font-semibold text-muted transition hover:bg-sand hover:text-ink',
};

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-baseline justify-between text-sm font-semibold text-stone-700">
        {label}
        {hint && <span className="text-xs font-normal text-muted">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

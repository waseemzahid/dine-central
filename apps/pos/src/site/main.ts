/**
 * The DineLume website at /. A plain page (no React): fast to open and readable without
 * JavaScript. This script only adds what needs it: icons, the menu on phones, the live price
 * list from /api/public/plans, the photo credits, and a shortcut to work for signed-in staff.
 */
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/lexend';
import './site.css';
import type { Role } from '@dine/shared';
// Straight from the file, not the package index, so the page does not load every schema.
import { DISH_PHOTOS } from '../../../../packages/shared/src/dish-photos';
import { landingFor } from '../lib/landing';
import { ICONS } from './icons';

document.documentElement.classList.add('js');

/** The till and the back office keep the signed-in session here (see lib/session.ts). */
const SESSION_KEY = 'dine-session';
function signedInRole(): Role | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
    return saved?.state?.session?.user?.role ?? null;
  } catch {
    return null;
  }
}

// The till installed as an app, or a till that staff use: open the work screen, not the website.
const role = signedInRole();
const installed =
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;
if (installed || (role && role !== 'OWNER' && role !== 'MANAGER')) {
  location.replace(role ? landingFor(role) : '/pos');
}

const svg = (d: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
for (const el of document.querySelectorAll<HTMLElement>('[data-i]')) {
  const d = ICONS[el.dataset.i ?? ''];
  if (d) el.innerHTML = svg(d);
}

// An owner or manager who is already signed in goes straight to the back office.
if (role) {
  for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-signin]')) {
    a.href = landingFor(role);
    a.textContent = 'Open DineLume';
  }
}

// Header: a line under it once the page scrolls, and the menu on small screens.
const top = document.getElementById('top')!;
const onScroll = () => top.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, { passive: true });
onScroll();
const menu = document.getElementById('menu')!;
const nav = document.getElementById('nav')!;
const setMenu = (open: boolean) => {
  nav.classList.toggle('open', open);
  menu.setAttribute('aria-expanded', String(open));
};
menu.addEventListener('click', () => setMenu(!nav.classList.contains('open')));
nav.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('a')) setMenu(false);
});

// Price list: the plans DineLume sets in its own panel. The page already shows the launch
// prices, so a slow or failed answer changes nothing.
interface PublicPlan {
  code: string;
  name: string;
  pricePaisa: number;
  features: string[];
}
const YES = `<span class="yes" aria-label="Included">${svg('M20 6 9 17l-5-5')}</span>`;
const NO = `<span class="no" aria-label="Not included">${svg('M5 12h14')}</span>`;
const pounds = (pence: number) =>
  `£${(pence / 100).toLocaleString('en-GB', { minimumFractionDigits: pence % 100 ? 2 : 0 })}`;
const COLUMNS = ['BASIC', 'PRO', 'PREMIUM'];

function fillTable(plans: Map<string, PublicPlan> | null) {
  // Each plan card lists every feature: the ones it does not open are greyed out.
  for (const code of COLUMNS) {
    const features = plans?.get(code)?.features ?? DEFAULTS[code];
    for (const li of document.querySelectorAll<HTMLLIElement>(`[data-plan="${code}"] li[data-f]`)) {
      const has = features.includes(li.dataset.f!);
      li.classList.toggle('off', !has);
      li.setAttribute('aria-label', `${li.textContent}: ${has ? 'included' : 'not included'}`);
    }
  }
  for (const row of document.querySelectorAll<HTMLTableRowElement>('tr[data-all], tr[data-f]')) {
    const cells = row.querySelectorAll('td');
    COLUMNS.forEach((code, i) => {
      const plan = plans?.get(code);
      const has =
        row.hasAttribute('data-all') ||
        (plan ? plan.features.includes(row.dataset.f!) : DEFAULTS[code].includes(row.dataset.f!));
      cells[i].innerHTML = has ? YES : NO;
    });
  }
}
/** What each plan opens at launch (server/src/lib/plans.ts), until the live list arrives. */
const POPULAR = ['inventory', 'loyalty', 'whatsapp', 'analytics', 'socialPlanner'];
const DEFAULTS: Record<string, string[]> = {
  BASIC: [],
  PRO: POPULAR,
  PREMIUM: [...POPULAR, 'multiLocation', 'multiLanguage'],
};
fillTable(null);

fetch('/api/public/plans')
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
  .then((body: { trialDays: number; plans: PublicPlan[] }) => {
    const plans = new Map(body.plans.map((p) => [p.code, p]));
    for (const code of COLUMNS) {
      const plan = plans.get(code);
      if (!plan) continue;
      const price = pounds(plan.pricePaisa);
      document
        .querySelectorAll(`[data-plan="${code}"] [data-price], [data-col="${code}"] [data-price]`)
        .forEach((el) => (el.textContent = price));
      const name = document.querySelector(`[data-plan="${code}"] [data-name]`);
      if (name) name.textContent = plan.name;
    }
    fillTable(plans);
    const trial =
      body.trialDays === 30 ? '1 month' : `${body.trialDays} day${body.trialDays === 1 ? '' : 's'}`;
    document.querySelectorAll('[data-trial]').forEach((el) => (el.textContent = trial));
  })
  .catch(() => undefined);

// Dish photo credits: the photographers' names and licences, as the photo library shows them.
const credits = document.querySelector('[data-credits]');
if (credits) {
  credits.innerHTML = DISH_PHOTOS.map(
    (p) =>
      `<li><a href="${p.source}" rel="noopener" target="_blank">${p.label}</a> · ${p.by} · <a href="${p.licenceUrl}" rel="noopener license" target="_blank">${p.licence}</a></li>`,
  ).join('');
}
const year = document.querySelector('[data-year]');
if (year) year.textContent = String(new Date().getFullYear());

// Sections fade in as they come into view.
const reveal = document.querySelectorAll('.mod, .feat, .extra, .plan, .compare, .faq details');
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add('in');
          io.unobserve(e.target);
        }
      }
    },
    { rootMargin: '0px 0px -8% 0px' },
  );
  reveal.forEach((el) => {
    el.classList.add('reveal');
    io.observe(el);
  });
}

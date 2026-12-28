/*
 * DineLume service worker: makes the till and the back office installable and lets them open
 * without a connection. It never stores API answers: orders, bills and stock always come live
 * from the server, so nothing is ever shown out of date or sent twice.
 *   - pages:        the network first; offline, the app's own page from the cache
 *   - /assets/*:    built files with a hash in the name, kept once fetched
 *   - photos, logo: shown from the cache, refreshed in the background
 */
const CACHE = 'dinelume-v2';
// / is the website; every other page of the till is app.html (see vercel.json).
const SHELLS = ['/', '/app.html', '/manage/index.html', '/guest.html'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => Promise.all(SHELLS.map((u) => c.add(u).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const shellFor = (path) =>
  path === '/' || path === '/index.html'
    ? '/'
    : /^\/(manage|admin)(\/|$)/.test(path)
      ? '/manage/index.html'
      : /^\/(m|j|c|f)\//.test(path)
        ? '/guest.html'
        : '/app.html';

const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline</title><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#fbf7f2;color:#1e1915">
<div style="text-align:center;padding:24px"><h1 style="font-size:22px">No internet connection</h1>
<p style="color:#5b5149">DineLume will open again as soon as you are back online.</p>
<button onclick="location.reload()" style="margin-top:12px;padding:12px 22px;border:0;border-radius:12px;background:#e8590c;color:#fff;font-weight:700;font-size:16px">Try again</button></div>`;

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/^\/(api|r)\//.test(url.pathname) || url.pathname.startsWith('/api')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(shellFor(url.pathname), copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(shellFor(url.pathname));
          return cached ?? new Response(OFFLINE, { headers: { 'Content-Type': 'text/html' } });
        }),
    );
    return;
  }

  if (/\/assets\//.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ??
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  if (/\/(brand|dishes)\//.test(url.pathname) || url.pathname.endsWith('.webmanifest')) {
    event.respondWith(
      caches.match(req).then((hit) => {
        const live = fetch(req)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => hit);
        return hit ?? live;
      }),
    );
  }
});

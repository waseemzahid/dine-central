// The whole Dine Central API as one Vercel Function.
// vercel.json rewrites every /api/... request here as /api?__path=...; this puts the original
// path back so the Express routes see exactly what they would on a normal server.
// Built from server/ by `npm run build -w server` (see scripts/vercel-build.mjs).
import { createApp } from '../server/dist/app.js';

const app = createApp(); // reused while the function instance stays warm

export default function handler(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.searchParams.get('__path');
  if (path !== null) {
    url.searchParams.delete('__path');
    const query = url.searchParams.toString();
    req.url = `/api/${path.replace(/^\/+/, '')}${query ? `?${query}` : ''}`;
  }
  return app(req, res);
}

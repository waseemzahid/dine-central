// Vercel build: the till + back office (static files) and the API (one serverless function).
//   1. web-dist/                    till, kitchen display, sign-in, /manage/ back office, /admin super admin
//   2. server/dist/                 the Express API that api/index.mjs serves
//   3. prisma migrate deploy        brings the Neon database up to date (skipped without a URL)
import { execSync } from 'node:child_process';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

run('node scripts/build-web.mjs');
run('npm run build -w server');

if (process.env.DIRECT_URL || process.env.DATABASE_URL) {
  // Migrations use the direct (non-pooled) connection; see server/prisma.config.ts.
  run('npm run migrate:deploy -w server');
} else {
  console.warn('\nDATABASE_URL is not set: skipping database migrations.');
}

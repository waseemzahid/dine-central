// Builds the till and the back office into one folder for a static host (Vercel):
//   web-dist/         the till, kitchen display and sign-in   (apps/pos)
//   web-dist/admin/   the back office                         (apps/admin, built with base /admin/)
import { execSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

run('npm run build -w packages/shared');
run('npm run build -w apps/pos');
run('npm run build -w apps/admin');

rmSync('web-dist', { recursive: true, force: true });
cpSync('apps/pos/dist', 'web-dist', { recursive: true });
cpSync('apps/admin/dist', 'web-dist/admin', { recursive: true });
console.log('\nweb-dist ready: till at /, back office at /admin/');

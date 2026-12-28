// Builds the till and the back office into one folder for a static host (Vercel):
//   web-dist/         the website at / (index.html), and the till, kitchen display and
//                     sign-in (app.html, every other address)   (apps/pos)
//   web-dist/manage/  the owners' back office, and the super-admin panel that vercel.json
//                     also serves at /admin              (apps/admin, built with base /manage/)
import { execSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

run('npm run build -w packages/shared');
run('npm run build -w apps/pos');
run('npm run build -w apps/admin');

rmSync('web-dist', { recursive: true, force: true });
cpSync('apps/pos/dist', 'web-dist', { recursive: true });
cpSync('apps/admin/dist', 'web-dist/manage', { recursive: true });
console.log(
  '\nweb-dist ready: website at /, till at /pos, back office at /manage/, super admin at /admin',
);

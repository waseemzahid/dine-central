// Runs before `npm run dev`. If an earlier run is still holding the ports, say so plainly
// instead of letting the API and Vite crash with EADDRINUSE / "another Vite dev process".
import { execSync } from 'node:child_process';
import net from 'node:net';

const PORTS = { 4000: 'API', 5173: 'POS (the address everyone opens)', 5174: 'back office' };

const tryListen = (port, host) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', (e) => resolve(e.code === 'EADDRINUSE'));
    s.once('listening', () => s.close(() => resolve(false)));
    s.listen(port, host);
  });
// Vite listens on localhost (often IPv6 ::1 only), the API on every address: check each.
const busy = async (port) =>
  (await tryListen(port)) || (await tryListen(port, '::1')) || (await tryListen(port, '127.0.0.1'));

function pidOn(port) {
  if (process.platform !== 'win32') return null;
  try {
    const line = execSync(`netstat -ano | findstr LISTENING | findstr :${port}`, {
      encoding: 'utf8',
    })
      .split('\n')
      .find((l) => l.trim().split(/\s+/)[1]?.endsWith(`:${port}`));
    return line?.trim().split(/\s+/).pop() ?? null;
  } catch {
    return null;
  }
}

const taken = [];
for (const [port, what] of Object.entries(PORTS)) {
  if (await busy(Number(port))) taken.push({ port, what, pid: pidOn(port) });
}

if (taken.length) {
  console.error('\nDine Central is already running (or something else uses its ports):');
  for (const t of taken) console.error(`  :${t.port}  ${t.what}${t.pid ? `  (PID ${t.pid})` : ''}`);
  console.error(
    '\nClose the other terminal running `npm run dev` (Ctrl+C there), then run it again.' +
      (process.platform === 'win32'
        ? `\nOr stop them from here: taskkill /F /T /PID ${taken
            .map((t) => t.pid)
            .filter(Boolean)
            .join(' /PID ')}`
        : '') +
      '\n',
  );
  process.exit(1);
}

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/** The one address everyone uses. This server sits behind it at /manage (and /admin). */
const TILL_URL = process.env.TILL_URL ?? 'http://localhost:5173';

/**
 * Someone opened this server directly (an old bookmark to :5174). Pages are sent to the same
 * path on the shared address instead, so there is only ever one URL and one sign-in.
 * Requests forwarded by the till's server keep its Host header, so they pass straight through.
 */
const sendToSharedAddress = (port: number): Plugin => ({
  name: 'dine:send-to-shared-address',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const direct = [`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host ?? '');
      const page = req.headers.accept?.includes('text/html');
      if (!direct || !page) return next();
      const path = /^\/(manage|admin)/.test(req.url ?? '') ? req.url : '/manage/';
      res.statusCode = 302;
      res.setHeader('Location', `${TILL_URL}${path}`);
      res.end();
    });
  },
});

/**
 * Restaurant owners' back office is served under /manage on the same address as the till, so
 * everyone uses one URL. The same build also answers /admin, where it shows only DineLume's
 * super-admin panel. In development the till's server (5173) forwards both here; in production
 * the web server serves this build under /manage/ and sends /admin to it too.
 */
export default defineConfig({
  base: '/manage/',
  plugins: [react(), tailwindcss(), sendToSharedAddress(5174)],
  resolve: {
    // Use the shared package's TypeScript source directly: edits show up without a rebuild.
    alias: {
      '@dine/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5174,
    strictPort: true,
    // API_URL lets a second API (e.g. one on the test database) sit behind the same app.
    proxy: { '/api': process.env.API_URL ?? 'http://localhost:4000' },
  },
});

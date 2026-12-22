import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const API = process.env.API_URL ?? 'http://localhost:4000';

/**
 * Guest pages (Days 31-35: QR menu, loyalty join and card, feedback) are a bundle of their own,
 * guest.html. In development their addresses are served from it, as vercel.json does live.
 */
const GUEST_PAGE = /^\/(m|j|c|f)\/[\w-]+\/?(\?.*)?$/;
const guestPages = (): Plugin => ({
  name: 'guest-pages',
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url && GUEST_PAGE.test(req.url)) req.url = '/guest.html';
      next();
    });
  },
});

export default defineConfig({
  plugins: [guestPages(), react(), tailwindcss()],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        guest: fileURLToPath(new URL('./guest.html', import.meta.url)),
      },
    },
  },
  resolve: {
    // Use the shared package's TypeScript source directly: edits show up without a rebuild.
    alias: {
      '@dine/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    // API_URL lets a second API (e.g. one on the test database) sit behind the same app.
    // ws: true carries the Socket.IO connection (/api/socket.io) through the same proxy.
    proxy: {
      '/api': { target: API, ws: true },
      // Short receipt links shared by WhatsApp / SMS: /r/<token> is the PDF from the API.
      // (On Vercel, vercel.json rewrites the same path.)
      '^/r/[\\w-]+$': {
        target: API,
        rewrite: (path) => path.replace(/^\/r\//, '/api/public/receipts/'),
      },
      // One address for everyone: the owners' back office (its own Vite server) at /manage,
      // and DineLume's super-admin panel at /admin, which is the same app's page.
      '/manage': { target: process.env.ADMIN_URL ?? 'http://localhost:5174', ws: true },
      '/admin': {
        target: process.env.ADMIN_URL ?? 'http://localhost:5174',
        rewrite: () => '/manage/',
      },
    },
  },
});

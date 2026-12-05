import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const API = process.env.API_URL ?? 'http://localhost:4000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
      // One address for everyone: the back office (its own Vite server) appears at /admin.
      '/admin': { target: process.env.ADMIN_URL ?? 'http://localhost:5174', ws: true },
    },
  },
});

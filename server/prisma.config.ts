import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx --conditions=source prisma/seed.ts',
  },
  datasource: {
    // `prisma generate` runs on every install (also on Vercel, which never touches the
    // database), so a missing URL must not stop it. Migrate and seed still need the real one.
    // DIRECT_URL (Neon without "-pooler") is preferred: migrations need a direct connection.
    url:
      process.env.DIRECT_URL ??
      process.env.DATABASE_URL ??
      'postgresql://not-set@localhost:5432/not-set',
  },
});

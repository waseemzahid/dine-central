import { execSync } from 'node:child_process';

/** Brings the test database to the latest migration before any test runs. */
export default function setup() {
  const url =
    process.env.TEST_DATABASE_URL ??
    'postgresql://dine:dine@localhost:5432/dine_central_test?schema=public';
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    stdio: 'pipe',
  });
}

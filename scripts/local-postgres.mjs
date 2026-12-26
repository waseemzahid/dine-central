// Runs a real PostgreSQL server for development without Docker.
// Data lives in ./.pgdata. Credentials match server/.env.example.
// Usage: npm run db:local   (leave it running; Ctrl+C to stop)
//
// The server is started through pg_ctl, not directly: on Windows pg_ctl drops
// administrator rights, which PostgreSQL insists on.
import EmbeddedPostgres from 'embedded-postgres';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import pg from 'pg';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dataDir = fileURLToPath(new URL('../.pgdata', import.meta.url));
const port = Number(process.env.PGPORT ?? 5432);
const user = 'dine';
const password = 'dine';

const require = createRequire(import.meta.url);
const platformPkg = `@embedded-postgres/${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
const binDir = join(dirname(require.resolve(platformPkg)), '..', 'native', 'bin');
const bin = (name) => join(binDir, process.platform === 'win32' ? `${name}.exe` : name);

if (!existsSync(join(dataDir, 'PG_VERSION'))) {
  console.log('First run: creating the database cluster in .pgdata ...');
  await new EmbeddedPostgres({
    databaseDir: dataDir,
    user,
    password,
    port,
    persistent: true,
  }).initialise();
}

const status = spawnSync(bin('pg_ctl'), ['status', '-D', dataDir]);
if (status.status !== 0) {
  execFileSync(
    bin('pg_ctl'),
    ['start', '-w', '-D', dataDir, '-l', join(dataDir, 'server.log'), '-o', `-p ${port}`],
    { stdio: 'inherit' },
  );
} else {
  console.log('PostgreSQL was already running.');
}

const admin = new pg.Client({ host: 'localhost', port, user, password, database: 'postgres' });
await admin.connect();
// UTF-8 always: Arabic, Urdu and Hindi menus need it (a Windows cluster defaults to WIN1252).
const create = (db) =>
  admin.query(
    `CREATE DATABASE ${db} ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`,
  );
for (const db of ['dine_central', 'dine_central_test']) {
  const { rows } = await admin.query(
    'SELECT pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = $1',
    [db],
  );
  if (!rows.length) {
    await create(db);
    console.log(`Created database ${db}`);
  } else if (rows[0].enc !== 'UTF8') {
    if (db === 'dine_central_test') {
      // The tests rebuild it from the migrations, so nothing is lost.
      await admin.query(`DROP DATABASE ${db} WITH (FORCE)`);
      await create(db);
      console.log(`Recreated ${db} as UTF-8`);
    } else {
      console.warn(
        `${db} is ${rows[0].enc}, not UTF-8: Arabic, Urdu and Hindi text cannot be saved in it. ` +
          'When its data is not needed, drop it and run db:local again, then migrate and seed.',
      );
    }
  }
}
await admin.end();

console.log(
  `PostgreSQL running on localhost:${port} (user ${user} / password ${password}). Ctrl+C to stop.`,
);

const stop = () => {
  spawnSync(bin('pg_ctl'), ['stop', '-D', dataDir, '-m', 'fast'], { stdio: 'inherit' });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30); // keep running until stopped

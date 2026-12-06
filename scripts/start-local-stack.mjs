import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);
const EmbeddedPostgres = require('embedded-postgres').default;

const rootDir = path.resolve(__dirname, '..');
const pgDir = path.join(rootDir, 'prisma', 'dev-pgdata');
const legacyDbName = 'social_intelligence_os';
const dbName = 'social_intelligence_os_utf8';
const dbUrl =
  `postgresql://sio_user:sio_password@127.0.0.1:5432/${dbName}?schema=public`;

async function main() {
  const isFirstInit = !fs.existsSync(path.join(pgDir, 'PG_VERSION'));
  const pg = new EmbeddedPostgres({
    databaseDir: pgDir,
    user: 'sio_user',
    password: 'sio_password',
    port: 5432,
    persistent: true,
    // Explicit encoding is essential on Windows, where the process locale may
    // otherwise initialize PostgreSQL with WIN1252.
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
  });

  if (isFirstInit) {
    console.log('[SIO] Initializing PostgreSQL data directory...');
    await pg.initialise();
  }
  console.log('[SIO] Starting PostgreSQL on 127.0.0.1:5432...');
  await pg.start();

  if (isFirstInit) {
    await pg.createDatabase(dbName);
  }

  // initdb flags only apply to new clusters. Existing clusters retain their
  // original database; migrate its data into a separate UTF-8 database.
  const dbCheck = pg.getPgClient('postgres', '127.0.0.1');
  await dbCheck.connect();
  let availableDatabases;
  try {
    const result = await dbCheck.query(
      'SELECT datname, pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = ANY($1)',
      [[legacyDbName, dbName]]
    );
    availableDatabases = new Map(result.rows.map((row) => [row.datname, row.encoding]));
    if (!availableDatabases.has(dbName)) {
      await dbCheck.query(
        `CREATE DATABASE "${dbName}" WITH TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`
      );
      console.log(`[SIO] Created UTF-8 database ${dbName}.`);
    }
  } finally {
    await dbCheck.end();
  }
  if (availableDatabases.get(dbName) && availableDatabases.get(dbName) !== 'UTF8') {
    await pg.stop();
    throw new Error(
      `The migration target ${dbName} uses ${availableDatabases.get(dbName)} instead of UTF8. ` +
        `The original database and data directory at ${pgDir} were left untouched.`
    );
  }

  console.log('[SIO] Pushing Prisma schema and seeding RBAC metadata...');
  const env = {
    ...process.env,
    DATABASE_URL: dbUrl,
    AI_SERVICE_URL: 'http://127.0.0.1:8000',
    AI_SERVICE_API_KEY: process.env.AI_SERVICE_API_KEY || 'change-this-internal-ai-service-key',
    NEXT_PUBLIC_API_URL: 'http://localhost:4000',
  };

  const engineDll = path.join(
    rootDir,
    'node_modules',
    '.prisma',
    'client',
    process.platform === 'win32' ? 'query_engine-windows.dll.node' : 'libquery_engine-debian-openssl-3.0.x.so.node'
  );
  if (process.platform !== 'win32' || !fs.existsSync(engineDll)) {
    execSync('npx prisma generate --schema=prisma/schema.prisma', {
      cwd: rootDir,
      env,
      stdio: 'inherit',
    });
  }
  execSync('npx prisma db push --schema=prisma/schema.prisma --skip-generate', {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });
  if (!isFirstInit && availableDatabases.has(legacyDbName)) {
    execSync('node scripts/migrate-db-encoding.mjs', {
      cwd: rootDir,
      env: { ...env, SIO_SOURCE_DATABASE_URL: `postgresql://sio_user:sio_password@127.0.0.1:5432/${legacyDbName}` },
      stdio: 'inherit',
    });
  }
  execSync('node scripts/ensure-db-role.mjs', {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });
  execSync('npx tsx prisma/seed.ts', {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });

  const pyExe = path.join(rootDir, 'ai-service', '.venv', 'Scripts', 'python.exe');
  const pythonCmd = fs.existsSync(pyExe) ? pyExe : 'python';

  const aiProc = spawn(
    pythonCmd,
    ['-m', 'uvicorn', 'app.main:app', '--host', '0.0.0.0', '--port', '8000'],
    { cwd: path.join(rootDir, 'ai-service'), env, stdio: 'inherit' }
  );

  const backendProc = spawn('node', ['backend/dist/server.js'], {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });

  const workerProc = spawn('node', ['workers/dist/worker.js'], {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });

  const nextCli = path.join(rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  const frontendProc = spawn(process.execPath, [nextCli, 'start', '-p', '3000'], {
    cwd: path.join(rootDir, 'frontend'),
    env,
    stdio: 'inherit',
  });

  console.log('\n[SIO] Services running:');
  console.log('  - Frontend UI : http://localhost:3000');
  console.log('  - Backend API : http://localhost:4000/api/docs');
  console.log('  - Worker Health: http://localhost:4010/health');
  console.log('  - AI Service  : http://localhost:8000/health');
  console.log(`  - PostgreSQL  : postgresql://sio_user@127.0.0.1:5432/${dbName}\n`);

  const shutdown = async () => {
    aiProc.kill();
    backendProc.kill();
    workerProc.kill();
    frontendProc.kill();
    await pg.stop();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error('[SIO] Failed to start local stack:', err);
  process.exit(1);
});

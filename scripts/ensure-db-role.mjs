import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PrismaClient } from '@prisma/client';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function parseEnvDatabaseUrl() {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return null;
  const content = fs.readFileSync(envPath, 'utf8');
  const match = content.match(/^DATABASE_URL=(.+)$/m);
  if (!match) return null;
  const raw = match[1].trim().replace(/^["']|["']$/g, '');
  try {
    const parsed = new URL(raw);
    return {
      username: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: parsed.pathname.replace(/^\//, ''),
    };
  } catch {
    return null;
  }
}

async function main() {
  const target = parseEnvDatabaseUrl();
  if (!target || !target.username) {
    console.log('No DATABASE_URL credentials found in .env');
    return;
  }

  const sioUrl =
    process.env.DATABASE_URL ||
    'postgresql://sio_user:sio_password@127.0.0.1:5432/social_intelligence_os_utf8?schema=public';
  const prisma = new PrismaClient({ datasources: { db: { url: sioUrl } } });
  try {
    const safeUser = target.username.replace(/"/g, '""');
    const safePass = target.password.replace(/'/g, "''");
    await prisma.$executeRawUnsafe(
      `DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${target.username.replace(/'/g, "''")}') THEN
          CREATE ROLE "${safeUser}" WITH SUPERUSER CREATEDB LOGIN PASSWORD '${safePass}';
        ELSE
          ALTER ROLE "${safeUser}" WITH SUPERUSER CREATEDB LOGIN PASSWORD '${safePass}';
        END IF;
      END $$;`
    );
    console.log(`PostgreSQL superuser role "${target.username}" synchronized with .env`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

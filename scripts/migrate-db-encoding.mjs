import { Client } from 'pg';

const sourceUrl = process.env.SIO_SOURCE_DATABASE_URL;
const targetUrl = process.env.DATABASE_URL?.replace(/\?schema=public$/, '');
if (!sourceUrl || !targetUrl) {
  throw new Error('SIO_SOURCE_DATABASE_URL and DATABASE_URL are required for the UTF-8 data migration.');
}

const source = new Client({ connectionString: sourceUrl, client_encoding: 'UTF8' });
const target = new Client({ connectionString: targetUrl, client_encoding: 'UTF8' });
const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;

async function main() {
  await source.connect();
  await target.connect();

  const marker = await target.query(
    "SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = current_database()"
  );
  if (marker.rows[0].comment === 'SIO_UTF8_MIGRATION_COMPLETE_V1') {
    console.log('[SIO] UTF-8 database migration was already completed.');
    return;
  }

  const sourceTables = await source.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_sio_encoding_migration' ORDER BY tablename"
  );
  const targetTables = await target.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_sio_encoding_migration'"
  );
  const targetNames = new Set(targetTables.rows.map((row) => row.tablename));
  const tables = sourceTables.rows.map((row) => row.tablename).filter((name) => targetNames.has(name));

  for (const table of targetNames) {
    const count = await target.query(`SELECT count(*)::bigint AS n FROM public.${quote(table)}`);
    if (BigInt(count.rows[0].n) !== 0n) {
      throw new Error(`UTF-8 migration target table ${table} already contains data; source was not copied or changed.`);
    }
  }

  await target.query('BEGIN');
  try {
    await target.query("SET LOCAL session_replication_role = 'replica'");
    for (const table of tables) {
      let offset = 0;
      let copied = 0;
      while (true) {
        const batch = await source.query(
          `SELECT to_jsonb(row_data) AS row_data FROM public.${quote(table)} AS row_data LIMIT 500 OFFSET $1`,
          [offset]
        );
        if (batch.rowCount === 0) break;
        const rows = batch.rows.map((item) => item.row_data);
        await target.query(
          `INSERT INTO public.${quote(table)} SELECT * FROM jsonb_populate_recordset(NULL::public.${quote(table)}, $1::jsonb)`,
          [JSON.stringify(rows)]
        );
        copied += rows.length;
        offset += rows.length;
      }
      console.log(`[SIO] Migrated ${copied} rows from ${table}.`);
    }

    const dbName = (await target.query('SELECT current_database() AS name')).rows[0].name;
    await target.query(
      `COMMENT ON DATABASE ${quote(dbName)} IS 'SIO_UTF8_MIGRATION_COMPLETE_V1'`
    );
    await target.query('COMMIT');
  } catch (error) {
    await target.query('ROLLBACK').catch(() => {});
    throw error;
  }
  console.log('[SIO] Existing data was copied. The original database remains unchanged.');
}

main()
  .catch((error) => {
    console.error('[SIO] UTF-8 database migration failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([source.end(), target.end()]);
  });

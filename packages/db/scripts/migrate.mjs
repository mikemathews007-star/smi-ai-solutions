#!/usr/bin/env node
// Minimal, dependency-light migration runner.
//
// * Applies migrations/NNNN_name.sql in lexical order, each in its own transaction.
// * Records version + SHA-256 checksum in app.schema_migrations.
// * Refuses to run if an already-applied migration file was edited (checksum
//   mismatch). Migrations are immutable once applied; write a new one instead.
// * Takes a transaction-level advisory lock so two deploys cannot migrate at once.
//
// Usage:
//   DATABASE_URL=postgres://... node scripts/migrate.mjs            # apply pending
//   DATABASE_URL=postgres://... node scripts/migrate.mjs --status   # list state
//
// On Supabase, the same files can instead be copied into supabase/migrations and
// applied with the Supabase CLI; see docs/architecture/DATABASE.md.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(here, '..', 'migrations');
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const LOCK_KEY = 727_001; // arbitrary constant shared by all runners

export async function loadMigrations(dir = MIGRATIONS_DIR) {
  const files = (await readdir(dir)).filter((f) => FILE_PATTERN.test(f)).sort();
  const seen = new Set();
  const migrations = [];
  for (const file of files) {
    const [, version, name] = file.match(FILE_PATTERN);
    if (seen.has(version)) throw new Error(`duplicate migration version ${version}`);
    seen.add(version);
    const sql = await readFile(join(dir, file), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    migrations.push({ version, name, file, sql, checksum });
  }
  return migrations;
}

async function ensureLedger(client) {
  await client.query(`
    create schema if not exists app;
    create table if not exists app.schema_migrations (
      version     text primary key,
      name        text not null,
      checksum    text not null,
      applied_at  timestamptz not null default now()
    );
  `);
}

async function appliedMap(client) {
  const { rows } = await client.query('select version, name, checksum, applied_at from app.schema_migrations');
  return new Map(rows.map((r) => [r.version, r]));
}

/** Applies pending migrations. Returns the list of versions applied. */
export async function migrate(connectionString, { dir = MIGRATIONS_DIR, log = () => {} } = {}) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await ensureLedger(client);
    const migrations = await loadMigrations(dir);
    const applied = await appliedMap(client);

    for (const m of migrations) {
      const prior = applied.get(m.version);
      if (prior && prior.checksum !== m.checksum) {
        throw new Error(
          `migration ${m.file} was modified after it was applied (checksum mismatch). ` +
            'Applied migrations are immutable; add a new migration instead.',
        );
      }
    }

    const done = [];
    for (const m of migrations) {
      if (applied.has(m.version)) continue;
      await client.query('begin');
      try {
        await client.query('select pg_advisory_xact_lock($1)', [LOCK_KEY]);
        // Another runner may have applied it while we waited for the lock.
        const { rowCount } = await client.query('select 1 from app.schema_migrations where version = $1', [m.version]);
        if (rowCount === 0) {
          await client.query('set local search_path = public, extensions');
          await client.query(m.sql);
          await client.query('insert into app.schema_migrations (version, name, checksum) values ($1, $2, $3)', [
            m.version,
            m.name,
            m.checksum,
          ]);
          done.push(m.version);
          log(`applied ${m.file}`);
        }
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        err.message = `${m.file}: ${err.message}`;
        throw err;
      }
    }
    return done;
  } finally {
    await client.end();
  }
}

export async function status(connectionString, { dir = MIGRATIONS_DIR } = {}) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await ensureLedger(client);
    const applied = await appliedMap(client);
    return (await loadMigrations(dir)).map((m) => {
      const a = applied.get(m.version);
      return {
        file: m.file,
        state: !a ? 'pending' : a.checksum === m.checksum ? 'applied' : 'MODIFIED',
        appliedAt: a?.applied_at ?? null,
      };
    });
  } finally {
    await client.end();
  }
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(2);
  }
  try {
    if (process.argv.includes('--status')) {
      console.table(await status(url));
    } else {
      const done = await migrate(url, { log: console.log });
      console.log(done.length ? `${done.length} migration(s) applied` : 'database is up to date');
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

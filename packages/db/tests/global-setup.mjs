// Creates a throwaway database, applies all migrations, and drops it afterwards.
// Requires a PostgreSQL 15+ server. Set TEST_ADMIN_DATABASE_URL to a role that can
// CREATE DATABASE (default: local postgres/postgres).
import pg from 'pg';
import { migrate } from '../scripts/migrate.mjs';

export const ADMIN_URL =
  process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

export function urlFor(dbName) {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${dbName}`;
  return u.toString();
}

export async function createDatabase(name) {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${name}`);
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  return urlFor(name);
}

export async function dropDatabase(name) {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${name} with (force)`);
  } finally {
    await admin.end();
  }
}

export default async function setup({ provide }) {
  const name = `arb_test_${process.pid}_${Date.now()}`;
  const url = await createDatabase(name);
  await migrate(url);
  provide('databaseUrl', url);
  return async () => {
    if (!process.env.KEEP_TEST_DB) await dropDatabase(name);
  };
}

import 'server-only';
import pg from 'pg';
import { getEnv } from '@/lib/env';

// The web server connects as a role with no table privileges of its own. Every
// query runs inside withUser()/withAnon(), which switches to the Supabase
// `authenticated`/`anon` role for one transaction and sets the JWT claims that
// the RLS policies read. Forgetting to do so fails closed (permission denied).

const globalForPg = globalThis as unknown as { __platformPool?: pg.Pool };

function pool(): pg.Pool {
  globalForPg.__platformPool ??= new pg.Pool({
    connectionString: getEnv().DATABASE_URL,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  return globalForPg.__platformPool;
}

export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T | undefined>;
  /** Number of rows affected by an INSERT/UPDATE/DELETE. */
  exec(text: string, params?: unknown[]): Promise<number>;
}

function wrap(client: pg.PoolClient): Sql {
  return {
    query: async (text, params) => (await client.query(text, params)).rows,
    one: async (text, params) => (await client.query(text, params)).rows[0],
    exec: async (text, params) => (await client.query(text, params)).rowCount ?? 0,
  };
}

async function inTransaction<T>(role: 'anon' | 'authenticated', claims: object | null, fn: (sql: Sql) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query('begin');
    await client.query("select set_config('request.jwt.claims', $1, true)", [claims ? JSON.stringify(claims) : '']);
    await client.query(role === 'anon' ? 'set local role anon' : 'set local role authenticated');
    const result = await fn(wrap(client));
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface DbUser {
  id: string;
  email: string;
}

/** Runs fn in one transaction as the given (already verified) user; RLS applies. */
export function withUser<T>(user: DbUser, fn: (sql: Sql) => Promise<T>): Promise<T> {
  return inTransaction('authenticated', { sub: user.id, email: user.email, role: 'authenticated' }, fn);
}

/** Runs fn as an anonymous visitor (public reference data only). */
export function withAnon<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
  return inTransaction('anon', null, fn);
}

/**
 * A raw server-side connection for code that manages its own transaction and
 * role (the marketplace cache writer). Never exposed to request input.
 */
export async function withServerClient<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

/** Maps PostgreSQL errors to safe, user-facing categories. */
export type DbErrorKind = 'permission' | 'conflict' | 'invalid' | 'limit' | 'feature' | 'unknown';

export function classifyDbError(err: unknown): DbErrorKind {
  const code = (err as { code?: string } | null)?.code;
  if (code === 'PLN01') return 'limit';                       // plan limit reached (0015)
  if (code === 'PLN02') return 'feature';                     // feature not in plan (0015)
  if (code === '42501') return 'permission';                    // insufficient_privilege / RLS
  if (code === '23505' || code === '23P01') return 'conflict';  // unique / exclusion
  if (code && ['23503', '23514', '22P02', '22023', '23502'].includes(code)) return 'invalid';
  return 'unknown';
}

/** Message key for an error kind not handled more specifically by the caller. */
export function dbErrorKey(kind: DbErrorKind): string {
  if (kind === 'permission') return 'common.noPermission';
  if (kind === 'limit') return 'billing.limitReached';
  if (kind === 'feature') return 'billing.featureNotInPlan';
  return 'common.unknownError';
}

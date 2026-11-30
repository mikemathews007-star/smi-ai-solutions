// Structural guarantees: migrations, RLS coverage, privileges, function hardening.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrate, status } from '../scripts/migrate.mjs';
import { createDatabase, dropDatabase } from './global-setup.mjs';
import { tx } from './helpers.mjs';

describe('migration runner', () => {
  it('applies all migrations to an empty database, is idempotent, and rejects edited migrations', async () => {
    const name = `arb_mig_${process.pid}_${Date.now()}`;
    const url = await createDatabase(name);
    const dir = await mkdtemp(join(tmpdir(), 'migrations-'));
    try {
      await cp(MIGRATIONS_DIR, dir, { recursive: true });
      const first = await migrate(url, { dir });
      expect(first.length).toBeGreaterThanOrEqual(8);
      expect(await migrate(url, { dir })).toEqual([]);
      expect((await status(url, { dir })).every((m) => m.state === 'applied')).toBe(true);

      const file = join(dir, '0001_foundation.sql');
      await writeFile(file, (await readFile(file, 'utf8')) + '\n-- edited\n');
      await expect(migrate(url, { dir })).rejects.toThrow(/checksum mismatch/);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await dropDatabase(name);
    }
  });
});

describe('row-level security coverage', () => {
  it('has RLS enabled on every table in the public schema', () =>
    tx(async (db) => {
      const missing = await db.q(`
        select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
        order by 1`);
      expect(missing).toEqual([]);
    }));

  it('creates all tables required by the design', () =>
    tx(async (db) => {
      const tables = (await db.q("select tablename from pg_tables where schemaname = 'public'")).map((r) => r.tablename);
      for (const t of [
        'users', 'businesses', 'business_memberships', 'countries', 'currencies', 'retailers', 'retail_locations',
        'products', 'product_identifiers', 'product_prices', 'marketplace_listings', 'marketplace_sales_observations',
        'sourcing_opportunities', 'watchlists', 'watchlist_items', 'inventory_items', 'inventory_movements',
        'purchases', 'purchase_lines', 'sales', 'sale_lines', 'expenses', 'subscriptions', 'notifications',
        'integration_logs', 'locales', 'fx_rates', 'addresses', 'marketplaces',
        'business_sourcing_countries', 'business_marketplaces', 'business_fee_profiles', 'profit_calculations', 'discoveries', 'discovery_reports', 'billing_invoices', 'ebay_account_deletions', 'price_alerts', 'business_sourcing_defaults', 'product_categories',
      ]) {
        expect(tables, t).toContain(t);
      }
    }));

  it('gives anon read access only to public reference data', () =>
    tx(async (db) => {
      const rows = await db.q(`
        select table_name, privilege_type from information_schema.role_table_grants
        where grantee = 'anon' and table_schema = 'public' order by 1, 2`);
      const allowed = new Set(['currencies', 'locales', 'countries', 'country_subdivisions', 'marketplaces', 'plans', 'plan_prices']);
      for (const r of rows) {
        expect(allowed.has(r.table_name), `anon has ${r.privilege_type} on ${r.table_name}`).toBe(true);
        expect(r.privilege_type).toBe('SELECT');
      }
    }));

  it('gives authenticated no write access to global reference/catalog/market tables', () =>
    tx(async (db) => {
      const rows = await db.q(`
        select table_name, privilege_type from information_schema.role_table_grants
        where grantee = 'authenticated' and table_schema = 'public'
          and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
          and table_name = any($1)`,
        [[
          'currencies', 'countries', 'locales', 'marketplaces', 'fx_rates', 'retailers', 'retailer_markets',
          'products', 'product_identifiers', 'marketplace_listings', 'marketplace_listing_stats',
          'integration_authorizations', 'subscriptions', 'billing_accounts', 'plans', 'plan_prices',
          'role_permissions', 'audit_log', 'integration_logs', 'stripe_events',
        ]]);
      expect(rows).toEqual([]);
    }));

  it('pins search_path on every SECURITY DEFINER function', () =>
    tx(async (db) => {
      const rows = await db.q(`
        select n.nspname || '.' || p.proname as fn
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prosecdef and n.nspname in ('public', 'app')
          and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`);
      expect(rows).toEqual([]);
    }));

  it('does not let PUBLIC or anon execute privileged helper functions', () =>
    tx(async (db) => {
      const rows = await db.q(`
        select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'app') and p.prosecdef
          and (has_function_privilege('anon', p.oid, 'execute'))`);
      expect(rows).toEqual([]);
    }));
});

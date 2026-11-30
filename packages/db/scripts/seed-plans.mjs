#!/usr/bin/env node
// Loads the plan catalogue (seeds/billing-plans.json) into plans / plan_prices.
// Idempotent: upserts plans; a price whose amount changed is deactivated and a
// new row is added (history is kept); prices no longer in the file are deactivated.
//
//   DATABASE_URL=postgres://... node scripts/seed-plans.mjs [path/to/plans.json]
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? join(here, '..', 'seeds', 'billing-plans.json');
const { plans } = JSON.parse(await readFile(file, 'utf8'));

function toMinor(amount, minorUnit) {
  if (!/^\d{1,9}(\.\d{1,4})?$/.test(amount)) throw new Error(`invalid amount ${amount}`);
  const [i, f = ''] = amount.split('.');
  if (f.replace(/0+$/, '').length > minorUnit) throw new Error(`${amount} has more decimals than the currency allows`);
  return BigInt(i + f.padEnd(minorUnit, '0').slice(0, minorUnit));
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query('begin');
  if (plans.filter((p) => p.isDefault).length !== 1) throw new Error('exactly one plan must be the default');
  await client.query('update plans set is_default = false where is_default');
  for (const p of plans) {
    await client.query(
      `insert into plans (code, name, description, entitlements, is_active, sort_order, trial_days, is_default)
       values ($1, $2, $3, $4, true, $5, $6, $7)
       on conflict (code) do update set name = excluded.name, description = excluded.description, entitlements = excluded.entitlements,
         is_active = true, sort_order = excluded.sort_order, trial_days = excluded.trial_days, is_default = excluded.is_default`,
      [p.code, p.name, p.description ?? null, JSON.stringify({ limits: p.limits ?? {}, features: p.features ?? {} }), p.sortOrder ?? 0, p.trialDays ?? 0, Boolean(p.isDefault)],
    );
    const keep = [];
    for (const price of p.prices ?? []) {
      const { rows: [cur] } = await client.query('select minor_unit from currencies where code = $1', [price.currency]);
      if (!cur) throw new Error(`unknown currency ${price.currency}`);
      const minor = toMinor(price.amount, cur.minor_unit).toString();
      const { rows: [existing] } = await client.query(
        `select id, unit_amount_minor::text as amount from plan_prices where plan_code = $1 and currency_code = $2 and billing_interval = $3 and is_active`,
        [p.code, price.currency, price.interval],
      );
      if (existing && existing.amount === minor) {
        await client.query('update plan_prices set stripe_price_id = coalesce($2, stripe_price_id), approved_at = $3 where id = $1', [
          existing.id, price.stripePriceId ?? null, price.approvedAt ?? null,
        ]);
        keep.push(existing.id);
        continue;
      }
      if (existing) await client.query('update plan_prices set is_active = false where id = $1', [existing.id]);
      const { rows: [row] } = await client.query(
        `insert into plan_prices (plan_code, currency_code, billing_interval, unit_amount_minor, stripe_price_id, approved_at)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [p.code, price.currency, price.interval, minor, price.stripePriceId ?? null, price.approvedAt ?? null],
      );
      keep.push(row.id);
    }
    await client.query('update plan_prices set is_active = false where plan_code = $1 and is_active and not (id = any($2::uuid[]))', [p.code, keep]);
  }
  await client.query('update plans set is_active = false where not (code = any($1::text[]))', [plans.map((p) => p.code)]);
  await client.query('commit');
  console.log(`seeded ${plans.length} plans`);
} catch (err) {
  await client.query('rollback');
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}

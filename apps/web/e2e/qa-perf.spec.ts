// Launch-readiness QA: page timings with a realistic data volume for one business.
// Opt-in (QA_PERF=1). Data is synthetic and inserted directly for speed.
import { expect, test } from '@playwright/test';
import { adminQuery, newOnboardedUser, startTrial } from './helpers';

test.skip(!process.env.QA_PERF, 'set QA_PERF=1 to run the volume test');

test('volume: 2,000 lots, 3,000 sales, 6,000 price observations', async ({ page }) => {
  test.setTimeout(600_000);
  const email = await newOnboardedUser(page, 'qa-perf');
  await startTrial(page, 'Business'); // unlimited lots
  const [row] = await adminQuery<{ b: string; u: string }>(
    `select m.business_id as b, m.user_id as u from business_memberships m join users x on x.id = m.user_id where x.email = $1`,
    [email],
  );
  const { b, u } = row!;
  await adminQuery(
    `with p as (insert into products (title, created_via, owner_business_id)
                select 'Perf product ' || g, 'manual', $1 from generate_series(1, 600) g returning id),
          ids as (select id, row_number() over () as n from p)
     insert into inventory_items (business_id, product_id, currency_code, unit_cost_minor, storage_location, received_at)
     select $1, ids.id, 'USD', 500 + (g % 5000), 'Shelf ' || (g % 40), now() - make_interval(days => g % 400)
     from generate_series(1, 2000) g join ids on ids.n = 1 + (g % 600)`,
    [b],
  );
  await adminQuery(
    `insert into inventory_movements (business_id, inventory_item_id, quantity_delta, reason)
     select business_id, id, 5, 'received' from inventory_items where business_id = $1`,
    [b],
  );
  await adminQuery(
    `with s as (insert into sales (business_id, channel, marketplace_id, sold_at, currency_code, item_subtotal_minor, marketplace_fees_minor, shipping_cost_minor, created_by)
                select $1, 'marketplace', 'EBAY_US', now() - make_interval(days => g % 365), 'USD', 2500 + (g % 3000), 300, 500, $2
                from generate_series(1, 3000) g returning id),
          sn as (select id, row_number() over () as n from s),
          lots as (select id, product_id, row_number() over () as n from inventory_items where business_id = $1)
     insert into sale_lines (sale_id, business_id, product_id, inventory_item_id, quantity, unit_price_minor)
     select sn.id, $1, lots.product_id, lots.id, 1, 2500 from sn join lots on lots.n = 1 + (sn.n % 2000)`,
    [b, u],
  );
  await adminQuery(
    `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor, source_type, submitted_by, observed_at)
     select $1, p.id, (select id from retailers where slug = 'the-home-depot'), 'US', 'USD', 1000 + (g % 4000), 'user_submitted', $2,
            now() - make_interval(hours => g % 300)
     from generate_series(1, 6000) g join (select id, row_number() over () as n from products where owner_business_id = $1) p on p.n = 1 + (g % 600)`,
    [b, u],
  );

  const timings: Record<string, number> = {};
  for (const route of ['/dashboard', '/inventory', '/inventory?status=all', '/sales', '/reports?period=all', '/reports?period=30', '/sourcing', '/sourcing/opportunities', '/settings/billing']) {
    await page.goto(route); // warm
    const t0 = Date.now();
    const res = await page.goto(route);
    timings[route] = Date.now() - t0;
    expect(res?.status()).toBeLessThan(400);
  }
  console.log('QA_PERF_TIMINGS', JSON.stringify(timings));
  for (const [route, ms] of Object.entries(timings)) expect(ms, route).toBeLessThan(5000);
});

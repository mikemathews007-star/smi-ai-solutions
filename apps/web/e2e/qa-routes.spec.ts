// Launch-readiness QA: every app route on every screen size — no horizontal
// scrolling, no server errors, no browser console errors. Data is synthetic.
import { expect, test } from '@playwright/test';
import { newOnboardedUser, startTrial } from './helpers';
import { rand, recordPrice, syntheticUpc } from './sourcing-helpers';

test('every route renders cleanly', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`${page.url()}: ${msg.text()}`); });
  page.on('pageerror', (err) => errors.push(`${page.url()}: ${err.message}`));

  await newOnboardedUser(page, 'qa-routes');
  // QA-04: session cookies are not readable by page scripts.
  const auth = (await page.context().cookies()).filter((c) => c.name.startsWith('sb-'));
  expect(auth.length).toBeGreaterThan(0);
  for (const c of auth) expect(c.httpOnly, c.name).toBe(true);
  expect(await page.evaluate(() => document.cookie)).not.toContain('sb-');
  await startTrial(page);
  const internet = rand(9);
  await recordPrice(page, { code: internet, title: `QA route item ${internet}`, price: '20.00', upc: syntheticUpc() });
  const product = new URL(page.url()).pathname;
  const observation = (await page.getByRole('link', { name: 'Submit as discovery' }).first().getAttribute('href'))!;
  await page.goto('/inventory/purchases/new');
  await page.locator('[data-line="0"]').getByLabel(/^Product name/).fill('QA route lot');
  await page.locator('[data-line="0"]').getByLabel(/^Unit cost/).fill('5.00');
  await page.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page).toHaveURL(/\/inventory\/purchases\/[0-9a-f-]{36}/);
  const purchase = new URL(page.url()).pathname;
  const lot = (await page.locator('main a[href^="/inventory/"]').filter({ hasText: 'QA route lot' }).first().getAttribute('href'))!;
  await page.goto(`/sales/new?item=${lot.split('/').pop()}`);
  await page.getByLabel(/^Actual sale price per unit/).fill('9.00');
  await page.getByRole('button', { name: 'Save sale' }).click();
  await expect(page).toHaveURL(/\/sales\/[0-9a-f-]{36}/);
  const sale = new URL(page.url()).pathname;

  const routes = [
    '/dashboard', '/reports', '/reports?period=all', '/sourcing', '/sourcing/opportunities', '/sourcing/record', '/sourcing/stores',
    '/sourcing/retailers', '/sourcing/marketplaces', product, `${product}/market`, observation, '/calculator', '/inventory',
    '/inventory?status=all', '/inventory/purchases', '/inventory/purchases/new', purchase, lot, '/sales', '/sales/new', sale,
    '/watchlists', '/notifications', '/settings/profile', '/settings/business', '/settings/markets', '/settings/members',
    '/settings/fees', '/settings/billing', '/businesses',
  ];
  const slow: string[] = [];
  for (const route of routes) {
    const t0 = Date.now();
    const res = await page.goto(route);
    const ms = Date.now() - t0;
    if (ms > 2500) slow.push(`${route} ${ms}ms`);
    expect(res?.status(), route).toBeLessThan(400);
    await expect(page.getByText('Application error'), route).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${route} scrolls horizontally`).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
  test.info().annotations.push({ type: 'slow routes (>2.5s)', description: slow.join(', ') || 'none' });
});

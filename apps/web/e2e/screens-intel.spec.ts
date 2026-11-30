// Opt-in visual tour: SCREENSHOTS=1 pnpm test:e2e e2e/screens-intel.spec.ts
import { expect, test } from '@playwright/test';
import { newOnboardedUser, startTrial } from './helpers';
import { rand, recordPrice, syntheticUpc } from './sourcing-helpers';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to capture screens');

test('capture sourcing intelligence', async ({ page }, info) => {
  const dir = `test-results/screens/${info.project.name}`;
  await newOnboardedUser(page, 'ishots', { name: 'Jordan Rivera', business: 'Rivera Flips' });
  await startTrial(page);
  await page.goto('/settings/fees');
  await page.getByLabel('Final value fee (%)').fill('13.25');
  await page.getByLabel('Per-order fee (USD)').fill('0.40');
  await page.getByRole('button', { name: 'Save fees' }).click();
  await expect(page.getByText('Fee settings saved.')).toBeVisible();
  const form = page.getByRole('form', { name: 'Sourcing assumptions' });
  await form.getByLabel('Typical shipping cost per item').fill('10.00');
  await form.getByLabel('Packaging per item').fill('1.00');
  await form.getByLabel('Sales tax you pay when buying (%)').fill('0');
  await form.getByRole('button', { name: 'Save assumptions' }).click();
  await expect(form.getByRole('status')).toContainText('saved');
  await page.screenshot({ path: `${dir}/50-assumptions.png`, fullPage: true });

  const code = rand(9);
  await recordPrice(page, { code, title: 'Synthetic cordless drill kit (test)', price: '59.00', upc: syntheticUpc(), shelf: 'In stock', qty: '4' });
  const product = new URL(page.url()).pathname;
  await page.screenshot({ path: `${dir}/51-product.png`, fullPage: true });
  await page.goto(`${product}/market`);
  await page.getByRole('button', { name: 'Refresh eBay listings' }).click();
  await expect(page.getByText('Listings updated from eBay.')).toBeVisible();
  await recordPrice(page, { code: rand(9), title: 'Synthetic item without market data (test)', price: '12.00' });

  await page.goto('/sourcing/opportunities');
  await page.getByText('Why this rank').first().click();
  await page.screenshot({ path: `${dir}/52-opportunities.png`, fullPage: true });

  await page.goto(product);
  await page.getByRole('link', { name: 'Submit as discovery' }).first().click();
  await page.screenshot({ path: `${dir}/53-submit.png`, fullPage: true });
  await page.getByLabel('Community').check();
  await page.getByRole('button', { name: 'Submit discovery' }).click();
  await expect(page.getByText('Discovery submitted.')).toBeVisible();
  await page.screenshot({ path: `${dir}/54-discovery.png`, fullPage: true });

  await page.goto('/watchlists');
  await page.getByLabel('Name').fill('Clearance tools');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('status')).toContainText('created');
  await page.goto(product);
  await page.getByLabel('Alert when the price is at or below').fill('50.00');
  await page.getByRole('button', { name: 'Watch', exact: true }).click();
  await expect(page.getByText('Added to watchlist.')).toBeVisible();
  await recordPrice(page, { code, price: '49.00' });
  await page.goto('/watchlists');
  await page.screenshot({ path: `${dir}/55-watchlists.png`, fullPage: true });
  await page.goto('/notifications');
  await page.screenshot({ path: `${dir}/56-notifications.png`, fullPage: true });
});

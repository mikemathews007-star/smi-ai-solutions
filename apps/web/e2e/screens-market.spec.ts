// Opt-in visual tour: SCREENSHOTS=1 pnpm test:e2e e2e/screens-market.spec.ts
import { expect, test } from '@playwright/test';
import { newOnboardedUser } from './helpers';
import { rand, recordPrice, syntheticUpc } from './sourcing-helpers';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to capture screens');

test('capture market screens', async ({ page }, info) => {
  const dir = `test-results/screens/${info.project.name}`;
  await newOnboardedUser(page, 'mshots', { name: 'Jordan Rivera', business: 'Rivera Flips' });
  await page.goto('/settings/fees');
  await page.getByLabel('Final value fee (%)').fill('13.25');
  await page.getByLabel('Per-order fee (USD)').fill('0.40');
  await page.getByRole('button', { name: 'Save fees' }).click();
  await expect(page.getByRole('status')).toContainText('saved');
  await page.screenshot({ path: `${dir}/30-fees.png`, fullPage: true });
  await recordPrice(page, { code: rand(9), title: 'Synthetic 20V drill kit (test data)', price: '59.00', upc: syntheticUpc() });
  await page.getByRole('link', { name: 'Marketplace intelligence' }).click();
  await page.getByRole('button', { name: 'Refresh eBay listings' }).click();
  await expect(page.getByText('Listings updated from eBay.')).toBeVisible();
  await page.screenshot({ path: `${dir}/31-market.png`, fullPage: true });
  await page.goto('/sourcing/marketplaces');
  await page.screenshot({ path: `${dir}/32-marketplaces.png`, fullPage: true });
});

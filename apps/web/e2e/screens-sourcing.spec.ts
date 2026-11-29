// Opt-in visual tour of the sourcing screens: SCREENSHOTS=1 pnpm test:e2e e2e/screens-sourcing.spec.ts
import { expect, test } from '@playwright/test';
import { newOnboardedUser } from './helpers';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to capture screens');

test('capture sourcing screens', async ({ page }, info) => {
  const dir = `test-results/screens/${info.project.name}`;
  const shot = (name: string) => page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
  await newOnboardedUser(page, 'shots', { name: 'Jordan Rivera', business: 'Rivera Flips' });
  const n = String(100000000 + Math.floor(Math.random() * 899999999));
  await page.goto('/sourcing/stores');
  await page.getByLabel('Store number or store page link').fill(String(1000 + Math.floor(Math.random() * 8999)));
  await page.getByLabel('Store name').fill('Willowbrook (synthetic)');
  await page.getByLabel('Street address').fill('1 Synthetic Way');
  await page.getByLabel('City').fill('Houston');
  await page.getByLabel('State').fill('TX');
  await page.getByLabel('ZIP code').fill('77070');
  await page.getByRole('button', { name: 'Add store' }).click();
  await expect(page.getByText('Store added.')).toBeVisible();
  await shot('20-stores');
  await page.goto('/sourcing/record');
  await shot('21-record');
  await page.getByLabel('Product link or number').fill(`https://www.homedepot.com/p/Synthetic-Item/${n}`);
  await page.getByLabel('Product name').fill('Synthetic 20V drill kit (test data)');
  await page.getByLabel('Store', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Price (USD)', { exact: true }).fill('129.00');
  await page.getByLabel('Regular price (USD)').fill('199.00');
  await page.getByLabel('Price type').selectOption({ label: 'Clearance' });
  await page.getByLabel('What you saw on the shelf').selectOption({ label: 'In stock' });
  await page.getByLabel('Units you counted').fill('3');
  await page.getByRole('button', { name: 'Save price' }).click();
  await expect(page).toHaveURL(/notice=price-recorded/);
  await shot('22-product');
  await page.goto('/sourcing');
  await shot('23-sourcing');
  await page.goto('/sourcing/retailers');
  await shot('24-retailers');
});

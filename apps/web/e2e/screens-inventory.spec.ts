// Opt-in visual tour: SCREENSHOTS=1 pnpm test:e2e e2e/screens-inventory.spec.ts
import { expect, test } from '@playwright/test';
import { newOnboardedUser, startTrial } from './helpers';
import { syntheticUpc } from './sourcing-helpers';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to capture screens');

test('capture inventory and reports', async ({ page }, info) => {
  const dir = `test-results/screens/${info.project.name}`;
  await newOnboardedUser(page, 'invshots', { name: 'Jordan Rivera', business: 'Rivera Flips' });
  await startTrial(page);
  await page.goto('/inventory/purchases/new');
  await page.getByLabel(/^Retailer/).selectOption({ label: 'The Home Depot' });
  const one = page.locator('[data-line="0"]');
  await one.getByLabel(/^Barcode or retailer item number/).fill(syntheticUpc());
  await one.getByLabel(/^Product name/).fill('Synthetic cordless drill kit (test)');
  await one.getByLabel(/^Quantity/).fill('3');
  await one.getByLabel(/^Unit cost/).fill('59.00');
  await one.getByLabel(/^Storage location/).fill('Garage shelf B2');
  await page.getByRole('button', { name: 'Add another item' }).click();
  const two = page.locator('[data-line="1"]');
  await two.getByLabel(/^Product name/).fill('Vintage brass lamp (test)');
  await two.getByLabel(/^Unit cost/).fill('8.00');
  await two.getByLabel(/^Condition/).selectOption('used');
  await page.getByLabel(/^Sales tax paid/).fill('14.80');
  await page.screenshot({ path: `${dir}/60-purchase-form.png`, fullPage: true });
  await page.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByText('Purchase recorded')).toBeVisible();
  await page.screenshot({ path: `${dir}/61-purchase.png`, fullPage: true });
  await page.goto('/inventory');
  await page.screenshot({ path: `${dir}/62-inventory.png`, fullPage: true });
  await page.getByTestId('lots').locator('li').filter({ hasText: 'drill' }).getByRole('link').click();
  await page.getByRole('form', { name: 'Listing' }).getByLabel(/^List price/).fill('119.00');
  await page.getByRole('button', { name: 'Save listing' }).click();
  await expect(page.getByText('Listing saved.')).toBeVisible();
  await page.screenshot({ path: `${dir}/63-lot.png`, fullPage: true });
  await page.getByRole('link', { name: 'Record a sale' }).click();
  await page.getByLabel(/^Actual sale price per unit/).fill('115.00');
  await page.getByLabel(/^Actual marketplace fees/).fill('15.64');
  await page.getByLabel(/^Shipping expense/).fill('18.40');
  await page.screenshot({ path: `${dir}/64-sale-form.png`, fullPage: true });
  await page.getByRole('button', { name: 'Save sale' }).click();
  await expect(page.getByText('Sale recorded.')).toBeVisible();
  await page.screenshot({ path: `${dir}/65-sale.png`, fullPage: true });
  await page.goto('/reports?period=30');
  await page.screenshot({ path: `${dir}/66-reports.png`, fullPage: true });
  await page.goto('/settings/members');
  await page.screenshot({ path: `${dir}/67-members.png`, fullPage: true });
});

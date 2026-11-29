// Opt-in visual tour: SCREENSHOTS=1 pnpm test:e2e e2e/screens-calc.spec.ts
import { expect, test } from '@playwright/test';
import { newOnboardedUser } from './helpers';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to capture screens');

test('capture calculator', async ({ page }, info) => {
  const dir = `test-results/screens/${info.project.name}`;
  await newOnboardedUser(page, 'cshots', { name: 'Jordan Rivera', business: 'Rivera Flips' });
  await page.goto('/calculator');
  const f = (l: string, v: string) => page.getByLabel(new RegExp(`^${l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} ?(Optional)?$`)).fill(v);
  await f('Purchase price', '40.00');
  await page.getByLabel('Sales tax').selectOption('none');
  await f('Marketplace selling price', '59.99');
  await page.locator('#sellingAmount-currency').selectOption('GBP');
  await f('Marketplace fee (%)', '12.8');
  await f('Marketplace fixed fee per order (GBP)', '0.30');
  await f('When converting the payout (%)', '1');
  await f('Shipping cost', '18.00');
  await f('Packaging', '1.00');
  await f('1 GBP = ? USD', '1.2700');
  await expect(page.getByRole('group', { name: 'Net projected profit', exact: true })).toContainText('$6.40');
  await page.screenshot({ path: `${dir}/40-calculator.png`, fullPage: true });
  await page.getByLabel('Name').fill('UK listing (test)');
  await page.getByRole('button', { name: 'Save calculation' }).click();
  await expect(page).toHaveURL(/\/calculator\/[0-9a-f-]{36}$/);
  await page.screenshot({ path: `${dir}/41-saved.png`, fullPage: true });
});

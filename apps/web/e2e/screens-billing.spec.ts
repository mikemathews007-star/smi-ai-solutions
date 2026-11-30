// Opt-in visual tour: SCREENSHOTS=1 pnpm test:e2e e2e/screens-billing.spec.ts
import { expect, test } from '@playwright/test';
import { newOnboardedUser, startTrial } from './helpers';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to capture screens');

test('capture billing and German UI', async ({ page }, info) => {
  const dir = `test-results/screens/${info.project.name}`;
  await newOnboardedUser(page, 'billshots', { name: 'Jordan Rivera', business: 'Rivera Flips' });
  await page.goto('/settings/billing');
  await page.screenshot({ path: `${dir}/70-billing-free.png`, fullPage: true });
  await startTrial(page, 'Pro');
  await page.screenshot({ path: `${dir}/71-billing-trial.png`, fullPage: true });
  await page.goto('/settings/profile');
  await page.locator('#locale').selectOption('de-DE');
  await page.getByRole('button', { name: 'Save changes' }).first().click();
  await expect(page.getByRole('status').first()).toBeVisible();
  await page.goto('/dashboard');
  await page.screenshot({ path: `${dir}/72-dashboard-de.png`, fullPage: true });
  await page.goto('/settings/billing');
  await page.screenshot({ path: `${dir}/73-billing-de.png`, fullPage: true });
});

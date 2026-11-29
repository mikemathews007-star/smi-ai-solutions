import { expect, test } from '@playwright/test';
import { confirmEmail, expectNoHorizontalScroll, signUp, uniqueEmail } from './helpers';

test.describe('onboarding', () => {
  test.beforeEach(async ({ page }) => {
    const email = uniqueEmail('onboard');
    await signUp(page, email);
    await confirmEmail(page, email);
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  test('cannot reach the app before finishing onboarding', async ({ page }) => {
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/onboarding$/);
    await page.goto('/settings/profile');
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  test('country choice pre-fills currency, business country and sourcing country', async ({ page }) => {
    await expectNoHorizontalScroll(page);
    await page.getByLabel('Country you live in').selectOption({ label: 'Canada' });
    await expect(page.getByLabel('Preferred display currency')).toHaveValue('CAD');
    await expect(page.getByLabel('Reporting currency')).toHaveValue('CAD');
    await expect(page.getByLabel('Business country')).toHaveValue('CA');
    await expect(page.getByRole('checkbox', { name: 'Canada', exact: true })).toBeChecked();
    await expect(page.getByLabel('Language')).toHaveValue('en-CA');

    // A field the user changed is not overwritten by a later country change.
    await page.getByLabel('Reporting currency').selectOption('USD');
    await page.getByLabel('Country you live in').selectOption({ label: 'Germany' });
    await expect(page.getByLabel('Preferred display currency')).toHaveValue('EUR');
    await expect(page.getByLabel('Reporting currency')).toHaveValue('USD');
  });

  test('an empty submit explains every missing field', async ({ page }) => {
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await expect(page.getByText('Choose a country.').first()).toBeVisible();
    await expect(page.getByText('Choose a currency.').first()).toBeVisible();
    await expect(page.getByText('Enter a name for your business.')).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await expect(page.getByLabel('Country you live in')).toHaveValue('');
    const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    await expect(page.getByLabel('Time zone', { exact: true })).toHaveValue(tz);
    await expect(page.getByLabel('Time zone', { exact: true }).locator('option:checked')).toHaveText(new RegExp(tz));
  });

  test('time zone is detected from the device', async ({ page }) => {
    const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    await expect(page.getByLabel('Time zone', { exact: true })).toHaveValue(tz);
  });

  test('only supported marketplaces can be selected', async ({ page }) => {
    await expect(page.getByRole('checkbox', { name: /eBay United States/ })).toBeEnabled();
    await expect(page.getByRole('checkbox', { name: /eBay UK/ })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: /eBay Germany/ })).toBeDisabled();
  });

  test('shows errors for missing information and keeps entered values', async ({ page }) => {
    await page.getByLabel('Country you live in').selectOption({ label: 'Canada' });
    // Canada has no active marketplace yet, so none is pre-selected.
    await expect(page.getByRole('checkbox', { name: /eBay United States/ })).not.toBeChecked();
    await page.getByLabel('Business name').fill('Maple Resale');
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await expect(page.getByText('Enter your name.')).toBeVisible();
    await expect(page.getByText('Choose at least one marketplace.')).toBeVisible();
    await expect(page.getByLabel('Business name')).toHaveValue('Maple Resale');
    // Regression: selects keep the user's choice after a failed submit.
    await expect(page.getByLabel('Country you live in')).toHaveValue('CA');
    await expect(page.getByLabel('Reporting currency')).toHaveValue('CAD');

    await page.getByLabel('Your name').fill('Sam Tremblay');
    await page.getByRole('checkbox', { name: /eBay United States/ }).check();
    await page.getByRole('checkbox', { name: 'United States', exact: true }).check();
    await page.getByLabel('Resale business').check();
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText('Overview of Maple Resale')).toBeVisible();
    const details = page.getByRole('region', { name: 'Business details' }).or(page.locator('section', { hasText: 'Business details' }));
    await expect(details).toContainText('Canada');
    await expect(details).toContainText('Canadian Dollar (CAD)');
    await expect(details).toContainText('Canada, United States');
    await expect(details).toContainText('eBay United States');
  });
});

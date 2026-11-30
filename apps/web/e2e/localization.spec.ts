import { type Page, expect, test } from '@playwright/test';
import { adminQuery, newOnboardedUser } from './helpers';

async function setLanguage(page: Page, locale: string) {
  await page.goto('/settings/profile');
  await page.locator('#locale').selectOption(locale);
  await page.getByRole('button', { name: /^(Save changes|Änderungen speichern)$/ }).first().click();
  await expect(page.getByRole('status').first()).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
}

test.describe('localization', () => {
  test('signed-out pages follow the browser language', async ({ browser }, info) => {
    for (const [locale, heading] of [['de-DE', 'Anmelden'], ['en-GB', 'Sign in']] as const) {
      const ctx = await browser.newContext({ ...info.project.use, locale });
      const page = await ctx.newPage();
      await page.goto('/login');
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await ctx.close();
    }
  });

  test('Germany: German interface, comma decimals, EUR formatting, no invented local prices', async ({ page }) => {
    const email = await newOnboardedUser(page, 'de', { country: 'Germany', business: 'Müller Handel', timezone: 'Europe/Berlin' });
    await setLanguage(page, 'de-DE');
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Willkommen');
    await expect(page.locator('#main')).toContainText('Berichtswährung');

    // Comma decimals are accepted and stored exactly.
    await page.goto('/settings/fees');
    await page.getByLabel('Verkaufsprovision (%)').first().fill('13,25');
    await page.getByLabel(/^Gebühr pro Bestellung/).first().fill('0,35');
    await page.getByRole('button', { name: 'Gebühren speichern' }).first().click();
    await expect(page.getByText('Gebühreneinstellungen gespeichert.').first()).toBeVisible();
    const [fee] = await adminQuery<{ fvf: number; per: string }>(
      `select f.final_value_fee_bps as fvf, f.per_order_fee_minor::text as per from business_fee_profiles f
       join business_memberships m on m.business_id = f.business_id join users u on u.id = m.user_id where u.email = $1 limit 1`,
      [email],
    );
    expect(fee).toEqual({ fvf: 1325, per: '35' });

    // EUR amounts and dates in German format.
    await page.goto('/inventory/purchases/new');
    const one = page.locator('[data-line="0"]');
    await one.getByLabel(/^Produktname/).fill('Akkuschrauber (Test)');
    await one.getByLabel(/^Stückkosten/).fill('12,50');
    await page.getByRole('button', { name: 'Einkauf speichern' }).click();
    await expect(page.getByText('Einkauf erfasst und dem Lager hinzugefügt.')).toBeVisible();
    await expect(page.locator('main')).toContainText('12,50 €');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/\d{2}\.\d{2}\.\d{4}/);

    // Plans are priced only in USD so far: shown in USD with a note, never converted.
    await page.goto('/settings/billing');
    await expect(page.locator('[data-plan="pro"]')).toContainText('49,00 $');
    await expect(page.locator('[data-plan="pro"]')).toContainText('Noch kein Preis in EUR. Angezeigt in USD.');
  });

  test('United Kingdom: British English, VAT, GBP and day-first dates', async ({ page }) => {
    await newOnboardedUser(page, 'gb', { country: 'United Kingdom', business: 'Brighton Flips', timezone: 'Europe/London' });
    await setLanguage(page, 'en-GB');
    await page.goto('/inventory/purchases/new');
    await expect(page.getByLabel(/^VAT paid \(GBP\)/)).toBeVisible();
    const one = page.locator('[data-line="0"]');
    await one.getByLabel(/^Product name/).fill('Cordless drill (test)');
    await one.getByLabel(/^Unit cost/).fill('12.50');
    await page.getByRole('button', { name: 'Save purchase' }).click();
    await expect(page.locator('main')).toContainText('£12.50');
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/\d{1,2} [A-Z][a-z]{2} \d{4}/); // e.g. 30 Nov 2026
    await page.goto('/sourcing/retailers');
    await expect(page.locator('main')).toContainText('Search the retailer’s catalogue');
  });
});

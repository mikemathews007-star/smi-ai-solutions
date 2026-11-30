// Launch-readiness QA: the four requested business scenarios, end to end.
// All prices, rates and products are SYNTHETIC test data (mock eBay for the US).
import { type Page, expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, newOnboardedUser } from './helpers';
import { rand, recordPrice, syntheticUpc } from './sourcing-helpers';

const field = (page: Page, label: RegExp) => page.getByLabel(label);

async function purchase(page: Page, o: { retailer?: string; country?: string; currency?: string; code?: string; name: string; qty?: string; unit: string; tax?: string; taxLabel?: RegExp; save?: RegExp }) {
  if (o.retailer) await page.getByLabel(/^(Retailer|Händler)/).selectOption({ label: o.retailer });
  if (o.country) await page.getByLabel(/^(Country bought in|Einkaufsland)/).selectOption(o.country);
  if (o.currency) await page.getByLabel(/^(Currency|Währung)/).first().selectOption(o.currency);
  const line = page.locator('[data-line="0"]');
  if (o.code) await line.getByLabel(/^(Barcode|Barcode oder)/).fill(o.code);
  if (await line.getByLabel(/^(Product name|Produktname)/).count()) await line.getByLabel(/^(Product name|Produktname)/).fill(o.name);
  if (o.qty) await line.getByLabel(/^(Quantity|Menge)/).fill(o.qty);
  await line.getByLabel(/^(Unit cost|Stückkosten)/).fill(o.unit);
  if (o.tax) await page.getByLabel(o.taxLabel ?? /^Sales tax paid/).fill(o.tax);
  await page.getByRole('button', { name: o.save ?? /^Save purchase$/ }).click();
}

test.describe('QA scenarios', () => {
  test('1. United States: Home Depot sourcing → eBay US resale', async ({ page }) => {
    await newOnboardedUser(page, 'qa-us', { country: 'United States', business: 'QA US Flips', timezone: 'America/Chicago' });
    await page.goto('/settings/fees');
    await page.getByLabel('Final value fee (%)').fill('13.25');
    await page.getByLabel('Per-order fee (USD)').fill('0.40');
    await page.getByRole('button', { name: 'Save fees' }).click();
    const assumptions = page.getByRole('form', { name: 'Sourcing assumptions' });
    await assumptions.getByLabel('Typical shipping cost per item').fill('10.00');
    await assumptions.getByLabel('Packaging per item').fill('1.00');
    await assumptions.getByLabel(/^Sales tax you pay/).fill('0');
    await assumptions.getByRole('button', { name: 'Save assumptions' }).click();
    await expect(assumptions.getByRole('status')).toContainText('saved');

    // Sourcing: Home Depot price with barcode → eBay US market data → ranked opportunity.
    const internet = rand(9);
    await recordPrice(page, { code: internet, title: `QA US drill ${internet}`, price: '59.00', upc: syntheticUpc() });
    const productPath = new URL(page.url()).pathname;
    await page.goto(`${productPath}/market`);
    await page.getByRole('button', { name: 'Refresh eBay listings' }).click();
    await expect(page.getByText('Listings updated from eBay.')).toBeVisible();
    await page.goto('/sourcing/opportunities');
    await expect(page.getByTestId('ranked').locator('li').filter({ hasText: `QA US drill ${internet}` })).toContainText('$25.02');

    // Buy 2 with 8.25 % sales tax: 118.00 + 9.74 → landed 63.87 each.
    await page.goto(productPath);
    await page.getByRole('link', { name: 'Add to inventory' }).click();
    await purchase(page, { retailer: 'The Home Depot', name: '', qty: '2', unit: '59.00', tax: '9.74' });
    await expect(page.getByText('Purchase recorded and added to inventory.')).toBeVisible();
    await expect(page.locator('main')).toContainText('$63.87');

    // Sell 1 on eBay US: 110.00 − 14.98 fees − 10.00 postage = 85.02; − 63.87 → 21.15 realized.
    await page.goto('/sales/new');
    await page.getByLabel(/^Actual sale price per unit/).fill('110.00');
    await page.getByLabel(/^Actual marketplace fees/).fill('14.98');
    await page.getByLabel(/^Shipping expense/).fill('10.00');
    await page.getByRole('button', { name: 'Save sale' }).click();
    await expect(page.getByTestId('realized')).toHaveText('$21.15');
    await page.goto('/reports?period=30');
    await expect(page.getByRole('group', { name: 'Realized profit' })).toContainText('$21.15');
    await expect(page.getByRole('group', { name: 'Total inventory value' })).toContainText('$63.87');
    await expectNoHorizontalScroll(page);
  });

  test('2. Canada: Canadian sourcing (CAD) → eBay US resale (USD)', async ({ page }) => {
    await newOnboardedUser(page, 'qa-ca', { country: 'Canada', business: 'QA Toronto Resale', timezone: 'America/Toronto' });
    // Unsupported: no Canadian retailer adapter. Price recording offers Home Depot US only.
    await page.goto('/sourcing/record');
    const markets = await page.getByLabel(/^Retailer/).locator('option').allTextContents();
    expect(markets).toEqual(['The Home Depot (United States)']);

    // Purchases work in any country and currency: Home Depot Canada receipt, 13 % HST.
    await page.goto('/inventory/purchases/new');
    await purchase(page, { retailer: 'The Home Depot', country: 'CA', currency: 'CAD', code: syntheticUpc(), name: 'QA CA impact driver', unit: '79.99', tax: '10.40', taxLabel: /^Sales tax \(GST\/HST\/PST\) paid/ });
    await expect(page.getByText('Purchase recorded and added to inventory.')).toBeVisible();
    await expect(page.locator('main')).toContainText('$90.39'); // CA$ shown as $ in en-CA business? reporting currency is CAD

    // Sell on eBay US in USD: 119.00 − 15.77 − 14.00 = 89.23 USD; no stored USD→CAD rate → must enter one.
    await page.goto('/sales/new');
    await expect(page.getByLabel(/^Currency/)).toHaveValue('USD');
    await page.getByLabel(/^Actual sale price per unit/).fill('119.00');
    await page.getByLabel(/^Actual marketplace fees/).fill('15.77');
    await page.getByLabel(/^Shipping expense/).fill('14.00');
    await page.getByRole('button', { name: 'Save sale' }).click();
    await expect(page.getByText('Enter the exchange rate for this currency.')).toBeVisible();
    await page.getByLabel(/^Exchange rate: 1 USD = \? CAD/).fill('1.3950');
    await page.getByRole('button', { name: 'Save sale' }).click();
    // 89.23 × 1.395 = 124.48 CAD; − 90.39 = 34.09 CAD
    await expect(page.getByTestId('realized')).toContainText('34.09');
    await expect(page.locator('main')).toContainText('US$119.00');

    // QA-01: the reporting currency is locked once records exist.
    await page.goto('/settings/business');
    await page.getByLabel(/^Reporting currency/).selectOption('USD');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('The reporting currency can’t be changed after purchases')).toBeVisible();
  });

  test('3. Australia: Australian sourcing (AUD) → international resale on eBay US', async ({ page }) => {
    await newOnboardedUser(page, 'qa-au', { country: 'Australia', business: 'QA Sydney Finds', timezone: 'Australia/Sydney' });
    // Unsupported: eBay Australia is not enabled; it cannot be selected.
    await page.goto('/settings/markets');
    await expect(page.getByRole('checkbox', { name: /eBay Australia/ })).toBeDisabled();

    // A thrift find without a barcode becomes a private product.
    await page.goto('/inventory/purchases/new');
    await purchase(page, { country: 'AU', currency: 'AUD', name: 'QA vintage camera', unit: '45.00' });
    await expect(page.getByText('Purchase recorded and added to inventory.')).toBeVisible();

    await page.goto('/sales/new');
    const options = await page.getByLabel(/^Marketplace/).locator('option').allTextContents();
    expect(options).toEqual(['eBay United States']);
    // International sale: 120.00 − 15.90 − 38.00 postage = 66.10 USD × 1.52 = 100.47 AUD; − 45.00 → 55.47 AUD.
    await page.getByLabel(/^Actual sale price per unit/).fill('120.00');
    await page.getByLabel(/^Actual marketplace fees/).fill('15.90');
    await page.getByLabel(/^Shipping expense/).fill('38.00');
    await page.getByLabel(/^Exchange rate: 1 USD = \? AUD/).fill('1.52');
    await page.getByRole('button', { name: 'Save sale' }).click();
    await expect(page.getByTestId('realized')).toContainText('55.47');
    await expectNoHorizontalScroll(page);
  });

  test('4. Germany: German sourcing (EUR) → European marketplace resale', async ({ page }) => {
    await newOnboardedUser(page, 'qa-de', { country: 'Germany', business: 'QA Berlin Handel', timezone: 'Europe/Berlin' });
    await page.goto('/settings/profile');
    // Onboarding in Germany already defaults the language to German.
    await expect(page.locator('#locale')).toHaveValue('de-DE');
    await page.goto('/dashboard');
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-DE');

    await page.goto('/inventory/purchases/new');
    await purchase(page, { country: 'DE', currency: 'EUR', name: 'QA Akkuschrauber', unit: '39,99', save: /^Einkauf speichern$/ });
    await expect(page.getByText('Einkauf erfasst und dem Lager hinzugefügt.')).toBeVisible();

    // Unsupported: eBay Germany (and every European eBay site) is not enabled. The only
    // marketplace is eBay US, so a European sale is recorded under "Other" in EUR.
    await page.goto('/sales/new');
    expect(await page.getByLabel(/^Marktplatz/).locator('option').allTextContents()).toEqual(['eBay United States']);
    await page.getByLabel(/^Verkauft über/).selectOption('other');
    await page.getByLabel(/^Währung/).selectOption('EUR');
    await page.getByLabel(/^Tatsächlicher Verkaufspreis/).fill('69,00');
    await page.getByLabel(/^Gebühren für Zahlungsabwicklung/).fill('7,59');
    await page.getByLabel(/^Versandkosten/).fill('4,99');
    await page.getByRole('button', { name: 'Verkauf speichern' }).click();
    // 69.00 − 7.59 − 4.99 = 56.42; − 39.99 = 16.43 €
    await expect(page.getByTestId('realized')).toHaveText('16,43 €');
    await page.goto('/reports?period=30');
    await expect(page.getByRole('group', { name: 'Realisierter Gewinn' })).toContainText('16,43 €');
    await expectNoHorizontalScroll(page);
  });
});

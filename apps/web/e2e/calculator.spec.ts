import { type Page, expect, test } from '@playwright/test';
import { adminQuery, expectNoHorizontalScroll, newOnboardedUser } from './helpers';
import { rand, recordPrice, syntheticUpc } from './sourcing-helpers';

// Figures match the engine tests (computed independently in Python). Rates and
// fees here are illustrative test inputs.
const results = (page: Page) => page.locator('[data-results="estimate"]').first();
const figure = (page: Page, label: string) => results(page).getByRole('group', { name: label, exact: true });

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Optional fields append "Optional" to their label. */
const labelled = (page: Page, label: string) => page.getByLabel(new RegExp(`^${esc(label)} ?(Optional)?$`));
async function fill(page: Page, label: string, value: string) {
  await labelled(page, label).fill(value);
}

test.describe('profit calculator', () => {
  test('domestic scenario: every figure, sensitivity, and a saved estimate snapshot', async ({ page }) => {
    await newOnboardedUser(page, 'calc');
    await page.goto('/calculator');
    await fill(page, 'Purchase price', '50.00');
    await fill(page, 'Rate (%)', '8.25');
    await fill(page, 'Marketplace selling price', '100.00');
    await fill(page, 'Shipping charged to buyer (USD)', '10.00');
    await fill(page, 'Marketplace fee (%)', '13.25');
    await fill(page, 'Marketplace fixed fee per order (USD)', '0.40');
    await fill(page, 'Shipping cost', '12.00');
    await fill(page, 'Packaging', '1.50');

    await expect(results(page)).toContainText('Projected — estimate');
    await expect(figure(page, 'Net projected profit')).toContainText('$27.39');
    await expect(figure(page, 'Gross profit')).toContainText('$55.87');
    await expect(figure(page, 'Total selling expenses')).toContainText('$28.48');
    await expect(figure(page, 'Profit margin')).toContainText('24.90%');
    await expect(figure(page, 'ROI')).toContainText('50.60%');
    await expect(figure(page, 'Break-even selling price')).toContainText('$68.42');
    await expect(figure(page, 'Maximum recommended purchase price')).toContainText('$57.93');
    await expect(figure(page, 'Maximum recommended purchase price')).toContainText('At 30% ROI');

    const sens = page.getByTestId('sensitivity');
    await expect(sens).toContainText('$80.00');   // −20 % price column
    await expect(sens).toContainText('$120.00');  // +20 %
    await expect(sens.locator('tbody tr').nth(2)).toContainText('$27.39'); // base shipping row, base price
    await expect(sens.locator('tbody tr').nth(2)).toContainText('$68.42'); // break-even at base shipping
    await expectNoHorizontalScroll(page);

    await page.getByLabel('Name').fill('E2E domestic drill');
    await page.getByRole('button', { name: 'Save calculation' }).click();
    await expect(page).toHaveURL(/\/calculator\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('E2E domestic drill');
    const est = page.locator('[data-results="estimate"]');
    await expect(est).toContainText('Projected — estimate');
    await expect(est).toContainText('$27.39');
    await expect(page.locator('[data-results="actual"]')).toContainText('Actual results');
    await expect(page.getByText('No currency conversion was needed.')).toBeVisible();
    await page.goto('/calculator');
    await expect(page.getByRole('link', { name: /E2E domestic drill/ })).toBeVisible();
  });

  test('international: GBP sale reported in USD needs an explicit rate, preserved in the snapshot', async ({ page }) => {
    await newOnboardedUser(page, 'calcuk');
    await page.goto('/calculator');
    await page.getByLabel('Sales tax').selectOption('none');
    await fill(page, 'Purchase price', '40.00');
    await fill(page, 'Marketplace selling price', '59.99');
    await page.locator('#sellingAmount-currency').selectOption('GBP');
    await fill(page, 'Marketplace fee (%)', '12.8');
    await fill(page, 'Marketplace fixed fee per order (GBP)', '0.30');
    await fill(page, 'When converting the payout (%)', '1');
    await fill(page, 'Shipping cost', '18.00');
    await fill(page, 'Packaging', '1.00');

    // No stored GBP→USD rate: the calculator asks instead of guessing.
    await expect(page.getByText('Enter the exchange rate from GBP to USD.').first()).toBeVisible();
    await expect(figure(page, 'Net projected profit')).toHaveCount(0);

    await fill(page, '1 GBP = ? USD', '1.2700');
    await expect(figure(page, 'Net projected profit')).toContainText('$6.40');
    await expect(figure(page, 'Profit margin')).toContainText('8.40%');
    await expect(figure(page, 'ROI')).toContainText('16.00%');
    await expect(figure(page, 'Break-even selling price')).toContainText('£54.16');            // in the selling currency
    await expect(figure(page, 'Maximum recommended purchase price')).toContainText('$35.69'); // in the purchase currency
    await expect(results(page)).toContainText('£7.98 × 1.2700'); // original fee and the rate used
    await expect(page.getByText('Entered by you')).toBeVisible();

    await page.getByLabel('Name').fill('E2E UK listing');
    await page.getByRole('button', { name: 'Save calculation' }).click();
    await expect(page).toHaveURL(/\/calculator\/[0-9a-f-]{36}$/);
    const rate = page.locator('[data-rate="GBP"]');
    await expect(rate).toContainText('1 GBP = 1.2700 USD');
    await expect(rate).toContainText('Entered by you');
    await expect(page.getByText('59.99 GBP')).toBeVisible(); // original currency kept
  });

  test('stored rates are used with their date and source, and kept as database rates on save', async ({ page }) => {
    const day = new Date().toISOString().slice(0, 10);
    await adminQuery(
      `select set_config('app.allow_synthetic', 'on', false);
       insert into fx_rates (source, rate_date, base_currency, quote_currency, rate, is_synthetic)
       values ('e2e', '${day}', 'EUR', 'USD', 1.0850, true) on conflict do nothing;`,
    );
    await newOnboardedUser(page, 'calcdb');
    await page.goto('/calculator');
    await fill(page, 'Purchase price', '20.00');
    await fill(page, 'Marketplace selling price', '45.00');
    await page.locator('#sellingAmount-currency').selectOption('EUR');
    const rate = page.getByLabel('1 EUR = ? USD');
    await expect(rate).toHaveValue(/^1\.085/);
    await expect(page.getByText(`E2E rate of ${day}`)).toBeVisible();
    await page.getByLabel('Name').fill('E2E EUR sale');
    await page.getByRole('button', { name: 'Save calculation' }).click();
    await expect(page.locator('[data-rate="EUR"]')).toContainText(`E2E rate of ${day}`);
  });

  test('prefills from a product with its recorded price, market estimate and fee settings', async ({ page }) => {
    await newOnboardedUser(page, 'calcpre');
    await page.goto('/settings/fees');
    await page.getByLabel('Final value fee (%)').fill('13.25');
    await page.getByLabel('Per-order fee (USD)').fill('0.40');
    await page.getByRole('button', { name: 'Save fees' }).click();
    await expect(page.getByRole('status')).toContainText('saved');

    const internet = rand(9);
    await recordPrice(page, { code: internet, title: `E2E calc item ${internet}`, price: '59.00', upc: syntheticUpc() });
    await page.getByRole('link', { name: 'Marketplace intelligence' }).click();
    await page.getByRole('button', { name: 'Refresh eBay listings' }).click();
    await expect(page.getByText('Listings updated from eBay.')).toBeVisible();
    await page.getByRole('link', { name: 'Open in profit calculator' }).click();

    await expect(page.getByText(`Prefilled from E2E calc item ${internet}`)).toBeVisible();
    await expect(labelled(page, 'Purchase price')).toHaveValue('59.00');
    await expect(labelled(page, 'Marketplace selling price')).toHaveValue('110.00'); // market estimate
    await expect(labelled(page, 'Marketplace fee (%)')).toHaveValue('13.25');
    await expect(figure(page, 'Net projected profit')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

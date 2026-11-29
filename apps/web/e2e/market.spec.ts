import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, newOnboardedUser } from './helpers';
import { rand, recordPrice, syntheticUpc } from './sourcing-helpers';

// Uses the TEST-ONLY eBay stand-in started by playwright.config.ts (synthetic listings).
async function productWithUpc(page: import('@playwright/test').Page) {
  const internet = rand(9);
  await recordPrice(page, { code: internet, title: `E2E market item ${internet}`, price: '59.00', upc: syntheticUpc() });
  const productUrl = new URL(page.url()).pathname;
  await page.getByRole('link', { name: 'Marketplace intelligence' }).click();
  await expect(page).toHaveURL(new RegExp(`${productUrl}/market`));
  return productUrl;
}

const panel = (page: import('@playwright/test').Page, kind: string) => page.locator(`[data-price-kind="${kind}"]`);

test.describe('marketplace intelligence — eBay', () => {
  test('keeps four kinds of price apart; sold data stays unavailable without eBay approval', async ({ page }) => {
    await newOnboardedUser(page, 'market');
    await productWithUpc(page);

    await expect(panel(page, 'active_asking')).toContainText('No matched listings yet.');
    await expect(panel(page, 'completed_sale')).toContainText('limited-release Marketplace Insights API');
    await expect(panel(page, 'estimated_resale')).toContainText('Not enough data');
    await expect(panel(page, 'user_actual_sale')).toContainText('No sales recorded');

    await page.getByRole('button', { name: 'Refresh eBay listings' }).click();
    await expect(page.getByText('Listings updated from eBay.')).toBeVisible();

    // 1. Active asking prices: median of 90,100,105,110,120,125 = 107.50 (USD)
    const active = panel(page, 'active_asking');
    await expect(active).toContainText('$107.50');
    await expect(active).toContainText('42 active listings on eBay United States');
    await expect(active).toContainText('6 sampled');
    // 2. Completed sales: still unavailable (no authorized sold data)
    await expect(panel(page, 'completed_sale')).toContainText('Not available');
    // 3. Estimate: lower quartile of fixed-price totals (100,110,110,125,130) = 110.00, labelled as asking-based
    const est = panel(page, 'estimated_resale');
    await expect(est).toContainText('$110.00');
    await expect(est).toContainText('Lower quartile of asking prices');
    await expect(est).toContainText('Low confidence');
    await expect(est).toContainText('not on completed sales');

    // Competition, demand, listings and history
    await expect(page.locator('section', { has: page.getByRole('heading', { name: 'Seller competition' }) })).toContainText('Sellers4');
    const demand = page.locator('section', { has: page.getByRole('heading', { name: 'Demand indicators' }) });
    await expect(demand).toContainText('Active listings (supply)');
    await expect(demand).toContainText('42');
    await expect(demand).not.toContainText('Sell-through');
    await expect(page.getByText('SYNTHETIC E2E LISTING 1')).toBeVisible();
    await expect(page.locator('section', { has: page.getByRole('heading', { name: 'Market price history' }) })).toContainText('Listings: 42');
    await expectNoHorizontalScroll(page);

    // A second refresh right away reuses the saved snapshot (conserves eBay quota).
    await page.getByRole('button', { name: 'Refresh eBay listings' }).click();
    await expect(page.getByText('updated recently')).toBeVisible();
  });

  test('fees come from your settings; your sales take priority in the estimate', async ({ page }) => {
    await newOnboardedUser(page, 'fees');
    await page.goto('/settings/fees');
    await page.getByLabel('Final value fee (%)').fill('13.25');
    await page.getByLabel('Per-order fee (USD)').fill('0.40');
    await page.getByLabel('Where these rates come from').fill('Copied from eBay fee page (test)');
    await page.getByRole('button', { name: 'Save fees' }).click();
    await expect(page.getByRole('status')).toContainText('Fee settings saved.');

    await productWithUpc(page);
    await page.getByRole('button', { name: 'Refresh eBay listings' }).click();
    await expect(page.getByText('Listings updated from eBay.')).toBeVisible();
    const fees = page.locator('section', { has: page.getByRole('heading', { name: 'Fees' }) });
    // 13.25% of 110.00 = 14.575 → 14.58; + 0.40 = 14.98; proceeds 95.02
    await expect(fees).toContainText('$14.58');
    await expect(fees).toContainText('$14.98');
    await expect(fees).toContainText('$95.02');
    await expect(fees).toContainText('not quoted by eBay');

    for (const [i, price] of ['115.00', '118.00', '120.00'].entries()) {
      await page.getByLabel('Sale price per unit (USD)').fill(price);
      await page.getByLabel('Marketplace fees (USD)').fill('15.00');
      await page.getByRole('button', { name: 'Save sale' }).click();
      // Wait for this sale to be counted before entering the next one.
      await expect(panel(page, 'user_actual_sale')).toContainText(`${i + 1} sales · ${i + 1} units`);
    }
    await expect(panel(page, 'user_actual_sale')).toContainText('$118.00');
    await expect(panel(page, 'user_actual_sale')).toContainText('3 sales · 3 units');
    await expect(panel(page, 'estimated_resale')).toContainText('Median of your sales');
    await expect(panel(page, 'estimated_resale')).toContainText('$118.00');
    // Actual fee rate: 45.00 / 353.00 = 12.75%
    await expect(fees).toContainText('12.75%');
    // Active asking prices are unaffected by your sales.
    await expect(panel(page, 'active_asking')).toContainText('$107.50');
  });

  test('products without a barcode explain why eBay cannot be matched', async ({ page }) => {
    await newOnboardedUser(page, 'nobarcode');
    const internet = rand(9);
    await recordPrice(page, { code: internet, title: `E2E no barcode ${internet}`, price: '10.00' });
    await page.getByRole('link', { name: 'Marketplace intelligence' }).click();
    await expect(page.getByText('This product has no UPC/EAN yet.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh eBay listings' })).toHaveCount(0);
  });

  test('marketplace data page reports verified eBay capabilities', async ({ page }) => {
    await newOnboardedUser(page, 'mktdata');
    await page.goto('/sourcing/marketplaces');
    const cap = (n: string) => page.locator(`[data-capability="${n}"]`);
    await expect(cap('active_listings')).toContainText('Available');
    await expect(cap('completed_sales')).toContainText('Not available');
    await expect(cap('completed_sales')).toContainText('requires eBay approval');
    await expect(cap('user_sales_sync')).toContainText('Planned');
    await expect(page.getByText('Amazon', { exact: true })).toBeVisible();
    await expect(page.getByText('Walmart Marketplace', { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

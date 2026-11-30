import { type Page, expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, newOnboardedUser, startTrial } from './helpers';
import { rand, recordPrice, syntheticUpc } from './sourcing-helpers';

// Uses the TEST-ONLY eBay stand-in (synthetic listings). Prices are synthetic.

async function saveFees(page: Page) {
  await page.goto('/settings/fees');
  await page.getByLabel('Final value fee (%)').fill('13.25');
  await page.getByLabel('Per-order fee (USD)').fill('0.40');
  await page.getByRole('button', { name: 'Save fees' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Fee settings saved.' })).toBeVisible();
}

async function saveAssumptions(page: Page) {
  await page.goto('/settings/fees');
  const form = page.getByRole('form', { name: 'Sourcing assumptions' });
  await form.getByLabel('Typical shipping cost per item').fill('10.00');
  await form.getByLabel('Packaging per item').fill('1.00');
  await form.getByLabel('Sales tax you pay when buying (%)').fill('0');
  await form.getByRole('button', { name: 'Save assumptions' }).click();
  await expect(form.getByRole('status')).toContainText('Sourcing assumptions saved.');
}

async function newItem(page: Page, price: string) {
  const internet = rand(9);
  const title = `E2E intel item ${internet}`;
  await recordPrice(page, { code: internet, title, price, upc: syntheticUpc(), shelf: 'In stock', qty: '4' });
  return { internet, title, productPath: new URL(page.url()).pathname };
}

const opportunity = (page: Page, list: 'ranked' | 'needs-evidence', title: string) =>
  page.getByTestId(list).locator('li[data-opportunity]').filter({ hasText: title });

test.describe('sourcing intelligence', () => {
  test('ranks only opportunities with evidence and labels every figure', async ({ page }) => {
    await newOnboardedUser(page, 'intel');
    const item = await newItem(page, '59.00');

    // Without assumptions or fees nothing is ranked — and nothing is defaulted.
    await page.goto('/sourcing/opportunities');
    await expect(page.getByText('Set your shipping, packaging and tax assumptions first.').first()).toBeVisible();
    await expect(page.getByText('No opportunity has enough evidence for these filters.')).toBeVisible();
    await expect(opportunity(page, 'needs-evidence', item.title)).toContainText('Unverified');
    await expect(opportunity(page, 'needs-evidence', item.title)).toContainText('User-submitted');

    await saveFees(page);
    await saveAssumptions(page);
    await page.goto('/sourcing/opportunities');
    await expect(opportunity(page, 'needs-evidence', item.title)).toContainText('No resale estimate yet');

    // Market data provides the resale estimate (asking prices, lower quartile = $110.00).
    await page.goto(`${item.productPath}/market`);
    await page.getByRole('button', { name: 'Refresh eBay listings' }).click();
    await expect(page.getByText('Listings updated from eBay.')).toBeVisible();

    await page.goto('/sourcing/opportunities');
    const row = opportunity(page, 'ranked', item.title);
    // fee 13.25 % × 110.00 + 0.40 = 14.98; net = 110.00 − 59.00 − 14.98 − 10.00 − 1.00 = 25.02; ROI 42.4 %
    // confidence 0.7 (unverified) × 1.0 (fresh) × 0.7 (asking prices) × 0.8 (no sell-through data) = 39 % → score 9.80
    await expect(row).toContainText('$59.00');
    await expect(row).toContainText('User-submitted');
    await expect(row).toContainText('$110.00');
    await expect(row).toContainText('Estimate');
    await expect(row).toContainText('Asking prices, lower quartile (5 listings)');
    await expect(row).toContainText('$25.02');
    await expect(row).toContainText('42.4%');
    await expect(row).toContainText('39%');
    await expect(row).toContainText('$9.80');
    await expect(row).toContainText('4 seen on shelf');
    await row.getByText('Why this rank').click();
    await expect(row).toContainText('Resale basis: active asking prices (lower quartile)');
    await expect(row).toContainText('Demand: no authorized sell-through data');
    await expectNoHorizontalScroll(page);

    // Filters: profit, ROI, source, verification status.
    const filter = async (q: string) => {
      await page.goto(`/sourcing/opportunities?${q}`);
      return page.getByTestId('ranked').locator('li[data-opportunity]').filter({ hasText: item.title });
    };
    await expect(await filter('minProfit=30')).toHaveCount(0);
    await expect(page.getByText('No opportunity has enough evidence for these filters.')).toBeVisible();
    await expect(await filter('minProfit=25&minRoi=40')).toHaveCount(1);
    await expect(await filter('source=community')).toHaveCount(0);
    await expect(await filter('status=verified')).toHaveCount(0);
    await expect(await filter('status=unverified&country=US')).toHaveCount(1);
    await expect(await filter('category=toys_games')).toHaveCount(0);

    // Categorise the product; the category filter then finds it.
    await page.goto(item.productPath);
    await page.getByLabel('Category', { exact: true }).selectOption({ label: 'Tools & hardware' });
    await page.getByRole('button', { name: 'Save category' }).click();
    await expect(page.getByText('Category saved.')).toBeVisible();
    await expect(await filter('category=tools_hardware')).toHaveCount(1);
  });

  test('community discoveries: shared anonymously, alert watchers, verified by other businesses', async ({ page, browser }, info) => {
    await newOnboardedUser(page, 'submitter', { business: 'Submitter Business Ltd' });
    await startTrial(page); // community sharing is a paid-plan feature
    const item = await newItem(page, '42.00');

    // A second, unrelated business watches the product (community alerts on).
    const other = await browser.newContext(info.project.use);
    const b = await other.newPage();
    await newOnboardedUser(b, 'watcher', { business: 'Watcher Co' });
    await b.goto('/watchlists');
    await b.getByLabel('Name').fill('Tools to flip');
    await b.getByRole('button', { name: 'Create' }).click();
    await expect(b.getByRole('status')).toContainText('Watchlist created.');
    await expect(b.getByLabel('Name')).toHaveValue('');
    await b.goto(item.productPath);
    await b.getByLabel('Also alert me about community discoveries').check();
    await b.getByRole('button', { name: 'Watch', exact: true }).click();
    await expect(b.getByRole('status').filter({ hasText: 'Added to watchlist.' })).toBeVisible();

    // The submitter shares the price as a community discovery.
    await page.getByRole('link', { name: 'Submit as discovery' }).first().click();
    await expect(page.getByRole('heading', { name: 'Submit a sourcing discovery' })).toBeVisible();
    await expect(page.getByText('$42.00')).toBeVisible();
    await page.getByLabel('Community').check();
    await page.getByLabel(/Your resale estimate/).fill('80.00');
    await page.getByRole('button', { name: 'Submit discovery' }).click();
    await expect(page.getByText('Discovery submitted.')).toBeVisible();
    await expect(page.getByText('Submitted by your business')).toBeVisible();
    await expect(page.getByText('Unverified').first()).toBeVisible();
    await expectNoHorizontalScroll(page);

    // The watcher is notified; the submitter stays anonymous.
    await b.goto('/dashboard');
    await expect(b.getByRole('link', { name: 'Notifications, 1 unread' })).toBeVisible();
    await b.getByRole('link', { name: 'Notifications, 1 unread' }).click();
    await expect(b.getByText('Community discovery').first()).toBeVisible();
    await b.getByRole('link', { name: item.title }).click();
    await expect(b.getByText('Submitted by another business')).toBeVisible();
    await expect(b.locator('main')).not.toContainText('Submitter Business Ltd');
    await expect(b.locator('main')).not.toContainText('Test Reseller');
    await expect(b.getByText('Submitter’s estimate')).toBeVisible();
    await expect(b.getByText('$80.00')).toBeVisible();

    // To confirm, the watcher needs its own observation of the product at this retailer.
    await expect(b.getByText('Record this product’s price at this retailer first')).toBeVisible();
    const discoveryUrl = b.url();
    await recordPrice(b, { code: item.internet, price: '41.50' });
    await b.goto(discoveryUrl);
    await b.getByRole('button', { name: /Confirm with my observation/ }).click();
    await expect(b.getByText('Thanks — your report was recorded.')).toBeVisible();
    await expect(b.getByText('Corroborated').first()).toBeVisible();
    await expect(b.locator('dl').filter({ hasText: 'Confirmations' })).toContainText('Confirmations1');
    // One report per business.
    await expect(b.getByRole('button', { name: 'Price is wrong' })).toHaveCount(0);

    // The community discovery appears in the watcher's opportunities, labelled as such.
    await b.goto('/sourcing/opportunities?source=community');
    await expect(b.locator('li[data-opportunity]').filter({ hasText: item.title })).toContainText('Community discovery');
    await expect(b.locator('li[data-opportunity]').filter({ hasText: item.title })).toContainText('Corroborated');
    await expectNoHorizontalScroll(b);

    // Withdrawing hides it from others.
    await page.reload();
    await page.getByRole('button', { name: 'Withdraw' }).click();
    await expect(page.getByText('Discovery withdrawn.')).toBeVisible();
    await b.goto(discoveryUrl);
    await expect(b.getByText(/not found|could not be found/i).first()).toBeVisible();
    await other.close();
  });

  test('watchlists alert on price drops and target prices', async ({ page }) => {
    await newOnboardedUser(page, 'watch');
    await page.goto('/watchlists');
    await expect(page.getByText('No watchlists yet')).toBeVisible();
    await page.getByLabel('Name').fill('Clearance');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByRole('status')).toContainText('Watchlist created.');

    const item = await newItem(page, '59.00');
    await page.getByLabel('Alert when the price is at or below').fill('50.00');
    await page.getByRole('button', { name: 'Watch', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Added to watchlist.' })).toBeVisible();

    await recordPrice(page, { code: item.internet, price: '55.00' }); // price drop
    await recordPrice(page, { code: item.internet, price: '49.00' }); // below target
    await expect(page.getByRole('link', { name: 'Notifications, 2 unread' })).toBeVisible();

    await page.goto('/watchlists');
    const card = page.getByRole('region', { name: 'Clearance' });
    await expect(card).toContainText(item.title);
    await expect(card).toContainText('Target $50.00');
    const alerts = page.getByRole('region', { name: 'Recent alerts' });
    await expect(alerts).toContainText('Target reached');
    await expect(alerts).toContainText('$49.00 (was $55.00)');
    await expect(alerts).toContainText('Price drop');
    await expect(alerts).toContainText('$55.00 (was $59.00)');
    await expectNoHorizontalScroll(page);

    await page.goto('/notifications');
    await expect(page.locator('[data-unread="true"]')).toHaveCount(2);
    await page.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(page.locator('[data-unread="true"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
    await expect(page.getByTestId('unread-badge')).toHaveCount(0);

    await page.goto('/watchlists');
    await page.getByRole('button', { name: `Remove: ${item.title}` }).click();
    await expect(page.getByText('Removed from watchlist.')).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Target $50.00');
  });
});

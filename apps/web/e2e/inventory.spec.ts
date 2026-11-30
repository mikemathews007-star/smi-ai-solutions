import { type Page, expect, test } from '@playwright/test';
import { PASSWORD, completeOnboarding, confirmEmail, expectNoHorizontalScroll, newOnboardedUser, signUp, startTrial, uniqueEmail } from './helpers';
import { syntheticUpc } from './sourcing-helpers';

// All amounts are synthetic test data.
const field = (page: Page, label: string) => page.getByLabel(new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\(Item \\d+\\))?(Optional)?$`));
const item = (page: Page, n: number) => page.locator(`[data-line="${n - 1}"]`);

async function recordPurchase(page: Page) {
  await page.goto('/inventory/purchases/new');
  await page.getByLabel(/^Retailer/).selectOption({ label: 'The Home Depot' });
  const one = item(page, 1);
  await one.getByLabel(/^Barcode or retailer item number/).fill(syntheticUpc());
  await one.getByLabel(/^Product name/).fill('E2E cordless drill');
  await one.getByLabel(/^Quantity/).fill('3');
  await one.getByLabel(/^Unit cost/).fill('10.00');
  await one.getByLabel(/^Storage location/).fill('Shelf A1');
  await page.getByRole('button', { name: 'Add another item' }).click();
  const two = item(page, 2);
  await two.getByLabel(/^Product name/).fill('E2E thrift lamp');
  await two.getByLabel(/^Unit cost/).fill('10.01');
  await two.getByLabel(/^Condition/).selectOption({ label: 'Used' });
  await field(page, 'Sales tax paid (USD)').fill('3.30');
  await page.getByRole('button', { name: 'Save purchase' }).click();
  await expect(page.getByText('Purchase recorded and added to inventory.')).toBeVisible();
}

test.describe('inventory and business management', () => {
  test('purchases → landed cost → listing → sales → realized profit, kept apart from projections', async ({ page }) => {
    await newOnboardedUser(page, 'inv');
    await startTrial(page); // advanced reports are a paid-plan feature
    await page.goto('/inventory');
    await expect(page.getByText('No inventory yet')).toBeVisible();

    await recordPurchase(page);
    // Tax 3.30 spread by value: drill 3 × 10.00 → 10.82 each, lamp 10.01 → 10.84.
    await expect(page.locator('main')).toContainText('$43.31');
    await expect(page.locator('main')).toContainText('$10.82');
    await expect(page.locator('main')).toContainText('$10.84');
    await expectNoHorizontalScroll(page);

    await page.goto('/inventory');
    await expect(page.getByText('4 units · 2 lots · $43.30 at cost')).toBeVisible();
    const drill = page.getByTestId('lots').locator('li').filter({ hasText: 'E2E cordless drill' });
    await expect(drill).toContainText('Shelf A1');
    await expect(drill).toContainText('Not listed');
    await expect(page.getByTestId('lots').locator('li').filter({ hasText: 'E2E thrift lamp' })).toContainText('Used');
    await expectNoHorizontalScroll(page);

    // List the drill at 25.00.
    await drill.getByRole('link').click();
    const listing = page.getByRole('form', { name: 'Listing' });
    await listing.getByLabel(/^List price/).fill('25.00');
    await listing.getByRole('button', { name: 'Save listing' }).click();
    await expect(listing.getByRole('status')).toContainText('Listing saved.');
    const lotUrl = page.url();

    // Sell 2 drills on eBay: 50.00 − fees 6.62 − postage 8.00 = 35.38; cost 21.64 → profit 13.74.
    await page.getByRole('link', { name: 'Record a sale' }).click();
    await field(page, 'Quantity sold').fill('2');
    await field(page, 'Actual sale price per unit (USD)').fill('25.00');
    await field(page, 'Actual marketplace fees (USD)').fill('6.62');
    await field(page, 'Shipping expense (postage you paid) (USD)').fill('8.00');
    await page.getByRole('button', { name: 'Save sale' }).click();
    await expect(page.getByText('Sale recorded.')).toBeVisible();
    await expect(page.getByTestId('realized')).toHaveText('$13.74');
    await expect(page.locator('[data-results="actual"]')).toContainText('63.49%');
    await expectNoHorizontalScroll(page);

    await page.goto(lotUrl);
    await expect(page.getByTestId('on-hand')).toHaveText('1');
    await expect(page.getByRole('region', { name: 'Stock history' })).toContainText('Sold');

    // Sell the lamp locally for 30.00 → profit 19.16.
    await page.goto('/sales/new');
    const lampLot = await page.locator('#itemId option', { hasText: 'E2E thrift lamp' }).getAttribute('value');
    await page.getByLabel(/^Inventory lot/).selectOption(lampLot!);
    await page.getByLabel(/^Sold through/).selectOption('local');
    await field(page, 'Actual sale price per unit (USD)').fill('30.00');
    await page.getByRole('button', { name: 'Save sale' }).click();
    await expect(page.getByTestId('realized')).toHaveText('$19.16');
    const lampSale = page.url();

    // Business dashboard (actual) and projection kept separate.
    await page.goto('/reports?period=30');
    const actual = page.locator('[data-results="actual"]');
    await expect(actual.getByRole('group', { name: 'Total inventory value' })).toContainText('$10.82');
    await expect(actual.getByRole('group', { name: 'Total money invested' })).toContainText('$43.31');
    await expect(actual.getByRole('group', { name: 'Sales revenue' })).toContainText('$80.00');
    await expect(actual.getByRole('group', { name: 'Realized profit' })).toContainText('$32.90');
    // 32.90 ÷ (21.64 + 10.84) = 101.3 %
    await expect(actual.getByRole('group', { name: 'Return on investment' })).toContainText('101.3%');
    await expect(actual.getByRole('group', { name: 'Unsold inventory' })).toContainText('1 units');
    const best = page.getByTestId('best').locator('li');
    await expect(best.nth(0)).toContainText('E2E thrift lamp');
    await expect(best.nth(0)).toContainText('$19.16');
    await expect(best.nth(1)).toContainText('E2E cordless drill');
    // Projected: 1 listed unit on hand × 25.00 asking; cost 10.82 — labelled, not mixed into actuals.
    const projected = page.locator('[data-results="projected"]');
    await expect(projected).toContainText('Projected');
    await expect(projected).toContainText('$25.00');
    await expect(projected).toContainText('$10.82');
    await expect(actual).not.toContainText('$25.00');
    await expectNoHorizontalScroll(page);

    // Deleting a sale puts the stock back.
    await page.goto(lampSale);
    await page.getByRole('button', { name: 'Delete sale' }).click();
    await expect(page.getByText('Sale deleted and stock restored.')).toBeVisible();
    await page.goto('/inventory');
    await expect(page.getByText('2 units · 2 lots')).toBeVisible();

    // Stock adjustments are recorded in the history.
    await page.goto(lotUrl);
    const adjust = page.getByRole('form', { name: 'Adjust stock' });
    await adjust.getByLabel(/^Change in quantity/).fill('-1');
    await adjust.getByLabel(/^Reason/).selectOption('written_off');
    await adjust.getByRole('button', { name: 'Record adjustment' }).click();
    await expect(adjust.getByRole('status')).toContainText('Stock updated.');
    await page.reload();
    await expect(page.getByTestId('on-hand')).toHaveText('0');
    await expect(page.getByRole('region', { name: 'Stock history' })).toContainText('Written off');
    // The listing followed the stock to zero.
    await page.goto('/inventory?status=sold_out');
    await expect(page.getByTestId('lots').locator('li').filter({ hasText: 'E2E cordless drill' })).toContainText('Sold out');
  });

  test('international: foreign-currency purchase and sale need a real exchange rate', async ({ page }) => {
    await newOnboardedUser(page, 'fx');
    await page.goto('/inventory/purchases/new');
    await page.getByLabel(/^Country bought in/).selectOption('CA');
    await page.getByLabel(/^Currency/).selectOption('CAD');
    const one = item(page, 1);
    await one.getByLabel(/^Product name/).fill('E2E Canadian kettle');
    await one.getByLabel(/^Quantity/).fill('2');
    await one.getByLabel(/^Unit cost/).fill('20.00');
    await field(page, 'Discounts (CAD)').fill('1.00');
    await page.getByRole('button', { name: 'Save purchase' }).click();
    // No stored CAD → USD rate: the form asks instead of assuming one.
    await expect(page.getByText('Enter the exchange rate for this currency.')).toBeVisible();
    await page.getByLabel(/^Exchange rate: 1 CAD = \? USD/).fill('0.72');
    await page.getByRole('button', { name: 'Save purchase' }).click();
    await expect(page.getByText('Purchase recorded and added to inventory.')).toBeVisible();
    // 2 × 20.00 − 1.00 = 39.00 CAD → landed 19.50 each; × 0.72 = 28.08 USD total.
    await expect(page.locator('main')).toContainText('CA$39.00');
    await expect(page.locator('main')).toContainText('$28.08');
    await expect(page.locator('main')).toContainText('entered by you');

    // Sell one in GBP at 30.00 with rate 1.25 → 37.50 USD; cost 19.50 × 0.72 = 14.04 → profit 23.46.
    await page.goto('/sales/new');
    await page.getByLabel(/^Sold through/).selectOption('other');
    await page.getByLabel(/^Currency/).selectOption('GBP');
    await field(page, 'Actual sale price per unit (GBP)').fill('30.00');
    await page.getByRole('button', { name: 'Save sale' }).click();
    await expect(page.getByText('Enter the exchange rate for this currency.')).toBeVisible();
    await page.getByLabel(/^Exchange rate: 1 GBP = \? USD/).fill('1.25');
    await page.getByRole('button', { name: 'Save sale' }).click();
    await expect(page.getByTestId('realized')).toHaveText('$23.46');
    await expect(page.locator('main')).toContainText('£30.00');
  });

  test('teams: invite, role-based access, role change and removal', async ({ page, browser }, info) => {
    await newOnboardedUser(page, 'boss', { business: 'Boss Resale Co' });
    await startTrial(page); // the Free plan is single-user
    await recordPurchase(page);

    const email = uniqueEmail('teammate');
    await page.goto('/settings/members');
    const invite = page.getByRole('form', { name: 'Invite a teammate' });
    await invite.getByLabel('Email address').fill(email);
    await invite.getByLabel('Role').selectOption('viewer');
    await invite.getByRole('button', { name: 'Send invitation' }).click();
    await expect(invite.getByRole('status')).toContainText('Invitation created.');
    await expect(page.getByRole('region', { name: 'Pending invitations' })).toContainText(email);
    await expectNoHorizontalScroll(page);

    const other = await browser.newContext(info.project.use);
    const b = await other.newPage();
    await signUp(b, email, PASSWORD);
    await confirmEmail(b, email);
    await completeOnboarding(b, { business: 'Teammate Own Co' });
    await expect(b.getByText('You have 1 pending invitation(s).')).toBeVisible();
    await b.getByRole('link', { name: 'View invitations' }).click();
    await expect(b.getByRole('region', { name: 'Invitations' })).toContainText('Boss Resale Co');
    await b.getByRole('button', { name: 'Accept' }).click();
    await expect(b.getByText('You joined the business.')).toBeVisible();

    // Viewer: sees stock and sales, no purchase records, cannot change anything.
    await b.goto('/inventory');
    await expect(b.getByText('E2E cordless drill')).toBeVisible();
    await expect(b.getByRole('link', { name: 'Record purchase' })).toHaveCount(0);
    await expect(b.getByRole('link', { name: 'Purchases' })).toHaveCount(0);
    await b.goto('/inventory/purchases');
    await expect(b).toHaveURL(/\/inventory$/);
    await b.goto('/sales');
    await expect(b.getByRole('link', { name: 'Record a sale' })).toHaveCount(0);
    await b.goto('/reports');
    await expect(b.getByRole('group', { name: 'Total money invested' })).toHaveCount(0);
    await expect(b.getByRole('group', { name: 'Total inventory value' })).toContainText('$43.30');

    // Owner promotes to manager → can record sales.
    await page.reload();
    const row = page.locator(`[data-member="${email}"]`);
    await row.getByLabel(/^Change role/).selectOption('manager');
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Role updated.')).toBeVisible();
    await b.goto('/sales');
    await expect(b.getByRole('link', { name: 'Record a sale' }).first()).toBeVisible();

    // Removal ends access to that business.
    await page.locator(`[data-member="${email}"]`).getByRole('button', { name: /^Remove/ }).click();
    await expect(page.getByText('Member removed.')).toBeVisible();
    await b.goto('/inventory');
    await expect(b.getByText('E2E cordless drill')).toHaveCount(0);
    await other.close();
  });
});

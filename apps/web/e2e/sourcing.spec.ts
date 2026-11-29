import { type Page, expect, test } from '@playwright/test';
import { adminQuery, expectNoHorizontalScroll, newOnboardedUser } from './helpers';

// Synthetic identifiers, unique per test run (never real products).
const rand = (digits: number) => Array.from({ length: digits }, (_, i) => (i === 0 ? 1 + Math.floor(Math.random() * 9) : Math.floor(Math.random() * 10))).join('');
function syntheticUpc(): string {
  const body = `0${rand(10)}`;
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return body + ((10 - (sum % 10)) % 10);
}

async function recordPrice(
  page: Page,
  f: { code: string; title?: string; price: string; regular?: string; type?: string; store?: string; shelf?: string; qty?: string; upc?: string },
  expectSaved = true,
) {
  await page.goto('/sourcing/record');
  await page.getByLabel('Product link or number').fill(f.code);
  if (f.title) await page.getByLabel('Product name').fill(f.title);
  if (f.upc) await page.getByLabel('UPC on the shelf tag or box').fill(f.upc);
  if (f.store) await page.getByLabel('Store', { exact: true }).selectOption({ label: f.store });
  await page.getByLabel('Price (USD)', { exact: true }).fill(f.price);
  if (f.regular) await page.getByLabel('Regular price (USD)').fill(f.regular);
  if (f.type) await page.getByLabel('Price type').selectOption({ label: f.type });
  if (f.shelf) await page.getByLabel('What you saw on the shelf').selectOption({ label: f.shelf });
  if (f.qty) await page.getByLabel('Units you counted').fill(f.qty);
  await page.getByRole('button', { name: 'Save price' }).click();
  // Wait for the outcome so a following navigation cannot cancel the save.
  if (expectSaved) await expect(page).toHaveURL(/notice=price-recorded/);
  else await expect(page.locator('[aria-invalid="true"], [role="alert"]').first()).toBeVisible();
}

test.describe('sourcing — Home Depot', () => {
  test('record a price from a product link; inventory is labelled unavailable', async ({ page }) => {
    await newOnboardedUser(page, 'src', { name: 'Riley Price' });
    const internet = rand(9);
    const upc = syntheticUpc();
    await recordPrice(page, {
      code: `https://www.homedepot.com/p/Synthetic-Test-Drill/${internet}`,
      title: `E2E synthetic drill ${internet}`,
      upc,
      price: '129.00',
      regular: '199.00',
      type: 'Clearance',
      shelf: 'In stock',
      qty: '3',
    });
    await expect(page).toHaveURL(/\/sourcing\/products\/[0-9a-f-]{36}\?notice=price-recorded$/);
    await expect(page.getByText('Price recorded.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`E2E synthetic drill ${internet}`);

    // Identifiers: Internet # links to the retailer page (opened by people only), UPC attached.
    const link = page.getByRole('link', { name: new RegExp(internet) });
    await expect(link).toHaveAttribute('href', `https://www.homedepot.com/p/${internet}`);
    await expect(page.getByText(upc)).toBeVisible();

    // Honest inventory: no authorized source → "Not available"; the shelf count is an observation.
    const inventory = page.locator('section', { has: page.getByRole('heading', { name: 'Store inventory' }) });
    await expect(inventory).toContainText('Live inventory · The Home Depot');
    await expect(inventory).toContainText('Not available');
    await expect(inventory).toContainText('no authorized data source');
    await expect(inventory).toContainText('In stock · 3');
    await expect(inventory).toContainText('Not live inventory');

    // History with price, regular price, type and attribution.
    const history = page.locator('section', { has: page.getByRole('heading', { name: 'Price history' }) });
    await expect(history).toContainText('$129.00');
    await expect(history).toContainText('$199.00');
    await expect(history).toContainText('Clearance');
    await expect(history).toContainText('Your team · Riley Price');
    await expectNoHorizontalScroll(page);
  });

  test('validates codes, names, prices and times', async ({ page }) => {
    await newOnboardedUser(page, 'srcval');
    await recordPrice(page, { code: 'not a code', price: '1' }, false);
    await expect(page.getByText('couldn’t recognise this code')).toBeVisible();
    await expect(page.getByLabel('Product link or number')).toHaveValue('not a code');

    await recordPrice(page, { code: rand(9), price: '12,50' }, false);
    await expect(page.getByText('Enter a price like 19.98.')).toBeVisible();

    await recordPrice(page, { code: rand(9), price: '12.50' }, false);
    await expect(page.getByText('this product is new to the catalog')).toBeVisible();

    await page.goto('/sourcing/record');
    await page.getByLabel('Product link or number').fill(rand(9));
    await page.getByLabel('Product name').fill('E2E synthetic item');
    await page.getByLabel('Price (USD)', { exact: true }).fill('5');
    await page.getByLabel('When you saw this price').fill('2099-01-01T10:00');
    await page.getByRole('button', { name: 'Save price' }).click();
    await expect(page.getByText('can’t be in the future')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('stores: add by store page link, reject duplicates, record a store price', async ({ page }) => {
    await newOnboardedUser(page, 'stores');
    const number = rand(4);
    await page.goto('/sourcing/stores');
    await expect(page.getByText('No stores yet')).toBeVisible();
    const add = async (value: string) => {
      await page.getByLabel('Store number or store page link').fill(value);
      await page.getByLabel('Store name').fill('E2E Test Store');
      await page.getByLabel('Street address').fill('1 Synthetic Way');
      await page.getByLabel('City').fill('Houston');
      await page.getByLabel('State').fill('TX');
      await page.getByLabel('ZIP code').fill('77070');
      await page.getByRole('button', { name: 'Add store' }).click();
    };
    await add('12');
    await expect(page.getByText('Enter a 4-digit store number')).toBeVisible();
    await add(`https://www.homedepot.com/l/Synthetic/TX/Houston/77070/${number}`);
    await expect(page.getByText('Store added.')).toBeVisible();
    await expect(page.getByText(`#${number}`)).toBeVisible();
    await add(number);
    await expect(page.getByText('You already added this store.')).toBeVisible();

    const internet = rand(9);
    await recordPrice(page, { code: internet, title: `E2E store item ${internet}`, price: '24.97', store: `The Home Depot · E2E Test Store (#${number})` });
    await expect(page).toHaveURL(/notice=price-recorded/);
    await expect(page.locator('section', { has: page.getByRole('heading', { name: 'Latest price by store' }) })).toContainText(`E2E Test Store #${number}`);
  });

  test('search finds products by Internet #, UPC and name; unknown codes offer to record', async ({ page }) => {
    await newOnboardedUser(page, 'search');
    const internet = rand(9);
    const upc = syntheticUpc();
    await recordPrice(page, { code: internet, title: `E2E searchable widget ${internet}`, price: '9.99', upc });
    for (const q of [internet, upc, `searchable widget ${internet}`]) {
      await page.goto(`/sourcing?q=${encodeURIComponent(q)}`);
      await expect(page.getByRole('link', { name: new RegExp(`E2E searchable widget ${internet}`) }).first()).toBeVisible();
    }
    await page.goto(`/sourcing?q=${internet}`);
    await expect(page.getByText(`Internet # ${internet}`)).toBeVisible();

    const unknown = rand(9);
    await page.goto(`/sourcing?q=${unknown}`);
    await expect(page.getByText('This code is not in your catalog yet.')).toBeVisible();
    await page.getByRole('link', { name: 'Record a price for this item' }).click();
    await expect(page.getByLabel('Product link or number')).toHaveValue(unknown);
  });

  test("another business sees the shared product but not this business's prices", async ({ page, browser }) => {
    const internet = rand(9);
    const first = await browser.newPage();
    await newOnboardedUser(first, 'owner-a');
    await recordPrice(first, { code: internet, title: `E2E private price ${internet}`, price: '42.00', shelf: 'Only a few', qty: '2' });
    await expect(first).toHaveURL(/notice=price-recorded/);
    const productUrl = new URL(first.url()).pathname;
    await first.close();

    await newOnboardedUser(page, 'owner-b');
    await page.goto(productUrl);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`E2E private price ${internet}`);
    await expect(page.getByText('$42.00')).toHaveCount(0);
    await expect(page.getByText('No shelf observations yet.')).toBeVisible();
    await page.goto('/sourcing');
    await expect(page.getByText('No prices recorded yet')).toBeVisible();
  });

  test('viewers can look but not record', async ({ page, browser }) => {
    const owner = await browser.newPage();
    const ownerEmail = await newOnboardedUser(owner, 'src-owner', { business: 'Sourcing Shared' });
    await owner.close();
    const viewerEmail = await newOnboardedUser(page, 'src-viewer');
    await adminQuery(
      `insert into business_memberships (business_id, user_id, role, status, joined_at)
       select b.id, v.id, 'viewer', 'active', now() from businesses b, users v
       where b.name = 'Sourcing Shared' and b.created_by = (select id from users where email = $1) and v.email = $2`,
      [ownerEmail, viewerEmail],
    );
    await page.goto('/businesses');
    await page.getByRole('button', { name: 'Switch to this business: Sourcing Shared' }).click();
    await expect(page.getByText('Overview of Sourcing Shared')).toBeVisible();
    await page.goto('/sourcing/record');
    await expect(page.getByText('can view sourcing data but not record prices')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save price' })).toHaveCount(0);
    await page.goto('/sourcing');
    await expect(page.getByRole('link', { name: 'Record a price', exact: true })).toHaveCount(0);
  });

  test('retailer data page reports capabilities honestly', async ({ page }) => {
    await newOnboardedUser(page, 'retailers');
    await page.goto('/sourcing/retailers');
    const cap = (name: string) => page.locator(`[data-capability="${name}"]`);
    await expect(cap('inventory_availability')).toContainText('Not available');
    await expect(cap('inventory_availability')).toContainText('no authorized data source');
    await expect(cap('product_search')).toContainText('Not available');
    await expect(cap('price_collection')).toContainText('Available');
    await expect(cap('price_collection')).toContainText('Your team');
    await expect(page.getByText('Best Buy')).toBeVisible();
    await expect(page.getByText('Official API exists')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

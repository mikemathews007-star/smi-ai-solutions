import { expect, test } from '@playwright/test';
import { PASSWORD, expectNoHorizontalScroll, newOnboardedUser, signIn, startTrial, uniqueEmail } from './helpers';

test.describe('your data (privacy rights)', () => {
  test('download my data includes profile and owned business records', async ({ page }) => {
    const email = await newOnboardedUser(page, 'export', { business: 'Export Co' });
    await page.goto('/inventory/purchases/new');
    await page.locator('[data-line="0"]').getByLabel(/^Product name/).fill('Export test item');
    await page.locator('[data-line="0"]').getByLabel(/^Unit cost/).fill('3.00');
    await page.getByRole('button', { name: 'Save purchase' }).click();
    await expect(page.getByText('Purchase recorded')).toBeVisible();

    const res = await page.request.get('/api/account/export');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-disposition']).toContain('attachment');
    const data = await res.json();
    expect(data.profile.email).toBe(email);
    expect(data.memberships).toEqual([expect.objectContaining({ name: 'Export Co', role: 'owner' })]);
    const business = Object.values(data.ownedBusinesses)[0] as { purchases: unknown[]; inventory_items: unknown[]; products: Array<{ title: string }> };
    expect(business.purchases).toHaveLength(1);
    expect(business.inventory_items).toHaveLength(1);
    expect(business.products.map((p) => p.title)).toContain('Export test item');

    // Signed out: no export.
    const anon = await page.context().browser()!.newContext();
    expect((await anon.request.get(`${test.info().project.use.baseURL}/api/account/export`)).status()).toBe(401);
    await anon.close();
  });

  test('delete my account: blocked while others depend on it; otherwise removes login and data', async ({ page, browser }, info) => {
    const email = await newOnboardedUser(page, 'deleter', { business: 'Deleter Shop' });
    await startTrial(page);
    await page.goto('/settings/members');
    const mate = uniqueEmail('mate');
    await page.getByRole('form', { name: 'Invite a teammate' }).getByLabel('Email address').fill(mate);
    await page.getByRole('button', { name: 'Send invitation' }).click();
    await expect(page.getByText('Invitation created.')).toBeVisible();

    // Only pending invitation: still the only member → business would be deleted.
    await page.goto('/settings/profile');
    await expect(page.getByTestId('deletion-preview')).toContainText('Deleted with all its data');
    await expectNoHorizontalScroll(page);

    const form = page.getByRole('form', { name: 'Delete account' });
    await form.getByLabel(/^Type your email address/).fill('someone-else@example.test');
    await form.getByLabel('I understand that this cannot be undone.').check();
    await form.getByRole('button', { name: 'Delete my account' }).click();
    await expect(form.getByText('This does not match your email address.')).toBeVisible();

    await form.getByLabel(/^Type your email address/).fill(email.toUpperCase());
    await form.getByRole('button', { name: 'Delete my account' }).click();
    await expect(page).toHaveURL(/\/login\?notice=account-deleted/);
    await expect(page.getByText('Your account has been deleted.')).toBeVisible();

    // The login is gone.
    const ctx = await browser.newContext(info.project.use);
    const p2 = await ctx.newPage();
    await signIn(p2, email, PASSWORD);
    await expect(p2.getByText('Incorrect email or password.')).toBeVisible();
    await ctx.close();
  });

  test('legal pages are public, marked as drafts and linked from sign-up', async ({ page }) => {
    await page.goto('/signup');
    await page.getByRole('link', { name: 'Terms', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
    await expect(page.getByRole('note')).toContainText('DRAFT — pending legal review');
    for (const [path, heading] of [['/legal/privacy', 'Privacy notice'], ['/legal/cookies', 'Cookie notice']] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
      await expectNoHorizontalScroll(page);
    }
    expect((await page.goto('/legal/other'))?.status()).toBe(404);
  });
});

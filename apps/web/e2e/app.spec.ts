import { expect, test } from '@playwright/test';
import { PASSWORD, adminQuery, expectNoHorizontalScroll, newOnboardedUser, openNav, signIn, startTrial } from './helpers';

test.describe('dashboard', () => {
  test('shows real, empty figures and the setup checklist — no sample data', async ({ page }) => {
    await newOnboardedUser(page, 'dash', { name: 'Avery Chen' });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome, Avery Chen');
    for (const label of ['Units in inventory', 'Open opportunities', 'Sales, last 30 days', 'Watched products']) {
      const card = page.getByRole('group', { name: label });
      await expect(card).toContainText('0');
      await expect(card).toContainText('No data yet');
    }
    await expect(page.getByText('Connect your eBay seller account')).toBeVisible();
    await expect(page.locator('#main').getByText('Soon').first()).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('navigation works on this screen size', async ({ page, isMobile }) => {
    await newOnboardedUser(page, 'nav');
    const nav = await openNav(page);
    await expect(nav.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Inventory' })).toHaveAttribute('href', '/inventory');
    await expect(nav.getByRole('link', { name: 'Reports' })).toHaveAttribute('href', '/reports');
    await nav.getByRole('link', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/settings\/profile$/);
    if (isMobile) {
      await expect(page.getByRole('dialog')).toHaveCount(0); // drawer closes after navigating
      const nav2 = await openNav(page);
      // Regression: the drawer must cover the full screen height, not just the header.
      const box = await nav2.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);
      await expect(nav2.getByRole('link', { name: 'Businesses' })).toBeInViewport();
      await page.keyboard.press('Escape');
      await expect(nav2).toBeHidden();
    } else {
      await expect(page.getByRole('button', { name: 'Open menu' })).toBeHidden();
    }
    await expectNoHorizontalScroll(page);
  });
});

test.describe('profile', () => {
  test('updates preferences, including language used for <html lang>', async ({ page }) => {
    await newOnboardedUser(page, 'profile');
    await page.goto('/settings/profile');
    await expect(page.getByLabel('Email address', { exact: true })).toBeDisabled();
    await page.getByLabel('Your name').fill('Morgan Lee');
    await page.getByLabel('Language').selectOption('en-GB');
    await page.getByLabel('Time zone', { exact: true }).selectOption('Europe/London');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('status')).toHaveText('Saved.');
    await page.reload();
    await expect(page.getByLabel('Your name')).toHaveValue('Morgan Lee');
    await expect(page.getByLabel('Time zone', { exact: true })).toHaveValue('Europe/London');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-GB');

    // A failed save keeps every field as the user left it.
    await page.getByLabel('Your name').fill('');
    await page.getByLabel('Country you live in').selectOption({ label: 'Japan' });
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Enter your name.')).toBeVisible();
    await expect(page.getByLabel('Country you live in')).toHaveValue('JP');
    await expect(page.getByLabel('Country you live in').locator('option:checked')).toHaveText('Japan');
    await expect(page.getByLabel('Time zone', { exact: true })).toHaveValue('Europe/London');
    await expectNoHorizontalScroll(page);
  });

  test('changing the password requires the current password', async ({ page, context }) => {
    const email = await newOnboardedUser(page, 'chpw');
    await page.goto('/settings/profile');
    const next = 'another-strong-pass-9';
    await page.getByLabel('Current password').fill('not-my-password');
    await page.getByLabel('New password').fill(next);
    await page.getByLabel('Confirm password').fill(next);
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByText('Your current password is incorrect.')).toBeVisible();

    await page.getByLabel('Current password').fill(PASSWORD);
    await page.getByLabel('New password').fill(next);
    await page.getByLabel('Confirm password').fill(next);
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByText('Password changed.')).toBeVisible();

    await context.clearCookies();
    await signIn(page, email, next);
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});

test.describe('businesses and memberships', () => {
  test('create a second business, switch between them, and edit settings', async ({ page }) => {
    await newOnboardedUser(page, 'multi', { business: 'First Flips' });
    await page.goto('/businesses');
    await expect(page.locator('#main').getByText('First Flips', { exact: true })).toBeVisible();
    await page.getByLabel('Business name').fill('Second Source LLC');
    await page.getByRole('button', { name: 'Create business' }).click();
    await expect(page).toHaveURL(/\/dashboard\?notice=business-created$/);
    await expect(page.getByText('Overview of Second Source LLC')).toBeVisible();

    // Switch back using the switcher (sidebar on desktop, drawer on phones).
    const nav = await openNav(page);
    await nav.getByLabel('Switch business').selectOption({ label: 'First Flips' });
    await expect(page.getByText('Overview of First Flips')).toBeVisible();

    await page.goto('/settings/business');
    await page.getByLabel('Business name').fill('First Flips Renamed');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('status')).toHaveText('Saved.');

    await page.goto('/businesses');
    await expect(page.locator('#main').getByText('First Flips Renamed', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Switch to this business: Second Source LLC' }).click();
    await expect(page.getByText('Overview of Second Source LLC')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('markets can be updated, and validation requires at least one of each', async ({ page }) => {
    await newOnboardedUser(page, 'markets');
    await page.goto('/settings/markets');
    await page.getByRole('checkbox', { name: 'United States', exact: true }).uncheck();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Choose at least one country you buy in.')).toBeVisible();
    await page.getByRole('checkbox', { name: 'Mexico', exact: true }).check();
    await page.getByRole('checkbox', { name: 'Canada', exact: true }).check();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('status')).toHaveText('Saved.');
    await page.goto('/dashboard');
    await expect(page.locator('section', { hasText: 'Business details' })).toContainText('Mexico');
  });
});

test.describe('authorization', () => {
  test("a tampered active-business cookie cannot open someone else's business", async ({ page, context, browser }) => {
    // Owner A
    const other = await browser.newPage();
    await newOnboardedUser(other, 'victim', { business: 'Victim Holdings' });
    const [victim] = await adminQuery<{ id: string }>("select id from businesses where name = 'Victim Holdings' order by created_at desc limit 1");
    await other.close();

    // Attacker B points the cookie at A's business.
    await newOnboardedUser(page, 'attacker', { business: 'Attacker Co' });
    await context.addCookies([{ name: 'active_business', value: victim!.id, url: page.url() }]);
    await page.goto('/dashboard');
    await expect(page.getByText('Overview of Attacker Co')).toBeVisible();
    await expect(page.getByText('Victim Holdings')).toHaveCount(0);
    await page.goto('/settings/members');
    await expect(page.getByText('victim', { exact: false })).toHaveCount(0);
  });

  test('a viewer sees the business but cannot change its settings', async ({ page, browser }) => {
    const owner = await browser.newPage();
    const ownerEmail = await newOnboardedUser(owner, 'owner', { business: 'Shared Shop' });
    await startTrial(owner); // a second member needs a paid plan
    await owner.close();

    const viewerEmail = await newOnboardedUser(page, 'viewer', { business: 'Viewer Own' });
    // No invitation UI yet (later phase): grant the membership directly in the database.
    await adminQuery(
      `insert into business_memberships (business_id, user_id, role, status, joined_at)
       select b.id, v.id, 'viewer', 'active', now()
       from businesses b, users v
       where b.name = 'Shared Shop' and b.created_by = (select id from users where email = $1)
         and v.email = $2`,
      [ownerEmail, viewerEmail],
    );

    await page.goto('/businesses');
    await page.getByRole('button', { name: 'Switch to this business: Shared Shop' }).click();
    await expect(page.getByText('Overview of Shared Shop')).toBeVisible();
    await expect(page.locator('section', { hasText: 'Business details' })).toContainText('Viewer');

    await page.goto('/settings/business');
    await expect(page.getByText('Only owners and admins can change these settings.')).toBeVisible();
    await expect(page.getByLabel('Business name')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);

    // Bypass the UI: re-enable the form and force a submit. The server must refuse.
    await page.evaluate(() => {
      const form = document.querySelector('form:has(input[name="businessId"])')!;
      form.querySelectorAll('[disabled]').forEach((el) => el.removeAttribute('disabled'));
      const button = document.createElement('button');
      button.type = 'submit';
      button.textContent = 'Force save';
      form.append(button);
    });
    await page.getByLabel('Business name').fill('Hijacked');
    await page.getByRole('button', { name: 'Force save' }).click();
    await expect(page.getByRole('alert').filter({ hasText: "You don't have permission to do that." })).toBeVisible();
    const [row] = await adminQuery<{ n: number }>("select count(*)::int as n from businesses where name = 'Hijacked'");
    expect(row!.n).toBe(0);

    await page.goto('/settings/members');
    await expect(page.getByText(ownerEmail)).toBeVisible();
    await expect(page.getByText('Owner', { exact: true })).toBeVisible();
  });
});

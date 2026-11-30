import { type Page, expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, newOnboardedUser, startTrial } from './helpers';

// Runs against the development billing SIMULATOR (BILLING_MODE=simulated): no
// payment provider, no money. Prices are the owner's proposed hypotheses loaded
// from packages/db/seeds/billing-plans.json.

const plan = (page: Page, code: string) => page.locator(`[data-plan="${code}"]`);

async function invite(page: Page, email: string) {
  await page.goto('/settings/members');
  const form = page.getByRole('form', { name: 'Invite a teammate' });
  await form.getByLabel('Email address').fill(email);
  await form.getByRole('button', { name: 'Send invitation' }).click();
  return form;
}

test.describe('subscriptions', () => {
  test('Free plan limits and features; trial unlocks them', async ({ page }) => {
    await newOnboardedUser(page, 'billfree');
    await page.goto('/settings/billing');
    await expect(page.locator('[data-billing-mode="simulated"]')).toContainText('Simulated billing');
    await expect(page.getByTestId('current-plan')).toHaveText('Free');
    await expect(page.getByTestId('plan-state')).toHaveText('Free plan');
    // Prices come from the plan catalogue and are labelled as proposals.
    await expect(plan(page, 'starter')).toContainText('$19.00');
    await expect(plan(page, 'pro')).toContainText('$49.00');
    await expect(plan(page, 'business')).toContainText('$99.00');
    await expect(plan(page, 'pro')).toContainText('Proposed price');
    await expect(page.locator('[data-usage="members"]')).toContainText('1 of 1');
    await expectNoHorizontalScroll(page);

    // Limit enforced by the database, explained in the UI.
    await expect(await invite(page, `free-${Date.now()}@example.test`)).toContainText('Your plan’s limit has been reached', { timeout: 10_000 });
    await page.goto('/reports');
    await expect(page.getByTestId('advanced-locked')).toBeVisible();

    await startTrial(page, 'Pro');
    await expect(page.getByTestId('current-plan')).toHaveText('Pro');
    await expect(page.getByTestId('plan-state')).toContainText('Free trial until');
    await expect(page.getByTestId('invoices')).toContainText('$0.00');
    await expect(page.getByTestId('invoices')).toContainText('Simulated');
    // One trial per business.
    await expect(plan(page, 'business').getByRole('button')).toHaveText('Upgrade to Business');
    await expect(await invite(page, `trial-${Date.now()}@example.test`)).toContainText('Invitation created.');
    await page.goto('/reports');
    await expect(page.getByTestId('advanced-locked')).toHaveCount(0);
  });

  test('upgrade, renewal, downgrade blocked by usage, scheduled downgrade, cancel and resume', async ({ page }) => {
    await newOnboardedUser(page, 'billflow');
    await startTrial(page, 'Starter');

    // Upgrade during the trial: plan switches, trial continues.
    await plan(page, 'business').getByRole('button', { name: 'Upgrade to Business' }).click();
    await expect(page.getByText('Your plan was updated.')).toBeVisible();
    await expect(page.getByTestId('current-plan')).toHaveText('Business');
    await expect(page.getByTestId('plan-state')).toContainText('Free trial until');

    // Trial ends → first paid invoice.
    await page.getByRole('button', { name: 'Simulate: end current period' }).click();
    await expect(page.getByText('Simulated period ended.')).toBeVisible();
    await expect(page.getByTestId('plan-state')).toContainText('Renews on');
    await expect(page.getByTestId('invoices').locator('li').first()).toContainText('$99.00');

    // Usage above the target plan blocks the downgrade — nothing is deleted.
    const stamp = Date.now();
    for (const n of [1, 2]) await expect(await invite(page, `t${n}-${stamp}@example.test`)).toContainText('Invitation created.');
    await page.goto('/settings/billing');
    await plan(page, 'starter').getByRole('button', { name: 'Switch to Starter' }).click();
    await expect(page.getByText('To move to Starter, first reduce: Team members (incl. pending invitations) (3 used, 2 allowed).')).toBeVisible();
    await expect(page.getByTestId('current-plan')).toHaveText('Business');

    await page.goto('/settings/members');
    await page.getByRole('region', { name: 'Pending invitations' }).getByRole('button', { name: 'Revoke' }).first().click();
    await page.goto('/settings/billing');
    await plan(page, 'starter').getByRole('button', { name: 'Switch to Starter' }).click();
    await expect(page.getByText('Your plan will change at the end of the current period.')).toBeVisible();
    await expect(page.getByTestId('current-plan')).toHaveText('Business');
    await expect(page.getByTestId('pending')).toContainText('Changes to Starter on');
    await page.getByRole('button', { name: 'Simulate: end current period' }).click();
    await expect(page.getByTestId('current-plan')).toHaveText('Starter');
    await expect(page.getByTestId('invoices').locator('li').first()).toContainText('$19.00');

    // Upgrade mid-period is prorated (charged at once, never more than the full price difference).
    await plan(page, 'pro').getByRole('button', { name: 'Upgrade to Pro' }).click();
    await expect(page.getByTestId('current-plan')).toHaveText('Pro');
    await expect(page.getByTestId('invoices')).toContainText('$30.00');

    // Cancel at period end, then resume.
    await page.getByRole('button', { name: 'Cancel subscription' }).click();
    await expect(page.getByTestId('plan-state')).toContainText('you will move to Free');
    await page.getByRole('button', { name: 'Keep my subscription' }).click();
    await expect(page.getByTestId('plan-state')).toContainText('Renews on');
    await page.getByRole('button', { name: 'Cancel subscription' }).click();
    await page.getByRole('button', { name: 'Simulate: end current period' }).click();
    await expect(page.getByTestId('current-plan')).toHaveText('Free');
    await expect(page.getByTestId('plan-state')).toHaveText('Free plan');
    // No second trial after one was used.
    await expect(plan(page, 'pro').getByRole('button')).toHaveText('Choose Pro');
    await expectNoHorizontalScroll(page);
  });
});

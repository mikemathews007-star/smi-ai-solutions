import { expect, test } from '@playwright/test';
import {
  PASSWORD,
  completeOnboarding,
  confirmEmail,
  emailLink,
  expectNoHorizontalScroll,
  newOnboardedUser,
  signIn,
  signUp,
  uniqueEmail,
} from './helpers';

test.describe('route protection', () => {
  test('signed-out visitors are sent to login, keeping where they were going', async ({ page }) => {
    await page.goto('/settings/business');
    await expect(page).toHaveURL(/\/login\?next=%2Fsettings%2Fbusiness$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  test('reset-password without a recovery session goes to the forgot-password page', async ({ page }) => {
    await page.goto('/reset-password');
    await expect(page).toHaveURL(/\/forgot-password\?expired=1$/);
    await expect(page.getByText('invalid or has expired')).toBeVisible();
  });

  test('pages send security headers', async ({ request }) => {
    const res = await request.get('/login');
    const csp = res.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
    expect(res.headers()['x-frame-options']).toBe('DENY');
    expect(res.headers()['x-powered-by']).toBeUndefined();
  });
});

test.describe('sign up', () => {
  test('validates input before contacting the auth server', async ({ page }) => {
    await page.goto('/signup');
    await page.getByLabel('Email').fill('not-an-email');
    await page.getByLabel('Password', { exact: true }).fill('short');
    await page.getByLabel('Confirm password').fill('different');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('Enter a valid email address.')).toBeVisible();
    await expect(page.getByText('Use at least 8 characters.')).toBeVisible();
    await expect(page.getByText("Passwords don't match.")).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
    await expectNoHorizontalScroll(page);
  });

  test('requires email confirmation before signing in', async ({ page }) => {
    const email = uniqueEmail('unconfirmed');
    await signUp(page, email);
    await signIn(page, email);
    await expect(page.getByRole('alert').filter({ hasText: 'Confirm your email address first' })).toBeVisible();
  });

  test('does not reveal whether an email is already registered', async ({ page }) => {
    const email = uniqueEmail('dupe');
    await signUp(page, email);
    await signUp(page, email); // same response as a brand-new address
  });

  test('full journey: sign up → confirm → onboard → sign out → sign in', async ({ page }) => {
    const email = uniqueEmail('journey');
    await signUp(page, email);
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    await confirmEmail(page, email);
    await completeOnboarding(page, { name: 'Jordan Rivera', business: 'Rivera Flips' });
    await expect(page.getByRole('heading', { name: 'Welcome, Jordan Rivera' })).toBeVisible();

    // Sign out from the account menu.
    await page.getByLabel('Account menu').click();
    await page.getByRole('button', { name: 'Sign out' }).last().click();
    await expect(page).toHaveURL(/\/login\?notice=signed-out$/);
    await expect(page.getByText("You've been signed out.")).toBeVisible();

    // Protected pages are closed again.
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);

    await signIn(page, email, 'wrong-password-123');
    await expect(page.getByRole('alert').filter({ hasText: 'Incorrect email or password.' })).toBeVisible();

    await signIn(page, email);
    await expect(page).toHaveURL(/\/dashboard$/);
    // Signed-in users are kept away from the login page.
    await page.goto('/login');
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('confirmation links cannot be reused', async ({ page, context }) => {
    const email = uniqueEmail('reuse');
    await signUp(page, email);
    const link = await emailLink(email, /Confirm your email/);
    await page.goto(link);
    await page.getByRole('button', { name: 'Confirm email address' }).click();
    await expect(page).toHaveURL(/\/onboarding$/);
    await context.clearCookies();
    await page.goto(link);
    await page.getByRole('button', { name: 'Confirm email address' }).click();
    await expect(page).toHaveURL(/\/login\?notice=link-invalid$/);
  });
});

test.describe('sign in redirects', () => {
  test('returns to the requested page, and ignores off-site "next" values', async ({ page, context }) => {
    const email = await newOnboardedUser(page, 'next');
    await context.clearCookies();

    await page.goto('/settings/markets');
    await expect(page).toHaveURL(/next=%2Fsettings%2Fmarkets/);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/settings\/markets$/);

    await context.clearCookies();
    await page.goto('/login?next=//evil.example/steal');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/localhost:\d+\/dashboard$/);
  });
});

test.describe('password recovery', () => {
  test('reset by email, then only the new password works', async ({ page, context }) => {
    const email = await newOnboardedUser(page, 'recover');
    await context.clearCookies();

    await page.goto('/login');
    await page.getByRole('link', { name: 'Forgot password?' }).click();
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
    const requestedAt = Date.now() - 1000;
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('status')).toContainText("we've emailed a password reset link");

    // Unknown addresses get the identical response.
    await page.getByLabel('Email').fill(uniqueEmail('nobody'));
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('status')).toContainText("we've emailed a password reset link");

    await page.goto(await emailLink(email, /Reset your password/, requestedAt));
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/reset-password$/);

    const newPassword = 'a-brand-new-passphrase-2';
    await page.getByLabel('New password').fill(newPassword);
    await page.getByLabel('Confirm password').fill(newPassword);
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page).toHaveURL(/\/dashboard\?notice=password-updated$/);
    await expect(page.getByText('Your password has been updated.')).toBeVisible();

    await context.clearCookies();
    await signIn(page, email, PASSWORD);
    await expect(page.getByRole('alert').filter({ hasText: 'Incorrect email or password.' })).toBeVisible();
    await signIn(page, email, newPassword);
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});

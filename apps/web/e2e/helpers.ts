import { randomUUID } from 'node:crypto';
import { type Page, expect } from '@playwright/test';
import pg from 'pg';

export const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
export const ADMIN_DB = process.env.E2E_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/platform_dev';
export const PASSWORD = 'correct-horse-battery-1';

/** Unique, clearly synthetic address per test (example.test is reserved, RFC 2606). */
export function uniqueEmail(label = 'user'): string {
  return `e2e-${label}-${randomUUID().slice(0, 8)}@example.test`;
}

/** Polls Mailpit for the newest email to `to` and returns the app link in it. */
export async function emailLink(to: string, subject: RegExp, notBefore = 0): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=5`);
    const data = (await res.json()) as { messages: Array<{ ID: string; Subject: string; Created: string }> };
    const msg = data.messages.find((m) => subject.test(m.Subject) && Date.parse(m.Created) >= notBefore);
    if (msg) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`)).json()) as { HTML: string };
      const href = /href="([^"]*\/auth\/confirm[^"]*)"/.exec(full.HTML)?.[1];
      if (!href) throw new Error('no confirmation link in email');
      const url = new URL(href.replace(/&amp;/g, '&'));
      return url.pathname + url.search; // re-target to the app under test
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no "${subject}" email for ${to}`);
}

export async function signUp(page: Page, email: string, password = PASSWORD) {
  await page.goto('/signup');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/signup\/check-email$/);
}

export async function confirmEmail(page: Page, email: string) {
  await page.goto(await emailLink(email, /Confirm your email/));
  await page.getByRole('button', { name: 'Confirm email address' }).click();
}

export interface OnboardingInput {
  name?: string;
  country?: string;          // visible label, e.g. "United States"
  business?: string;
  kind?: 'Individual reseller' | 'Resale business';
  timezone?: string;         // IANA id
}

export async function completeOnboarding(page: Page, input: OnboardingInput = {}) {
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByLabel('Your name').fill(input.name ?? 'Test Reseller');
  await page.getByLabel('Country you live in').selectOption({ label: input.country ?? 'United States' });
  if (input.timezone) await page.getByLabel('Time zone', { exact: true }).selectOption(input.timezone);
  if (input.kind) await page.getByLabel(input.kind).check();
  await page.getByLabel('Business name').fill(input.business ?? 'Test Resale Co');
  // Outside the US no marketplace is preselected (only eBay US is available today).
  const ebayUs = page.getByRole('checkbox', { name: /eBay United States/ });
  if (!(await ebayUs.isChecked())) await ebayUs.check();
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

/** Full path from nothing to an onboarded, signed-in user. */
export async function newOnboardedUser(page: Page, label = 'user', input: OnboardingInput = {}) {
  const email = uniqueEmail(label);
  await signUp(page, email);
  await confirmEmail(page, email);
  await completeOnboarding(page, input);
  return email;
}

export async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Opens the navigation: drawer on phones, sidebar is always visible on desktop. */
export async function openNav(page: Page) {
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible()) {
    await menu.click();
    return page.getByRole('dialog', { name: 'Main navigation' });
  }
  return page.getByRole('complementary');
}

export async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'page should not scroll horizontally').toBeLessThanOrEqual(0);
}

export async function adminQuery<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: ADMIN_DB });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows as T[];
  } finally {
    await client.end();
  }
}

/** Starts a free trial of a paid plan through the (simulated) billing page. */
export async function startTrial(page: Page, plan = 'Pro') {
  await page.goto('/settings/billing');
  await page.locator(`[data-plan="${plan.toLowerCase()}"]`).getByRole('button', { name: /free trial/ }).click();
  await expect(page.getByText('Your free trial has started.')).toBeVisible();
}

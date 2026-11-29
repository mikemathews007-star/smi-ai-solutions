import { type Page, expect } from '@playwright/test';

// Synthetic identifiers, unique per test run (never real products).
export const rand = (digits: number) => Array.from({ length: digits }, (_, i) => (i === 0 ? 1 + Math.floor(Math.random() * 9) : Math.floor(Math.random() * 10))).join('');
export function syntheticUpc(): string {
  const body = `0${rand(10)}`;
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return body + ((10 - (sum % 10)) % 10);
}

export async function recordPrice(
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


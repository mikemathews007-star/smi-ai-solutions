// Opt-in visual tour for manual review: SCREENSHOTS=1 pnpm test:e2e e2e/screens.spec.ts
// Images go to test-results/screens/<project>/ (git-ignored).
import { expect, test } from '@playwright/test';
import { confirmEmail, newOnboardedUser, openNav, signUp, uniqueEmail } from './helpers';

test.skip(!process.env.SCREENSHOTS, 'set SCREENSHOTS=1 to capture screens');

test('capture key screens', async ({ page }, info) => {
  const dir = `test-results/screens/${info.project.name}`;
  const shot = (name: string) => page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });

  await page.goto('/login');
  await shot('01-login');
  const email = uniqueEmail('screens');
  await signUp(page, email);
  await shot('02-check-email');
  await confirmEmail(page, email);
  await expect(page).toHaveURL(/onboarding/);
  await shot('03-onboarding');
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page.getByText('Enter your name.')).toBeVisible();
  await shot('04-onboarding-errors');
  await page.context().clearCookies();

  await newOnboardedUser(page, 'screens', { name: 'Jordan Rivera', business: 'Rivera Flips' });
  await shot('05-dashboard');
  if (info.project.name !== 'desktop') {
    await openNav(page);
    await page.screenshot({ path: `${dir}/06-nav-drawer.png` }); // viewport only: the drawer is position:fixed
    await page.keyboard.press('Escape');
  }
  await page.goto('/settings/profile');
  await shot('07-settings-profile');
  await page.goto('/settings/markets');
  await shot('08-settings-markets');
  await page.goto('/settings/members');
  await shot('09-settings-members');
  await page.goto('/businesses');
  await shot('10-businesses');
});

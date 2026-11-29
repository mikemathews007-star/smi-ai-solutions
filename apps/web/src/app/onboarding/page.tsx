import { getBrand } from '@platform/brand';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Monogram } from '@/components/ui/misc';
import { getAppContext } from '@/lib/context';
import { getMessages } from '@/lib/i18n';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { SignOutButton } from '@/components/app/sign-out-button';
import { completeOnboarding } from './actions';
import { OnboardingForm } from './onboarding-form';

export const metadata: Metadata = { title: 'Set up your account' };

export default async function OnboardingPage() {
  const ctx = await getAppContext();
  if (ctx.profile?.onboardingCompletedAt && ctx.active) redirect('/dashboard');

  const m = getMessages(ctx.locale);
  const options = buildOptions(await getReferenceData(), ctx.locale, m);
  const brand = getBrand();
  const home = ctx.profile?.homeCountry ?? '';
  const homeCountry = options.countries.find((c) => c.value === home);

  return (
    <div className="min-h-dvh">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-4">
          <span className="inline-flex items-center gap-2.5 font-semibold">
            <Monogram text={brand.monogram} />
            <span className="hidden sm:inline">{brand.productName}</span>
          </span>
          <div className="flex items-center gap-3 text-sm text-muted">
            <span className="hidden max-w-48 truncate sm:inline">{ctx.user.email}</span>
            <SignOutButton label={m.auth.signOut} />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8 pb-[max(env(safe-area-inset-bottom),2rem)]">
        <h1 className="text-2xl font-semibold tracking-tight">{m.onboarding.title}</h1>
        <p className="mt-1 mb-6 text-[15px] text-muted">{m.onboarding.subtitle}</p>
        <OnboardingForm
          action={completeOnboarding}
          m={m}
          options={options}
          initial={{
            homeCountry: home,
            preferredCurrency: ctx.profile?.preferredCurrency ?? homeCountry?.defaultCurrency ?? '',
            locale: ctx.profile?.locale ?? 'en-US',
            timezone: ctx.profile?.timezone ?? 'UTC',
            businessCountry: home,
            baseCurrency: homeCountry?.defaultCurrency ?? '',
            businessTimezone: ctx.profile?.timezone ?? 'UTC',
          }}
        />
      </main>
    </div>
  );
}

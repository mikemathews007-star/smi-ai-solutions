'use client';

import { useEffect, useRef, useState } from 'react';
import { type Bind, BusinessFields, MarketsFields, ProfileFields } from '@/components/forms/sections';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { FormStatus, valueOf } from '@/components/ui/form-status';
import { SubmitButton } from '@/components/ui/submit-button';
import type { Messages } from '@/lib/i18n';
import type { FormOptions } from '@/lib/options';
import { useForm } from '@/components/ui/use-form';
import type { FormState } from '@/lib/validation';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

type Values = Record<
  'homeCountry' | 'preferredCurrency' | 'locale' | 'timezone' | 'businessCountry' | 'baseCurrency' | 'businessTimezone',
  string
>;

/**
 * Onboarding with smart defaults: choosing your country pre-fills currency,
 * language, business country and sourcing country until you change them
 * yourself; the time zone is detected from the device.
 */
export function OnboardingForm({ action, m, options, initial }: { action: Action; m: Messages; options: FormOptions; initial: Values }) {
  const { state, pending, formProps } = useForm(action);
  const [values, setValues] = useState<Values>(initial);
  const [kind, setKind] = useState('individual');
  const [sourcing, setSourcing] = useState<string[]>(initial.homeCountry ? [initial.homeCountry] : []);
  const defaultMarketplaces = (country: string) =>
    options.marketplaces.filter((mp) => mp.active && mp.countryCode === country).map((mp) => mp.id);
  const [marketplaces, setMarketplaces] = useState<string[]>(defaultMarketplaces(initial.homeCountry));
  const touched = useRef(new Set<string>());

  // Detect the device time zone / language once, unless already chosen.
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const zoneExists = options.timeZones.some((g) => g.options.some((o) => o.value === tz));
    const lang = navigator.language;
    const localeExists = options.locales.some((o) => o.value === lang);
    setValues((v) => ({
      ...v,
      ...(zoneExists && !touched.current.has('timezone') ? { timezone: tz } : {}),
      ...(zoneExists && !touched.current.has('businessTimezone') ? { businessTimezone: tz } : {}),
      ...(localeExists && !touched.current.has('locale') ? { locale: lang } : {}),
    }));
  }, [options]);

  const onCountry = (code: string) => {
    const c = options.countries.find((x) => x.value === code);
    const t = touched.current;
    setValues((v) => ({
      ...v,
      homeCountry: code,
      ...(c && !t.has('preferredCurrency') ? { preferredCurrency: c.defaultCurrency } : {}),
      ...(c && !t.has('baseCurrency') ? { baseCurrency: c.defaultCurrency } : {}),
      ...(!t.has('businessCountry') ? { businessCountry: code } : {}),
      ...(c?.defaultLocale && !t.has('locale') && options.locales.some((o) => o.value === c.defaultLocale)
        ? { locale: c.defaultLocale }
        : {}),
    }));
    if (!t.has('sourcingCountries')) setSourcing([code]);
    if (!t.has('marketplaces')) setMarketplaces(defaultMarketplaces(code));
  };

  const bind: Bind = (name) => ({
    value: values[name as keyof Values] ?? '',
    onChange: (e) => {
      const value = e.currentTarget.value;
      if (name === 'homeCountry') return onCountry(value);
      touched.current.add(name);
      setValues((v) => ({ ...v, [name]: value }));
    },
  });

  const e = state.fieldErrors;
  return (
    <form {...formProps} className="space-y-6">
      <FormStatus state={state} messages={m} />
      <Card>
        <CardHeader title={`1. ${m.onboarding.profileSection}`} />
        <CardBody>
          <ProfileFields m={m} options={options} errors={e} bind={bind} displayName={valueOf(state, 'displayName')} />
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={`2. ${m.onboarding.businessSection}`} />
        <CardBody>
          <BusinessFields m={m} options={options} errors={e} bind={bind} kind={kind} onKindChange={setKind} businessName={valueOf(state, 'businessName')} />
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={`3. ${m.onboarding.marketsSection}`} />
        <CardBody>
          <MarketsFields
            m={m}
            options={options}
            errors={e}
            sourcing={sourcing}
            marketplaces={marketplaces}
            onSourcingChange={(next) => {
              touched.current.add('sourcingCountries');
              setSourcing(next);
            }}
            onMarketplacesChange={(next) => {
              touched.current.add('marketplaces');
              setMarketplaces(next);
            }}
          />
        </CardBody>
      </Card>
      <div className="flex justify-end">
        <SubmitButton pending={pending} size="lg" pendingLabel={m.common.loading} className="w-full sm:w-auto">
          {m.onboarding.finish}
        </SubmitButton>
      </div>
    </form>
  );
}

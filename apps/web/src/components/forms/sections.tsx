// Field groups shared by onboarding and settings. Pure presentational: each
// field's value binding comes from `bind`, so the same markup works controlled
// (onboarding, with smart defaults) or uncontrolled (settings forms).
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { ChoiceCard, ChoiceGroup } from '@/components/ui/choice';
import { SelectField, TextField } from '@/components/ui/field';
import { errorsFor } from '@/components/ui/form-status';
import type { Messages } from '@/lib/i18n';
import type { FormOptions } from '@/lib/options';
import type { FieldErrors } from '@/lib/validation';

type Binding = { value?: string; defaultValue?: string; onChange?: (e: { currentTarget: { value: string } }) => void };
export type Bind = (name: string) => Binding;

interface SectionProps {
  m: Messages;
  options: FormOptions;
  errors?: FieldErrors;
  bind: Bind;
  disabled?: boolean;
}

export function ProfileFields({ m, options, errors, bind, disabled, displayName }: SectionProps & { displayName?: string }) {
  const o = m.onboarding;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <TextField
        id="displayName"
        label={o.displayName}
        autoComplete="name"
        required
        maxLength={100}
        defaultValue={displayName}
        errors={errorsFor(errors, 'displayName', m)}
        disabled={disabled}
        className="sm:col-span-2"
      />
      <SelectField id="homeCountry" label={o.homeCountry} required options={options.countries} placeholder={m.common.selectPlaceholder} errors={errorsFor(errors, 'homeCountry', m)} disabled={disabled} {...bind('homeCountry')} />
      <SelectField id="preferredCurrency" label={o.preferredCurrency} required options={options.currencies} placeholder={m.common.selectPlaceholder} errors={errorsFor(errors, 'preferredCurrency', m)} disabled={disabled} {...bind('preferredCurrency')} />
      <SelectField id="locale" label={o.language} hint={o.languageHint} required options={options.locales} errors={errorsFor(errors, 'locale', m)} disabled={disabled} {...bind('locale')} />
      <SelectField id="timezone" label={o.timezone} hint={o.timezoneHint} required groups={options.timeZones} errors={errorsFor(errors, 'timezone', m)} disabled={disabled} {...bind('timezone')} />
    </div>
  );
}

export function BusinessFields({
  m,
  options,
  errors,
  bind,
  disabled,
  businessName,
  kind,
  onKindChange,
}: SectionProps & { businessName?: string; kind?: string; onKindChange?: (k: string) => void }) {
  const o = m.onboarding;
  const kindCard = (value: 'individual' | 'business', label: string, description: string) => (
    <ChoiceCard
      type="radio"
      name="kind"
      value={value}
      label={label}
      description={description}
      disabled={disabled}
      {...(onKindChange
        ? { checked: kind === value, onChange: (c: boolean) => c && onKindChange(value) }
        : { defaultChecked: kind === value })}
    />
  );
  return (
    <div className="space-y-4">
      <ChoiceGroup id="kind" legend={o.kind} errors={errorsFor(errors, 'kind', m)} columns={2}>
        {kindCard('individual', o.kindIndividual, o.kindIndividualHint)}
        {kindCard('business', o.kindBusiness, o.kindBusinessHint)}
      </ChoiceGroup>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          id="businessName"
          label={o.businessName}
          hint={o.businessNameHint}
          autoComplete="organization"
          required
          maxLength={200}
          defaultValue={businessName}
          errors={errorsFor(errors, 'businessName', m)}
          disabled={disabled}
          className="sm:col-span-2"
        />
        <SelectField id="businessCountry" label={o.businessCountry} required options={options.countries} placeholder={m.common.selectPlaceholder} errors={errorsFor(errors, 'businessCountry', m)} disabled={disabled} {...bind('businessCountry')} />
        <SelectField id="baseCurrency" label={o.baseCurrency} hint={o.baseCurrencyHint} required options={options.currencies} placeholder={m.common.selectPlaceholder} errors={errorsFor(errors, 'baseCurrency', m)} disabled={disabled} {...bind('baseCurrency')} />
        <SelectField id="businessTimezone" label={o.businessTimezone} required groups={options.timeZones} errors={errorsFor(errors, 'businessTimezone', m)} disabled={disabled} className="sm:col-span-2" {...bind('businessTimezone')} />
      </div>
    </div>
  );
}

export function MarketsFields({
  m,
  options,
  errors,
  disabled,
  sourcing,
  marketplaces,
  onSourcingChange,
  onMarketplacesChange,
}: Omit<SectionProps, 'bind'> & {
  sourcing: string[];
  marketplaces: string[];
  onSourcingChange?: (next: string[]) => void;
  onMarketplacesChange?: (next: string[]) => void;
}) {
  const o = m.onboarding;
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...new Set([...list, v])] : list.filter((x) => x !== v));
  const binding = (list: string[], v: string, cb?: (next: string[]) => void) =>
    cb ? { checked: list.includes(v), onChange: (c: boolean) => cb(toggle(list, v, c)) } : { defaultChecked: list.includes(v) };
  const soon: ReactNode = <Badge>{m.common.notAvailableYet}</Badge>;
  return (
    <div className="space-y-6">
      <ChoiceGroup id="sourcingCountries" legend={o.sourcingCountries} hint={o.sourcingCountriesHint} errors={errorsFor(errors, 'sourcingCountries', m)} columns={3}>
        {options.countries.map((c) => (
          <ChoiceCard
            key={c.value}
            type="checkbox"
            name="sourcingCountries"
            value={c.value}
            label={c.label}
            disabled={disabled}
            {...binding(sourcing, c.value, onSourcingChange)}
          />
        ))}
      </ChoiceGroup>
      <ChoiceGroup id="marketplaces" legend={o.marketplaces} hint={o.marketplacesHint} errors={errorsFor(errors, 'marketplaces', m)} columns={2}>
        {options.marketplaces.map((mp) => (
          <ChoiceCard
            key={mp.id}
            type="checkbox"
            name="marketplaces"
            value={mp.id}
            label={mp.label}
            description={mp.domain}
            badge={mp.active ? null : soon}
            disabled={disabled || !mp.active}
            {...binding(marketplaces, mp.id, onMarketplacesChange)}
          />
        ))}
      </ChoiceGroup>
    </div>
  );
}

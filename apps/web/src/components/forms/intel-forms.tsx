'use client';

import { CardBody, CardFooter } from '@/components/ui/card';
import { ChoiceCard, ChoiceGroup } from '@/components/ui/choice';
import { type SelectOption, SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { FormStatus, errorsFor, valueOf } from '@/components/ui/form-status';
import { SubmitButton } from '@/components/ui/submit-button';
import { useForm } from '@/components/ui/use-form';
import type { Messages } from '@/lib/i18n';
import type { FormState } from '@/lib/validation';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

export function AssumptionsForm({
  action,
  m,
  businessId,
  currencies,
  initial,
  readOnly,
}: {
  action: Action;
  m: Messages;
  businessId: string;
  currencies: SelectOption[];
  initial: { currency: string; shipping: string; packaging: string; tax: string; maxAge: string };
  readOnly: boolean;
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.intel;
  const e = state.fieldErrors;
  const v = (key: keyof typeof initial) => valueOf(state, key) ?? initial[key];
  return (
    <form {...formProps} aria-label={k.assumptionsTitle}>
      <input type="hidden" name="businessId" value={businessId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormStatus state={state} messages={m} />
        </div>
        <SelectField id="currency" label={k.assumptionsCurrency} options={currencies} required disabled={readOnly} defaultValue={v('currency')} errors={errorsFor(e, 'currency', m)} />
        <TextField id="maxAge" label={k.assumptionsMaxAge} required inputMode="numeric" disabled={readOnly} defaultValue={v('maxAge')} errors={errorsFor(e, 'maxAge', m)} />
        <TextField id="shipping" label={k.assumptionsShipping} required inputMode="decimal" placeholder="0.00" disabled={readOnly} defaultValue={v('shipping')} errors={errorsFor(e, 'shipping', m)} />
        <TextField id="packaging" label={k.assumptionsPackaging} required inputMode="decimal" placeholder="0.00" disabled={readOnly} defaultValue={v('packaging')} errors={errorsFor(e, 'packaging', m)} />
        <TextField id="tax" label={k.assumptionsTax} hint={k.assumptionsTaxHint} required inputMode="decimal" placeholder="0" disabled={readOnly} defaultValue={v('tax')} errors={errorsFor(e, 'tax', m)} />
      </CardBody>
      {readOnly ? null : (
        <CardFooter>
          <SubmitButton pending={pending} pendingLabel={m.common.loading}>{k.assumptionsSave}</SubmitButton>
        </CardFooter>
      )}
    </form>
  );
}

export function DiscoveryForm({
  action,
  m,
  businessId,
  observationId,
  marketplaces,
  categories,
  defaults,
}: {
  action: Action;
  m: Messages;
  businessId: string;
  observationId: string;
  marketplaces: Array<SelectOption & { currency: string }>;
  categories: SelectOption[];
  defaults: { marketplaceId: string; category: string };
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.intel;
  const e = state.fieldErrors;
  const v = (key: string, fallback = '') => valueOf(state, key) ?? fallback;
  const visibility = v('visibility', 'business');
  const mkCurrency = marketplaces.find((x) => x.value === v('marketplaceId', defaults.marketplaceId))?.currency ?? '';
  return (
    <form {...formProps}>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="observationId" value={observationId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormStatus state={state} messages={m} />
        </div>
        <div className="sm:col-span-2">
          <ChoiceGroup id="visibility" legend={k.visibility} errors={errorsFor(e, 'visibility', m)} columns={2}>
            <ChoiceCard type="radio" name="visibility" value="business" label={k.visibilityBusiness} description={k.visibilityBusinessHint} defaultChecked={visibility === 'business'} />
            <ChoiceCard type="radio" name="visibility" value="community" label={k.visibilityCommunity} description={k.visibilityCommunityHint} defaultChecked={visibility === 'community'} />
          </ChoiceGroup>
        </div>
        <SelectField id="marketplaceId" label={k.targetMarketplace} options={marketplaces} defaultValue={v('marketplaceId', defaults.marketplaceId)} errors={errorsFor(e, 'marketplaceId', m)} />
        <TextField
          id="estimate"
          label={k.estimate.replace('{currency}', mkCurrency)}
          hint={k.estimateHint}
          optionalLabel={m.common.optional}
          inputMode="decimal"
          placeholder="0.00"
          defaultValue={v('estimate')}
          errors={errorsFor(e, 'estimate', m)}
        />
        <SelectField id="category" label={k.categoryLabel} optionalLabel={m.common.optional} options={[{ value: '', label: k.categoryNone }, ...categories]} defaultValue={v('category', defaults.category)} />
        <TextAreaField id="notes" label={k.notes} hint={k.notesHint} optionalLabel={m.common.optional} maxLength={1000} rows={3} defaultValue={v('notes')} className="sm:col-span-2" />
      </CardBody>
      <CardFooter>
        <SubmitButton pending={pending} pendingLabel={m.common.loading}>{k.submit}</SubmitButton>
      </CardFooter>
    </form>
  );
}

export function WatchlistCreateForm({ action, m, businessId }: { action: Action; m: Messages; businessId: string }) {
  const { state, pending, formProps } = useForm(action, { resetOnSuccess: true });
  const k = m.watch;
  return (
    <form {...formProps} aria-label={k.newList}>
      <input type="hidden" name="businessId" value={businessId} />
      <CardBody className="space-y-3">
        <FormStatus state={state} messages={m} />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <TextField id="name" label={k.listName} required maxLength={100} defaultValue={state.status === 'error' ? (valueOf(state, 'name') ?? '') : ''} errors={errorsFor(state.fieldErrors, 'name', m)} className="flex-1" />
          <SubmitButton pending={pending} pendingLabel={m.common.loading}>{k.create}</SubmitButton>
        </div>
      </CardBody>
    </form>
  );
}

export function WatchForm({
  action,
  m,
  businessId,
  productId,
  watchlists,
  currencies,
  defaultCurrency,
}: {
  action: Action;
  m: Messages;
  businessId: string;
  productId: string;
  watchlists: SelectOption[];
  currencies: SelectOption[];
  defaultCurrency: string;
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.watch;
  const e = state.fieldErrors;
  const v = (key: string, fallback = '') => valueOf(state, key) ?? fallback;
  return (
    <form {...formProps} aria-label={k.watchTitle}>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="productId" value={productId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="sm:col-span-3">
          <FormStatus state={state} messages={m} />
        </div>
        <SelectField id="watchlistId" label={k.list} options={watchlists} required defaultValue={v('watchlistId', watchlists[0]?.value ?? '')} errors={errorsFor(e, 'watchlistId', m)} />
        <SelectField id="targetCurrency" label={k.targetCurrency} options={currencies} defaultValue={v('targetCurrency', defaultCurrency)} errors={errorsFor(e, 'targetCurrency', m)} />
        <TextField id="target" label={k.target.replace(' ({currency})', '')} optionalLabel={m.common.optional} inputMode="decimal" placeholder="0.00" defaultValue={v('target')} errors={errorsFor(e, 'target', m)} />
        <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-3">
          <input type="checkbox" name="includeCommunity" defaultChecked={v('includeCommunity') === 'on'} className="size-4 accent-[var(--brand-primary)]" />
          {k.includeCommunity}
        </label>
      </CardBody>
      <CardFooter>
        <SubmitButton pending={pending} pendingLabel={m.common.loading}>{k.add}</SubmitButton>
      </CardFooter>
    </form>
  );
}

'use client';

import { CardBody, CardFooter } from '@/components/ui/card';
import { type SelectOption, SelectField, TextField } from '@/components/ui/field';
import { FormStatus, errorsFor, valueOf } from '@/components/ui/form-status';
import { SubmitButton } from '@/components/ui/submit-button';
import { useForm } from '@/components/ui/use-form';
import type { Messages } from '@/lib/i18n';
import type { FormState } from '@/lib/validation';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

export function RecordSaleForm({
  action,
  m,
  businessId,
  productId,
  marketplaceId,
  currency,
  countries,
  defaults,
}: {
  action: Action;
  m: Messages;
  businessId: string;
  productId: string;
  marketplaceId: string;
  currency: string;
  countries: SelectOption[];
  defaults: { soldAt: string; destinationCountry: string };
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.market;
  const e = state.fieldErrors;
  const v = (key: string, fallback = '') => valueOf(state, key) ?? fallback;
  const money = (id: string, label: string, required = false) => (
    <TextField
      id={id}
      label={`${label} (${currency})`}
      required={required}
      optionalLabel={m.common.optional}
      inputMode="decimal"
      placeholder="0.00"
      defaultValue={v(id)}
      errors={errorsFor(e, id, m)}
    />
  );
  return (
    <form {...formProps}>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="productId" value={productId} />
      <input type="hidden" name="marketplaceId" value={marketplaceId} />
      <CardBody className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormStatus state={state} messages={m} />
        </div>
        <TextField id="soldAt" type="datetime-local" label={k.soldAt} required defaultValue={v('soldAt', defaults.soldAt)} errors={errorsFor(e, 'soldAt', m)} />
        <TextField id="quantity" label={k.quantity} required inputMode="numeric" defaultValue={v('quantity', '1')} errors={errorsFor(e, 'quantity', m)} />
        {money('unitPrice', k.unitPrice, true)}
        {money('shippingCharged', k.shippingCharged)}
        {money('marketplaceFees', k.marketplaceFees)}
        {money('shippingCost', k.shippingCost)}
        {money('otherCosts', k.otherCosts)}
        <SelectField id="destinationCountry" label={k.destination} options={countries} defaultValue={v('destinationCountry', defaults.destinationCountry)} errors={errorsFor(e, 'destinationCountry', m)} />
        <TextField id="orderId" label={k.orderId} optionalLabel={m.common.optional} defaultValue={v('orderId')} errors={errorsFor(e, 'orderId', m)} />
      </CardBody>
      <CardFooter>
        <SubmitButton pending={pending} pendingLabel={m.common.loading}>
          {k.saveSale}
        </SubmitButton>
      </CardFooter>
    </form>
  );
}

export function FeeProfileForm({
  action,
  m,
  businessId,
  marketplaceId,
  currency,
  initial,
  readOnly,
}: {
  action: Action;
  m: Messages;
  businessId: string;
  marketplaceId: string;
  currency: string;
  initial: { fvfRate: string; perOrder: string; promotedRate: string; otherRate: string; appliesToShipping: boolean; sourceNote: string };
  readOnly: boolean;
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.market;
  const e = state.fieldErrors;
  const v = (key: keyof typeof initial) => valueOf(state, key) ?? String(initial[key]);
  return (
    <form {...formProps}>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="marketplaceId" value={marketplaceId} />
      <CardBody className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormStatus state={state} messages={m} />
        </div>
        <TextField id={`${marketplaceId}-fvfRate`} name="fvfRate" label={k.fvfRate} required inputMode="decimal" placeholder="0.00" disabled={readOnly} defaultValue={v('fvfRate')} errors={errorsFor(e, 'fvfRate', m)} />
        <TextField id={`${marketplaceId}-perOrder`} name="perOrder" label={`${k.perOrder} (${currency})`} required inputMode="decimal" placeholder="0.00" disabled={readOnly} defaultValue={v('perOrder')} errors={errorsFor(e, 'perOrder', m)} />
        <TextField id={`${marketplaceId}-promotedRate`} name="promotedRate" label={k.promotedRate} optionalLabel={m.common.optional} inputMode="decimal" disabled={readOnly} defaultValue={v('promotedRate')} errors={errorsFor(e, 'promotedRate', m)} />
        <TextField id={`${marketplaceId}-otherRate`} name="otherRate" label={k.otherRate} optionalLabel={m.common.optional} inputMode="decimal" disabled={readOnly} defaultValue={v('otherRate')} errors={errorsFor(e, 'otherRate', m)} />
        <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-2">
          <input type="checkbox" name="appliesToShipping" defaultChecked={initial.appliesToShipping} disabled={readOnly} className="size-4 accent-[var(--brand-primary)]" />
          {k.appliesToShipping}
        </label>
        <TextField id={`${marketplaceId}-sourceNote`} name="sourceNote" label={k.sourceNote} optionalLabel={m.common.optional} maxLength={500} disabled={readOnly} defaultValue={v('sourceNote')} className="sm:col-span-2" />
      </CardBody>
      {readOnly ? null : (
        <CardFooter>
          <SubmitButton pending={pending} pendingLabel={m.common.loading}>
            {k.saveFees}
          </SubmitButton>
        </CardFooter>
      )}
    </form>
  );
}

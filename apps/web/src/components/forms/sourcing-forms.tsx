'use client';

import { Alert } from '@/components/ui/alert';
import { Card, CardBody, CardFooter, CardHeader } from '@/components/ui/card';
import { type SelectGroup, type SelectOption, SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { FormStatus, errorsFor, valueOf } from '@/components/ui/form-status';
import { SubmitButton } from '@/components/ui/submit-button';
import { useForm } from '@/components/ui/use-form';
import { format, type Messages } from '@/lib/i18n';
import type { FormState } from '@/lib/validation';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

export interface MarketOption extends SelectOption {
  currency: string;
  schemes: SelectOption[];
}

export function RecordPriceForm({
  action,
  m,
  businessId,
  markets,
  stores,
  defaults,
  timezone,
}: {
  action: Action;
  m: Messages;
  businessId: string;
  markets: MarketOption[];
  stores: SelectOption[];
  defaults: { market: string; code: string; observedAt: string };
  timezone: string;
}) {
  const { state, pending, formProps } = useForm(action);
  const s = m.sourcing;
  const e = state.fieldErrors;
  const v = (k: string, fallback = '') => valueOf(state, k) ?? fallback;
  const market = markets.find((mk) => mk.value === v('market', defaults.market)) ?? markets[0]!;
  const optional = m.common.optional;

  return (
    <form {...formProps} className="space-y-6">
      <input type="hidden" name="businessId" value={businessId} />
      <FormStatus state={state} messages={m} />

      <Card>
        <CardHeader title={s.productSection} />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <SelectField id="market" label={s.retailer} required options={markets} defaultValue={market.value} className="sm:col-span-2" />
          <TextField
            id="code"
            label={s.code}
            hint={s.codeHint}
            required
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            defaultValue={v('code', defaults.code)}
            errors={errorsFor(e, 'code', m)}
            className="sm:col-span-2"
          />
          <SelectField
            id="codeType"
            label={s.codeType}
            options={[{ value: 'auto', label: s.codeTypeAuto }, ...market.schemes, { value: 'GTIN', label: s.codeTypeUpc }]}
            defaultValue={v('codeType', 'auto')}
            errors={errorsFor(e, 'codeType', m)}
          />
          <TextField id="extraUpc" label={s.extraUpc} hint={s.extraUpcHint} optionalLabel={optional} inputMode="numeric" defaultValue={v('extraUpc')} errors={errorsFor(e, 'extraUpc', m)} />
          <TextField id="title" label={s.productTitle} hint={s.productTitleHint} optionalLabel={optional} maxLength={500} defaultValue={v('title')} errors={errorsFor(e, 'title', m)} />
          <TextField id="brand" label={s.brand} optionalLabel={optional} maxLength={200} defaultValue={v('brand')} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={s.priceSection} />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id="storeId"
            label={s.store}
            hint={s.storeHint}
            options={[{ value: '', label: s.storeOnline }, ...stores]}
            defaultValue={v('storeId')}
            errors={errorsFor(e, 'storeId', m)}
            className="sm:col-span-2"
          />
          <TextField id="price" label={`${s.price} (${market.currency})`} required inputMode="decimal" placeholder="0.00" defaultValue={v('price')} errors={errorsFor(e, 'price', m)} />
          <TextField id="regularPrice" label={`${s.regularPrice} (${market.currency})`} hint={s.regularPriceHint} optionalLabel={optional} inputMode="decimal" placeholder="0.00" defaultValue={v('regularPrice')} errors={errorsFor(e, 'regularPrice', m)} />
          <SelectField
            id="priceType"
            label={s.priceType}
            options={[
              { value: 'unknown', label: s.priceTypeUnknown },
              { value: 'regular', label: s.priceTypeRegular },
              { value: 'sale', label: s.priceTypeSale },
              { value: 'clearance', label: s.priceTypeClearance },
            ]}
            defaultValue={v('priceType', 'unknown')}
          />
          <TextField
            id="observedAt"
            type="datetime-local"
            label={s.observedAt}
            hint={format(s.observedAtHint, { timezone: timezone.replace(/_/g, ' ') })}
            required
            defaultValue={v('observedAt', defaults.observedAt)}
            errors={errorsFor(e, 'observedAt', m)}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={s.shelfSection} description={s.shelfHint} />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <SelectField
            id="shelfStock"
            label={s.shelfStock}
            options={[
              { value: 'not_checked', label: s.shelfNotChecked },
              { value: 'in_stock', label: s.shelfInStock },
              { value: 'limited', label: s.shelfLimited },
              { value: 'out_of_stock', label: s.shelfOut },
            ]}
            defaultValue={v('shelfStock', 'not_checked')}
          />
          <TextField id="quantitySeen" label={s.quantitySeen} optionalLabel={optional} inputMode="numeric" defaultValue={v('quantitySeen')} errors={errorsFor(e, 'quantitySeen', m)} />
          <TextAreaField id="notes" label={s.notes} optionalLabel={optional} maxLength={2000} defaultValue={v('notes')} className="sm:col-span-2" />
        </CardBody>
        <CardFooter>
          <SubmitButton pending={pending} pendingLabel={m.common.loading}>
            {s.save}
          </SubmitButton>
        </CardFooter>
      </Card>
    </form>
  );
}

export function AddStoreForm({
  action,
  m,
  businessId,
  markets,
  timeZones,
  defaultTimezone,
}: {
  action: Action;
  m: Messages;
  businessId: string;
  markets: SelectOption[];
  timeZones: SelectGroup[];
  defaultTimezone: string;
}) {
  const { state, pending, formProps } = useForm(action);
  const s = m.sourcing;
  const e = state.fieldErrors;
  const v = (k: string, fallback = '') => valueOf(state, k) ?? fallback;
  return (
    <form {...formProps}>
      <input type="hidden" name="businessId" value={businessId} />
      <CardBody className="grid gap-4 sm:grid-cols-2">
        <FormStatus state={state} messages={m} />
        <SelectField id="market" label={s.retailer} required options={markets} defaultValue={v('market', markets[0]?.value)} className="sm:col-span-2" />
        <TextField id="storeNumber" label={s.storeNumber} hint={s.storeNumberHint} required autoComplete="off" defaultValue={v('storeNumber')} errors={errorsFor(e, 'storeNumber', m)} />
        <TextField id="storeName" label={s.storeName} required defaultValue={v('storeName')} errors={errorsFor(e, 'storeName', m)} />
        <TextField id="addressLine1" label={s.addressLine1} required autoComplete="address-line1" defaultValue={v('addressLine1')} errors={errorsFor(e, 'addressLine1', m)} className="sm:col-span-2" />
        <TextField id="city" label={s.city} required autoComplete="address-level2" defaultValue={v('city')} errors={errorsFor(e, 'city', m)} />
        <div className="grid grid-cols-2 gap-4">
          <TextField id="region" label={s.region} autoComplete="address-level1" defaultValue={v('region')} />
          <TextField id="postalCode" label={s.postalCode} required inputMode="numeric" autoComplete="postal-code" defaultValue={v('postalCode')} errors={errorsFor(e, 'postalCode', m)} />
        </div>
        <SelectField id="storeTimezone" label={s.storeTimezone} required groups={timeZones} defaultValue={v('storeTimezone', defaultTimezone)} errors={errorsFor(e, 'storeTimezone', m)} className="sm:col-span-2" />
      </CardBody>
      <CardFooter>
        <SubmitButton pending={pending} pendingLabel={m.common.loading}>
          {s.saveStore}
        </SubmitButton>
      </CardFooter>
    </form>
  );
}

export function ReadOnlyNotice({ m }: { m: Messages }) {
  return <Alert tone="info">{m.sourcing.readOnly}</Alert>;
}

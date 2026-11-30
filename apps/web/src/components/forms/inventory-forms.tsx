'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CardBody, CardFooter } from '@/components/ui/card';
import { type SelectOption, SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { FormStatus, errorsFor, valueOf } from '@/components/ui/form-status';
import { SubmitButton } from '@/components/ui/submit-button';
import { useForm } from '@/components/ui/use-form';
import { type Messages, format } from '@/lib/i18n';
import type { FormState } from '@/lib/validation';

type Action = (prev: FormState, form: FormData) => Promise<FormState>;
export type StoredRate = { rate: string; date: string };

const CONDITIONS = ['new', 'open_box', 'refurbished', 'used', 'for_parts', 'unknown'] as const;

function FxField({ m, from, base, stored, value, errors }: { m: Messages; from: string; base: string; stored?: StoredRate; value: string; errors?: string[] }) {
  if (from === base) return null;
  const k = m.inv;
  return (
    <TextField
      id="fxRate"
      label={format(k.fxRate, { from, to: base })}
      hint={stored ? format(k.fxHintStored, { rate: stored.rate, date: stored.date }) : format(k.fxHintNone, { from, to: base })}
      required={!stored}
      optionalLabel={m.common.optional}
      inputMode="decimal"
      placeholder={stored?.rate ?? '0.0000'}
      defaultValue={value}
      errors={errors}
    />
  );
}

// ---------------------------------------------------------------------------
// Purchase
// ---------------------------------------------------------------------------
export function PurchaseForm({
  action,
  m,
  businessId,
  base,
  countries,
  currencies,
  retailers,
  rates,
  defaults,
  product,
}: {
  action: Action;
  m: Messages;
  businessId: string;
  base: string;
  countries: SelectOption[];
  currencies: SelectOption[];
  retailers: SelectOption[];
  rates: Record<string, StoredRate>;
  defaults: { purchasedAt: string; country: string; currency: string };
  product: { id: string; title: string } | null;
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.inv;
  const e = state.fieldErrors;
  const v = (key: string, fallback = '') => valueOf(state, key) ?? fallback;
  const [currency, setCurrency] = useState(v('currency', defaults.currency));
  const [rows, setRows] = useState<number[]>([0]);
  const [next, setNext] = useState(1);
  const uid = useId();
  const conditionOptions = CONDITIONS.map((c) => ({ value: c, label: k.conditions[c] }));

  return (
    <form {...formProps}>
      <input type="hidden" name="businessId" value={businessId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormStatus state={state} messages={m} />
        </div>
        <TextField id="purchasedAt" type="datetime-local" label={k.purchasedAt} required defaultValue={v('purchasedAt', defaults.purchasedAt)} errors={errorsFor(e, 'purchasedAt', m)} />
        <SelectField id="country" label={k.country} options={countries} required defaultValue={v('country', defaults.country)} errors={errorsFor(e, 'country', m)} />
        <SelectField id="retailerId" label={k.retailer} optionalLabel={m.common.optional} options={[{ value: '', label: k.retailerOther }, ...retailers]} defaultValue={v('retailerId')} />
        <SelectField id="currency" label={k.currency} options={currencies} required value={currency} onChange={(ev) => setCurrency(ev.currentTarget.value)} errors={errorsFor(e, 'currency', m)} />
      </CardBody>

      <fieldset className="border-t border-border">
        <legend className="sr-only">{k.items}</legend>
        <p className="px-4 pt-4 text-sm font-semibold sm:px-6" aria-hidden>{k.items}</p>
        {rows.map((key, i) => {
          const fe = (f: string) => errorsFor(e, `line.${i}.${f}`, m);
          const id = (f: string) => `${uid}-${key}-${f}`;
          const label = (text: string) => `${text}${rows.length > 1 ? ` (${format(k.item, { n: i + 1 })})` : ''}`;
          return (
            <div key={key} className="mx-4 my-3 grid grid-cols-1 gap-3 rounded-lg border border-border p-3 sm:mx-6 sm:grid-cols-6" data-line={i}>
              <div className="flex items-center justify-between sm:col-span-6">
                <span className="text-sm font-medium">{format(k.item, { n: i + 1 })}</span>
                {rows.length > 1 ? (
                  <Button variant="ghost" size="sm" onClick={() => setRows((r) => r.filter((x) => x !== key))} aria-label={format(k.removeItem, { n: i + 1 })}>
                    ✕
                  </Button>
                ) : null}
              </div>
              <input type="hidden" name="line.productId" value={i === 0 && product ? product.id : ''} />
              {i === 0 && product ? (
                <>
                  <p className="text-sm sm:col-span-6">{format(k.existingProduct, { title: product.title })}</p>
                  <input type="hidden" name="line.code" value="" />
                  <input type="hidden" name="line.name" value="" />
                </>
              ) : (
                <>
                  <TextField id={id('code')} name="line.code" label={label(k.code)} hint={i === 0 ? k.codeHint : undefined} optionalLabel={m.common.optional} autoComplete="off" spellCheck={false} className="sm:col-span-3" errors={fe('code')} />
                  <TextField id={id('name')} name="line.name" label={label(k.name)} hint={i === 0 ? k.nameHint : undefined} maxLength={500} className="sm:col-span-3" errors={fe('name')} />
                </>
              )}
              <TextField id={id('quantity')} name="line.quantity" label={label(k.quantity)} inputMode="numeric" defaultValue="1" required className="sm:col-span-1" errors={fe('quantity')} />
              <TextField id={id('unitCost')} name="line.unitCost" label={label(`${k.unitPrice} (${currency})`)} inputMode="decimal" placeholder="0.00" required className="sm:col-span-2" errors={fe('unitCost')} />
              <SelectField id={id('condition')} name="line.condition" label={label(k.condition)} options={conditionOptions} defaultValue="new" className="sm:col-span-1" />
              <TextField id={id('storage')} name="line.storage" label={label(k.storage)} placeholder={k.storageHint} optionalLabel={m.common.optional} maxLength={100} className="sm:col-span-2" errors={fe('storage')} />
            </div>
          );
        })}
        <div className="px-4 pb-4 sm:px-6">
          {rows.length < 20 ? (
            <Button variant="secondary" size="sm" onClick={() => { setRows((r) => [...r, next]); setNext((n) => n + 1); }}>
              {k.addItem}
            </Button>
          ) : null}
        </div>
      </fieldset>

      <CardBody className="grid grid-cols-1 gap-4 border-t border-border sm:grid-cols-3">
        <TextField id="tax" label={`${k.tax} (${currency})`} optionalLabel={m.common.optional} inputMode="decimal" placeholder="0.00" defaultValue={v('tax')} errors={errorsFor(e, 'tax', m)} />
        <TextField id="shipping" label={`${k.shipping} (${currency})`} optionalLabel={m.common.optional} inputMode="decimal" placeholder="0.00" defaultValue={v('shipping')} errors={errorsFor(e, 'shipping', m)} />
        <TextField id="discount" label={`${k.discount} (${currency})`} optionalLabel={m.common.optional} inputMode="decimal" placeholder="0.00" defaultValue={v('discount')} errors={errorsFor(e, 'discount', m)} />
        <div className="sm:col-span-3">
          <FxField m={m} from={currency} base={base} stored={rates[currency]} value={v('fxRate')} errors={errorsFor(e, 'fxRate', m)} />
        </div>
        <TextField id="orderRef" label={k.orderRef} optionalLabel={m.common.optional} maxLength={100} defaultValue={v('orderRef')} />
        <TextAreaField id="notes" label={k.notes} hint={k.notesHint} optionalLabel={m.common.optional} rows={2} maxLength={1000} defaultValue={v('notes')} className="sm:col-span-2" />
      </CardBody>
      <CardFooter>
        <SubmitButton pending={pending} pendingLabel={m.common.loading}>{k.save}</SubmitButton>
      </CardFooter>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Lot details, adjustment, listing
// ---------------------------------------------------------------------------
export function LotForm({ action, m, businessId, itemId, initial, readOnly }: {
  action: Action; m: Messages; businessId: string; itemId: string; readOnly: boolean;
  initial: { storage: string; condition: string; ownSku: string };
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.inv;
  const v = (key: keyof typeof initial) => valueOf(state, key) ?? initial[key];
  return (
    <form {...formProps} aria-label={k.details}>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="itemId" value={itemId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="sm:col-span-3"><FormStatus state={state} messages={m} /></div>
        <TextField id="storage" label={k.storage} placeholder={k.storageHint} optionalLabel={m.common.optional} maxLength={100} disabled={readOnly} defaultValue={v('storage')} />
        <SelectField id="condition" label={k.condition} options={CONDITIONS.map((c) => ({ value: c, label: k.conditions[c] }))} disabled={readOnly} defaultValue={v('condition')} />
        <TextField id="ownSku" label={k.ownSku} optionalLabel={m.common.optional} maxLength={60} disabled={readOnly} defaultValue={v('ownSku')} errors={errorsFor(state.fieldErrors, 'ownSku', m)} />
      </CardBody>
      {readOnly ? null : <CardFooter><SubmitButton pending={pending} pendingLabel={m.common.loading}>{k.save2}</SubmitButton></CardFooter>}
    </form>
  );
}

export function AdjustForm({ action, m, businessId, itemId }: { action: Action; m: Messages; businessId: string; itemId: string }) {
  const { state, pending, formProps } = useForm(action, { resetOnSuccess: true });
  const k = m.inv;
  const e = state.fieldErrors;
  return (
    <form {...formProps} aria-label={k.adjustTitle}>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="itemId" value={itemId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="sm:col-span-3"><FormStatus state={state} messages={m} /></div>
        <TextField id="delta" label={k.adjustQty} hint={k.adjustQtyHint} inputMode="text" required errors={errorsFor(e, 'delta', m)} />
        <SelectField id="reason" label={k.adjustReason} options={(['adjusted', 'written_off', 'returned'] as const).map((r) => ({ value: r, label: k.reasons[r] }))} defaultValue="adjusted" />
        <TextField id="note" label={k.adjustNote} optionalLabel={m.common.optional} maxLength={500} />
      </CardBody>
      <CardFooter><SubmitButton pending={pending} pendingLabel={m.common.loading} variant="secondary">{k.adjustSave}</SubmitButton></CardFooter>
    </form>
  );
}

export function ListingForm({ action, m, businessId, itemId, marketplaces, initial }: {
  action: Action; m: Messages; businessId: string; itemId: string;
  marketplaces: Array<SelectOption & { currency: string }>;
  initial: { listingId: string; marketplaceId: string; price: string; quantity: string; status: string };
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.inv;
  const e = state.fieldErrors;
  const v = (key: keyof typeof initial) => valueOf(state, key) ?? initial[key];
  const [mk, setMk] = useState(v('marketplaceId'));
  const cur = marketplaces.find((x) => x.value === mk)?.currency ?? '';
  return (
    <form {...formProps} aria-label={k.listingTitle}>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="itemId" value={itemId} />
      <input type="hidden" name="listingId" value={initial.listingId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><FormStatus state={state} messages={m} /></div>
        <SelectField id="marketplaceId" label={k.marketplace} options={marketplaces} value={mk} onChange={(ev) => setMk(ev.currentTarget.value)} errors={errorsFor(e, 'marketplaceId', m)} />
        <TextField id="price" label={`${k.listPrice}${cur ? ` (${cur})` : ''}`} inputMode="decimal" placeholder="0.00" required defaultValue={v('price')} errors={errorsFor(e, 'price', m)} />
        <TextField id="quantity" label={k.qtyListed} inputMode="numeric" required defaultValue={v('quantity')} errors={errorsFor(e, 'quantity', m)} />
        <SelectField id="status" label={k.listingStatusLabel} options={(['draft', 'active', 'ended', 'sold_out'] as const).map((st) => ({ value: st, label: k.listingStatus[st] }))} defaultValue={v('status')} />
      </CardBody>
      <CardFooter><SubmitButton pending={pending} pendingLabel={m.common.loading} variant="secondary">{k.saveListing}</SubmitButton></CardFooter>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Sale
// ---------------------------------------------------------------------------
export function SaleForm({ action, m, businessId, base, lots, marketplaces, currencies, rates, defaults }: {
  action: Action; m: Messages; businessId: string; base: string;
  lots: SelectOption[];
  marketplaces: Array<SelectOption & { currency: string }>;
  currencies: SelectOption[];
  rates: Record<string, StoredRate>;
  defaults: { itemId: string; soldAt: string; marketplaceId: string; currency: string };
}) {
  const { state, pending, formProps } = useForm(action);
  const k = m.salesMod;
  const e = state.fieldErrors;
  const v = (key: string, fallback = '') => valueOf(state, key) ?? fallback;
  const [channel, setChannel] = useState(v('channel', marketplaces.length ? 'marketplace' : 'local'));
  const [mk, setMk] = useState(v('marketplaceId', defaults.marketplaceId));
  const [currency, setCurrency] = useState(v('currency', defaults.currency));
  const money = (id: string, label: string, required = false) => (
    <TextField id={id} label={`${label} (${currency})`} required={required} optionalLabel={m.common.optional} inputMode="decimal" placeholder="0.00" defaultValue={v(id)} errors={errorsFor(e, id, m)} />
  );
  return (
    <form {...formProps}>
      <input type="hidden" name="businessId" value={businessId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><FormStatus state={state} messages={m} /></div>
        <SelectField id="itemId" label={k.lot} hint={k.lotHint} options={lots} required defaultValue={v('itemId', defaults.itemId)} errors={errorsFor(e, 'itemId', m)} className="sm:col-span-2" />
        <TextField id="quantity" label={k.quantity} inputMode="numeric" required defaultValue={v('quantity', '1')} errors={errorsFor(e, 'quantity', m)} />
        <TextField id="soldAt" type="datetime-local" label={k.soldAt} required defaultValue={v('soldAt', defaults.soldAt)} errors={errorsFor(e, 'soldAt', m)} />
        <SelectField id="channel" label={k.channel} options={(['marketplace', 'local', 'wholesale', 'other'] as const).map((c) => ({ value: c, label: k.channels[c] }))} value={channel} onChange={(ev) => setChannel(ev.currentTarget.value)} />
        {channel === 'marketplace' ? (
          <SelectField
            id="marketplaceId"
            label={k.marketplace}
            options={marketplaces}
            value={mk}
            onChange={(ev) => {
              const id = ev.currentTarget.value;
              setMk(id);
              const c = marketplaces.find((x) => x.value === id)?.currency;
              if (c) setCurrency(c);
            }}
            errors={errorsFor(e, 'marketplaceId', m)}
          />
        ) : (
          <input type="hidden" name="marketplaceId" value="" />
        )}
        <SelectField id="currency" label={k.currency} options={currencies} value={currency} onChange={(ev) => setCurrency(ev.currentTarget.value)} />
        {money('unitPrice', k.unitPrice, true)}
        {money('shippingCharged', k.shippingCharged)}
        {money('marketplaceFees', k.marketplaceFees)}
        {money('paymentFees', k.paymentFees)}
        {money('shippingCost', k.shippingCost)}
        {money('otherCosts', k.otherCosts)}
        <div className="sm:col-span-2">
          <FxField m={m} from={currency} base={base} stored={rates[currency]} value={v('fxRate')} errors={errorsFor(e, 'fxRate', m)} />
        </div>
        <TextField id="orderId" label={k.orderId} optionalLabel={m.common.optional} maxLength={100} defaultValue={v('orderId')} errors={errorsFor(e, 'orderId', m)} />
        <TextField id="notes" label={k.notes} optionalLabel={m.common.optional} maxLength={1000} defaultValue={v('notes')} />
      </CardBody>
      <CardFooter><SubmitButton pending={pending} pendingLabel={m.common.loading}>{k.save}</SubmitButton></CardFooter>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Team
// ---------------------------------------------------------------------------
export function InviteForm({ action, m, businessId }: { action: Action; m: Messages; businessId: string }) {
  const { state, pending, formProps } = useForm(action, { resetOnSuccess: true });
  const k = m.team;
  const s = m.settings;
  const roles = [
    { value: 'viewer', label: s.roleViewer },
    { value: 'member', label: s.roleMember },
    { value: 'manager', label: s.roleManager },
    { value: 'admin', label: s.roleAdmin },
  ];
  return (
    <form {...formProps} aria-label={k.inviteTitle}>
      <input type="hidden" name="businessId" value={businessId} />
      <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="sm:col-span-3"><FormStatus state={state} messages={m} /></div>
        <TextField id="email" type="email" label={k.email} required autoComplete="off" className="sm:col-span-2" errors={errorsFor(state.fieldErrors, 'email', m)} />
        <SelectField id="role" label={k.role} options={roles} defaultValue="viewer" />
      </CardBody>
      <CardFooter><SubmitButton pending={pending} pendingLabel={m.common.loading}>{k.invite}</SubmitButton></CardFooter>
    </form>
  );
}

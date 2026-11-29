'use client';

import { CalcError, type CalcResult, type Sensitivity, calculate, sensitivity } from '@platform/profit';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { cn } from '@/components/ui/cn';
import { type SelectOption, SelectField, TextField } from '@/components/ui/field';
import { FormStatus } from '@/components/ui/form-status';
import { SubmitButton } from '@/components/ui/submit-button';
import { useForm } from '@/components/ui/use-form';
import { type CalcFormState, type FieldKey, currenciesNeeded, toCalcInput } from '@/lib/calculator-form';
import { formatMoney } from '@/lib/format';
import { format, type Messages, translateKey } from '@/lib/i18n';
import type { FormState } from '@/lib/validation';

export interface DbRate {
  rate: string;
  rateDate: string;
  provider: string;
}

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

export function ProfitCalculator({
  m,
  locale,
  currencies,
  initial,
  dbRates,
  save,
  businessId,
  productId,
  defaultName,
  canSave,
}: {
  m: Messages;
  locale: string;
  currencies: Array<SelectOption & { minorUnit: number }>;
  initial: CalcFormState;
  /** Stored rates keyed "FROM>TO". */
  dbRates: Record<string, DbRate>;
  save: Action;
  businessId: string;
  productId: string | null;
  defaultName: string;
  canSave: boolean;
}) {
  const c = m.calc;
  const [s, setS] = useState<CalcFormState>(initial);
  const minorUnits = useMemo(() => Object.fromEntries(currencies.map((x) => [x.value, x.minorUnit])), [currencies]);
  const set = <K extends keyof CalcFormState>(k: K, v: CalcFormState[K]) => setS((prev) => ({ ...prev, [k]: v }));
  const needed = currenciesNeeded(s);

  // Fill stored rates for newly needed currencies, unless the user typed one.
  useEffect(() => {
    setS((prev) => {
      const rates = { ...prev.rates };
      let changed = false;
      for (const cur of currenciesNeeded(prev)) {
        const db = dbRates[`${cur}>${prev.resultCurrency}`];
        const existing = rates[cur];
        if (existing?.source === 'user_supplied' && existing.rate) continue;
        const next = db
          ? { rate: db.rate, source: 'database' as const, rateDate: db.rateDate, provider: db.provider }
          : { rate: '', source: 'user_supplied' as const, rateDate: null, provider: null };
        if (JSON.stringify(existing) !== JSON.stringify(next)) {
          rates[cur] = next;
          changed = true;
        }
      }
      return changed ? { ...prev, rates } : prev;
    });
  }, [needed.join(','), s.resultCurrency, dbRates]); // eslint-disable-line react-hooks/exhaustive-deps

  const { result, sens, errors, engineError } = useMemo(() => {
    const { input, errors } = toCalcInput(s, minorUnits);
    if (!input) return { result: null, sens: null, errors, engineError: null };
    try {
      return { result: calculate(input), sens: sensitivity(input), errors, engineError: null };
    } catch (e) {
      return { result: null, sens: null, errors, engineError: e instanceof CalcError ? e.message : String(e) };
    }
  }, [s, minorUnits]);

  const err = (k: FieldKey) => (errors[k] ? [translateKey(m, errors[k]!)] : undefined);
  const curOpts = currencies.map(({ value, label }) => ({ value, label }));
  const amountField = (id: keyof CalcFormState, label: string, currencyKey?: keyof CalcFormState, opts: { required?: boolean; hint?: string } = {}) => (
    <div className={cn('grid gap-2', currencyKey ? 'grid-cols-[minmax(0,1fr)_7.5rem]' : '')}>
      <TextField
        id={id}
        label={label}
        hint={opts.hint}
        required={opts.required}
        optionalLabel={m.common.optional}
        inputMode="decimal"
        placeholder="0.00"
        value={String(s[id])}
        onChange={(e) => set(id, e.currentTarget.value as never)}
        errors={err(id)}
      />
      {currencyKey ? (
        <SelectField
          id={`${id}-currency`}
          label={c.currency}
          options={curOpts}
          value={String(s[currencyKey])}
          onChange={(e) => set(currencyKey, e.currentTarget.value as never)}
        />
      ) : null}
    </div>
  );
  const pctField = (id: keyof CalcFormState, label: string, hint?: string) => (
    <TextField id={id} label={label} hint={hint} inputMode="decimal" placeholder="0" value={String(s[id])} onChange={(e) => set(id, e.currentTarget.value as never)} errors={err(id)} />
  );

  const R = s.resultCurrency;
  const money = (minor: bigint, cur: string) => formatMoney(minor, cur, minorUnits[cur] ?? 2, locale);
  const pctText = (b: number | null) => (b === null ? '—' : `${(b / 100).toFixed(2)}%`);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      {/* ---------------- Inputs ---------------- */}
      <div className="space-y-6">
        <Card>
          <CardHeader title={c.purchase} />
          <CardBody className="grid gap-4">
            <SelectField id="resultCurrency" label={c.reportIn} options={curOpts} value={s.resultCurrency} onChange={(e) => set('resultCurrency', e.currentTarget.value)} />
            {amountField('purchaseAmount', c.purchasePrice, 'purchaseCurrency', { required: true })}
            <div className="grid grid-cols-[9rem_minmax(0,1fr)] gap-2">
              <SelectField id="taxMode" label={c.salesTax} options={[{ value: 'rate', label: c.modeRate }, { value: 'amount', label: c.modeAmount }, { value: 'none', label: c.modeNone }]} value={s.taxMode} onChange={(e) => set('taxMode', e.currentTarget.value as CalcFormState['taxMode'])} />
              {s.taxMode !== 'none' ? (
                <TextField id="taxValue" label={s.taxMode === 'rate' ? c.taxRate : `${c.taxAmount} (${s.purchaseCurrency})`} inputMode="decimal" value={s.taxValue} onChange={(e) => set('taxValue', e.currentTarget.value)} errors={err('taxValue')} />
              ) : <span />}
            </div>
            <div className="grid grid-cols-[9rem_minmax(0,1fr)] gap-2">
              <SelectField id="dutyMode" label={c.importDuty} options={[{ value: 'none', label: c.modeNone }, { value: 'rate', label: c.modeRate }, { value: 'amount', label: c.modeAmount }]} value={s.dutyMode} onChange={(e) => set('dutyMode', e.currentTarget.value as CalcFormState['dutyMode'])} />
              {s.dutyMode === 'rate' ? (
                <TextField id="dutyValue" label={c.taxRate} inputMode="decimal" value={s.dutyValue} onChange={(e) => set('dutyValue', e.currentTarget.value)} errors={err('dutyValue')} />
              ) : s.dutyMode === 'amount' ? (
                <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2">
                  <TextField id="dutyValue" label={c.taxAmount} inputMode="decimal" value={s.dutyValue} onChange={(e) => set('dutyValue', e.currentTarget.value)} errors={err('dutyValue')} />
                  <SelectField id="dutyCurrency" label={c.currency} options={curOpts} value={s.dutyCurrency} onChange={(e) => set('dutyCurrency', e.currentTarget.value)} />
                </div>
              ) : <span />}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={c.sale} />
          <CardBody className="grid gap-4">
            {amountField('sellingAmount', c.sellingPrice, 'sellingCurrency', { required: true })}
            {amountField('shippingCharged', `${c.shippingCharged} (${s.sellingCurrency})`)}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={c.fees} description={c.paymentNote} />
          <CardBody className="grid gap-4 sm:grid-cols-2">
            {pctField('mkRate', c.marketplaceFee)}
            {amountField('mkFixed', `${c.marketplaceFixed} (${s.sellingCurrency})`)}
            <label className="flex min-h-11 items-center gap-3 text-sm sm:col-span-2">
              <input type="checkbox" checked={s.mkOnShipping} onChange={(e) => set('mkOnShipping', e.currentTarget.checked)} className="size-4 accent-[var(--brand-primary)]" />
              {c.feeOnShipping}
            </label>
            {pctField('payRate', c.paymentFee)}
            {amountField('payFixed', `${c.paymentFixed} (${s.sellingCurrency})`)}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={c.costs} />
          <CardBody className="grid gap-4">
            {amountField('shippingCost', c.shippingCost, 'shippingCurrency')}
            {amountField('packaging', c.packaging, 'packagingCurrency')}
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">{c.other}</legend>
              {s.others.map((o, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_6.5rem_auto] sm:items-end">
                  <TextField id={`other-label-${i}`} label={c.otherLabel} value={o.label} onChange={(e) => { const v = e.currentTarget.value; set('others', s.others.map((x, j) => (j === i ? { ...x, label: v } : x))); }} className="col-span-2 sm:col-span-1" />
                  <TextField id={`other-amount-${i}`} label={c.taxAmount} inputMode="decimal" value={o.amount} onChange={(e) => { const v = e.currentTarget.value; set('others', s.others.map((x, j) => (j === i ? { ...x, amount: v } : x))); }} errors={err(`other:${i}`)} />
                  <SelectField id={`other-currency-${i}`} label={c.currency} options={curOpts} value={o.currency} onChange={(e) => { const v = e.currentTarget.value; set('others', s.others.map((x, j) => (j === i ? { ...x, currency: v } : x))); }} />
                  <Button variant="ghost" onClick={() => set('others', s.others.filter((_, j) => j !== i))} className="col-span-2 sm:col-span-1">{c.remove}</Button>
                </div>
              ))}
              {s.others.length < 10 ? (
                <Button variant="secondary" size="sm" onClick={() => set('others', [...s.others, { label: '', amount: '', currency: s.resultCurrency }])}>{c.addOther}</Button>
              ) : null}
            </fieldset>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={c.conversion} />
          <CardBody className="grid gap-4 sm:grid-cols-2">
            {pctField('purchaseFx', c.purchaseFx, c.purchaseFxHint)}
            {pctField('payoutFx', c.payoutFx, c.payoutFxHint)}
          </CardBody>
          {needed.length ? (
            <CardBody className="space-y-3 border-t border-border">
              <div>
                <p className="text-sm font-medium">{c.rates}</p>
                <p className="text-sm text-muted">{format(c.ratesHint, { currency: R })}</p>
              </div>
              {needed.map((cur) => {
                const r = s.rates[cur];
                const hint = r?.source === 'database' && r.rateDate ? format(c.rateFromDb, { provider: (r.provider ?? '').toUpperCase(), date: r.rateDate }) : r?.rate ? c.rateUser : c.rateMissing;
                return (
                  <TextField
                    key={cur}
                    id={`rate-${cur}`}
                    label={format(c.rateLabel, { from: cur, to: R })}
                    hint={hint}
                    inputMode="decimal"
                    value={r?.rate ?? ''}
                    onChange={(e) => {
                      const v = e.currentTarget.value;
                      set('rates', { ...s.rates, [cur]: { rate: v, source: 'user_supplied', rateDate: null, provider: null } });
                    }}
                    errors={errors[`rate:${cur}`] ? [format(translateKey(m, errors[`rate:${cur}`]!), { from: cur, to: R })] : undefined}
                  />
                );
              })}
            </CardBody>
          ) : null}
        </Card>

        <Card>
          <CardHeader title={c.targets} description={c.targetsHint} />
          <CardBody className="grid gap-4 sm:grid-cols-2">
            {pctField('targetRoi', c.targetRoi)}
            {pctField('targetMargin', c.targetMargin)}
          </CardBody>
        </Card>
      </div>

      {/* ---------------- Results ---------------- */}
      <div className="space-y-6 lg:sticky lg:top-24 lg:self-start">
        <Card aria-label={c.projected} data-results="estimate">
          <CardHeader title={c.projected} description={c.projectedNote} actions={<Badge tone="warning">{c.projected}</Badge>} />
          <CardBody className="space-y-4">
            {engineError ? <Alert tone="danger">{engineError}</Alert> : null}
            {!result ? (
              Object.keys(errors).length ? <Alert tone="warning" title={c.errorsTitle}>{[...new Set(Object.values(errors).map((k) => translateKey(m, k!).replace(/\{from\}|\{to\}/g, '')))].join(' ')}</Alert> : null
            ) : (
              <>
                <Figure label={c.net} value={money(result.netProfit, R)} tone={result.netProfit >= 0n ? 'good' : 'bad'} big />
                <div className="grid grid-cols-2 gap-3">
                  <Figure label={c.gross} value={money(result.grossProfit, R)} />
                  <Figure label={c.sellingExpenses} value={money(result.sellingExpenses, R)} />
                  <Figure label={c.margin} value={pctText(result.marginBps)} />
                  <Figure label={c.roi} value={pctText(result.roiBps)} />
                </div>
                <Figure
                  label={c.breakEven}
                  value={result.breakEvenSellingPrice ? money(result.breakEvenSellingPrice.amountMinor, result.breakEvenSellingPrice.currency) : c.breakEvenNone}
                />
                <Figure
                  label={c.maxBuy}
                  value={result.maxPurchasePrice ? money(result.maxPurchasePrice.amountMinor, result.maxPurchasePrice.currency) : c.maxBuyNone}
                  note={format(c.maxBuyBasis, {
                    roi: s.targetRoi ? `${s.targetRoi}%` : '0%',
                    margin: s.targetMargin ? format(c.maxBuyMarginPart, { margin: `${s.targetMargin}%` }) : '',
                  })}
                />
                {result.warnings.map((w) => <Alert key={w} tone="warning">{w}</Alert>)}
              </>
            )}
          </CardBody>
          {result ? <Breakdown result={result} m={m} money={money} /> : null}
          {result && canSave ? <SaveForm save={save} m={m} state={s} businessId={businessId} productId={productId} defaultName={defaultName} /> : null}
        </Card>
        {sens ? <SensitivityTable sens={sens} m={m} money={money} /> : null}
      </div>
    </div>
  );
}

function Figure({ label, value, note, tone, big }: { label: string; value: string; note?: string; tone?: 'good' | 'bad'; big?: boolean }) {
  return (
    <div className="rounded-lg border border-border p-3" role="group" aria-label={label}>
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className={cn('mt-0.5 font-semibold tabular-nums', big ? 'text-2xl' : 'text-base', tone === 'good' && 'text-success', tone === 'bad' && 'text-danger')}>{value}</p>
      {note ? <p className="mt-0.5 text-xs text-muted">{note}</p> : null}
    </div>
  );
}

function Breakdown({ result, m, money }: { result: CalcResult; m: Messages; money: (v: bigint, c: string) => string }) {
  const c = m.calc;
  const groups: Array<[string, CalcResult['lines'][number]['category'], bigint]> = [
    [c.revenue, 'revenue', result.revenue],
    [c.costOfGoods, 'cost_of_goods', result.costOfGoods],
    [c.sellingExpenses, 'selling_expense', result.sellingExpenses],
  ];
  return (
    <div className="border-t border-border px-4 py-4 sm:px-6">
      <p className="mb-2 text-sm font-medium">{c.breakdown}</p>
      <dl className="space-y-3 text-sm">
        {groups.map(([title, cat, total]) => (
          <div key={cat}>
            <div className="flex justify-between font-medium">
              <dt>{title}</dt>
              <dd className="tabular-nums">{money(total, result.resultCurrency)}</dd>
            </div>
            {result.lines.filter((l) => l.category === cat).map((l, i) => (
              <div key={`${l.key}${i}`} className="flex justify-between gap-3 pl-3 text-muted">
                <dt className="min-w-0">
                  {l.label ?? c.lines[l.key]}
                  {l.rate ? <span className="block text-xs">{`${money(l.original.amountMinor, l.original.currency)} × ${l.rate.rate}`}</span> : null}
                </dt>
                <dd className="shrink-0 tabular-nums">{money(l.converted, result.resultCurrency)}</dd>
              </div>
            ))}
          </div>
        ))}
      </dl>
    </div>
  );
}

function SensitivityTable({ sens, m, money }: { sens: Sensitivity; m: Messages; money: (v: bigint, c: string) => string }) {
  const c = m.calc;
  const cell = (v: bigint): ReactNode => <span className={cn('tabular-nums', v >= 0n ? 'text-success' : 'text-danger')}>{money(v, sens.resultCurrency)}</span>;
  return (
    <Card>
      <CardHeader title={c.sensitivity} description={format(c.sensitivityHint, { currency: sens.resultCurrency })} actions={<Badge tone="warning">{c.projected}</Badge>} />
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={c.sensitivity}>
        <table className="w-full min-w-[28rem] text-xs" data-testid="sensitivity">
          <thead className="bg-surface-muted/60 text-muted">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">{c.sensShipping}</th>
              {sens.prices.map((p) => (
                <th key={String(p)} scope="col" className="px-2 py-2 text-right font-medium">{money(p, sens.sellingCurrency)}</th>
              ))}
              <th scope="col" className="px-3 py-2 text-right font-medium">{c.sensBreakEven}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {sens.rows.map((row, j) => (
              <tr key={String(sens.shippingCosts[j])}>
                <th scope="row" className="px-3 py-2 text-left font-medium">{sens.shippingCurrency ? money(sens.shippingCosts[j]!, sens.shippingCurrency) : '—'}</th>
                {row.map((cl) => (
                  <td key={String(cl.sellingPriceMinor)} className="px-2 py-2 text-right">{cell(cl.netProfit)}</td>
                ))}
                <td className="px-3 py-2 text-right tabular-nums">{sens.breakEvenByShipping[j] !== null ? money(sens.breakEvenByShipping[j]!, sens.sellingCurrency) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function SaveForm({ save, m, state, businessId, productId, defaultName }: { save: Action; m: Messages; state: CalcFormState; businessId: string; productId: string | null; defaultName: string }) {
  const { state: fs, pending, formProps } = useForm(save);
  return (
    <form {...formProps}>
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="productId" value={productId ?? ''} />
      <input type="hidden" name="state" value={JSON.stringify(state)} />
      <div className="flex flex-col gap-3 rounded-b-xl border-t border-border bg-surface-muted/60 px-4 py-4 sm:px-6">
        <FormStatus state={fs} messages={m} />
        <TextField id="calcName" name="name" label={m.calc.name} defaultValue={defaultName} maxLength={200} required />
        <SubmitButton pending={pending} pendingLabel={m.common.loading}>{m.calc.save}</SubmitButton>
      </div>
    </form>
  );
}

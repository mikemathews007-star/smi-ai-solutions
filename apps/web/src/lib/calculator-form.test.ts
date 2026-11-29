import { calculate } from '@platform/profit';
import { describe, expect, it } from 'vitest';
import { currenciesNeeded, emptyState, toCalcInput } from './calculator-form';

const MU = { USD: 2, GBP: 2, CAD: 2, EUR: 2, JPY: 0 };

describe('calculator form', () => {
  it('maps a domestic form to the same result as the engine scenario A', () => {
    const s = { ...emptyState('USD'), purchaseAmount: '50.00', taxValue: '8.25', sellingAmount: '100.00', shippingCharged: '10.00', mkRate: '13.25', mkFixed: '0.40', shippingCost: '12.00', packaging: '1.50' };
    const { input, errors } = toCalcInput(s, MU);
    expect(errors).toEqual({});
    const r = calculate(input!);
    expect(r.netProfit).toBe(2739n);
    expect(r.breakEvenSellingPrice!.amountMinor).toBe(6842n);
    expect(r.maxPurchasePrice!.amountMinor).toBe(5793n); // default target ROI 30 %
  });

  it('asks for every exchange rate it needs, never assuming one', () => {
    const s = { ...emptyState('CAD'), purchaseAmount: '80', purchaseCurrency: 'USD', sellingAmount: '169.99', sellingCurrency: 'CAD', others: [{ label: 'Broker', amount: '9.95', currency: 'GBP' }] };
    expect(currenciesNeeded(s)).toEqual(['GBP', 'USD']);
    const { input, errors } = toCalcInput(s, MU);
    expect(input).toBeNull();
    expect(errors).toEqual({ 'rate:GBP': 'calc.errors.rateMissing', 'rate:USD': 'calc.errors.rateMissing' });
    const ok = toCalcInput({ ...s, rates: { USD: { rate: '1.3850', source: 'user_supplied', rateDate: null, provider: null }, GBP: { rate: '1.74', source: 'user_supplied', rateDate: null, provider: null } } }, MU);
    expect(ok.errors).toEqual({});
    expect(ok.input!.rates.map((r) => r.from)).toEqual(['GBP', 'USD']);
  });

  it('validates amounts by currency precision and percentages', () => {
    const s = { ...emptyState('USD'), purchaseAmount: '1.005', sellingAmount: '', mkRate: '101', purchaseCurrency: 'USD' };
    const { errors } = toCalcInput(s, MU);
    expect(errors).toMatchObject({ purchaseAmount: 'calc.errors.amount', sellingAmount: 'calc.errors.required', mkRate: 'calc.errors.percent' });
    expect(toCalcInput({ ...emptyState('JPY'), purchaseAmount: '12800.5', sellingAmount: '1' }, MU).errors.purchaseAmount).toBe('calc.errors.amount');
  });
});

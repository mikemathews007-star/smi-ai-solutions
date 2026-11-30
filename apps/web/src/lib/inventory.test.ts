import { describe, expect, it } from 'vitest';
import { ageBucket, parseLines, parsePeriod, periodStart, rateDecision, readLines, roiBps } from './inventory';

const form = (rows: Record<string, string>[]) => (key: string) => rows.map((r) => r[key.slice(5)] ?? '');

describe('purchase lines', () => {
  it('reads parallel arrays and skips blank rows', () => {
    const rows = readLines(form([
      { productId: '', code: '036000291452', name: '', quantity: '2', unitCost: '10.00', condition: 'new', storage: 'B2' },
      { productId: '', code: '', name: '', quantity: '1', unitCost: '', condition: 'new', storage: '' },
      { productId: '', code: '', name: 'Thrift lamp', quantity: '1', unitCost: '4.5', condition: 'used', storage: '' },
    ]));
    expect(rows.map((r) => r.code || r.name)).toEqual(['036000291452', 'Thrift lamp']);
    const { lines, errors } = parseLines(rows);
    expect(errors).toEqual({});
    expect(lines[1]).toMatchObject({ index: 2, productId: null, name: 'Thrift lamp', quantity: 1, unitCost: '4.5', condition: 'used' });
  });

  it('reports errors per row and requires at least one item', () => {
    expect(parseLines([]).errors).toEqual({ 'line.0.unitCost': ['inv.errors.lines'] });
    const { errors } = parseLines([{ productId: '', code: '', name: '', quantity: '0', unitCost: '1,50', condition: 'x', storage: '' }]);
    expect(errors).toEqual({ 'line.0.quantity': ['inv.errors.quantity'], 'line.0.unitCost': ['inv.errors.amount'], 'line.0.name': ['inv.errors.name'] });
  });
});

describe('exchange rates', () => {
  it('never assumes a rate', () => {
    expect(rateDecision('USD', 'USD', '', null)).toEqual({ ok: true, rate: null });
    expect(rateDecision('EUR', 'USD', '1.08', '1.05')).toEqual({ ok: true, rate: '1.08' });
    expect(rateDecision('EUR', 'USD', '', '1.05')).toEqual({ ok: true, rate: null });
    expect(rateDecision('JPY', 'USD', '', null)).toEqual({ ok: false });
  });
});

describe('reports', () => {
  it('periods, ageing and ROI', () => {
    expect(parsePeriod('365')).toBe('365');
    expect(parsePeriod('7')).toBe('90');
    const now = new Date('2026-11-30T00:00:00Z');
    expect(periodStart('30', now)?.toISOString()).toBe('2026-10-31T00:00:00.000Z');
    expect(periodStart('all', now)).toBeNull();
    expect([0, 30, 31, 90, 91, 180, 181].map(ageBucket)).toEqual(['a', 'a', 'b', 'b', 'c', 'c', 'd']);
    expect(roiBps(1036n, 2164n)).toBe(4787); // 47.874 %
    expect(roiBps(-500n, 2000n)).toBe(-2500);
    expect(roiBps(1n, 3n)).toBe(3333);
    expect(roiBps(2n, 3n)).toBe(6667);
    expect(roiBps(5n, 0n)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { TEXT_PAIRS, brandCss, brands, contrastRatio, getBrand } from './index';

describe('brand config', () => {
  it('falls back to the placeholder brand', () => {
    expect(getBrand('does-not-exist').id).toBe('placeholder');
    expect(getBrand(undefined).legalEntity).toBe('SMI Solutions LLC');
  });

  it('computes known contrast ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  for (const brand of Object.values(brands)) {
    for (const scheme of ['light', 'dark'] as const) {
      it.each(TEXT_PAIRS)(`${brand.id}/${scheme}: %s on %s meets WCAG AA`, (fg, bg) => {
        expect(contrastRatio(brand.colors[scheme][fg], brand.colors[scheme][bg])).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('emits CSS variables for both color schemes', () => {
    const css = brandCss(getBrand());
    expect(css).toContain('--brand-primary:#2f5bea;');
    expect(css).toContain('prefers-color-scheme:dark');
  });
});

// Product branding. The final product name, logo and visual identity are deferred
// until the MVP works (decision D2). Everything user-visible that identifies the
// product comes from here, so rebranding is a config change, not a code change:
// add a brand to `brands` and set BRAND_ID.

export type ColorToken =
  | 'background'      // page background
  | 'surface'         // cards, panels
  | 'surface-muted'   // subtle fills, table headers, hover
  | 'border'
  | 'foreground'      // primary text
  | 'muted'           // secondary text
  | 'primary'         // brand accent: primary buttons, links, focus
  | 'primary-hover'
  | 'primary-foreground'
  | 'primary-subtle'  // tinted backgrounds for selected states
  | 'success'
  | 'success-subtle'
  | 'warning'
  | 'warning-subtle'
  | 'danger'
  | 'danger-subtle'
  | 'ring';

export interface BrandConfig {
  id: string;
  /** Product name shown in the UI. Placeholder until branding is decided. */
  productName: string;
  /** Short name for the PWA manifest / small screens. */
  shortName: string;
  /** Legal entity shown in footers and legal text. */
  legalEntity: string;
  tagline: string;
  /** Monogram used until a logo exists. */
  monogram: string;
  colors: { light: Record<ColorToken, string>; dark: Record<ColorToken, string> };
}

const placeholder: BrandConfig = {
  id: 'placeholder',
  productName: 'Arbitrage Platform',
  shortName: 'Arbitrage',
  legalEntity: 'SMI Solutions LLC',
  tagline: 'Retail arbitrage intelligence for resellers',
  monogram: 'AP',
  colors: {
    light: {
      background: '#f6f7f9',
      surface: '#ffffff',
      'surface-muted': '#f0f2f5',
      border: '#dfe3e8',
      foreground: '#111827',
      muted: '#5b6472',
      primary: '#2f5bea',
      'primary-hover': '#2448c4',
      'primary-foreground': '#ffffff',
      'primary-subtle': '#eaf0ff',
      success: '#11795a',
      'success-subtle': '#e6f6ef',
      warning: '#8a5a00',
      'warning-subtle': '#fff5db',
      danger: '#c0262d',
      'danger-subtle': '#fdecec',
      ring: '#2f5bea',
    },
    dark: {
      background: '#0d1117',
      surface: '#151b23',
      'surface-muted': '#1c2430',
      border: '#2a3442',
      foreground: '#e8ecf1',
      muted: '#9aa5b4',
      primary: '#7d9bff',
      'primary-hover': '#9bb2ff',
      'primary-foreground': '#0d1117',
      'primary-subtle': '#1b2645',
      success: '#4cc79a',
      'success-subtle': '#0f2a20',
      warning: '#e3b341',
      'warning-subtle': '#2b2210',
      danger: '#ff7b80',
      'danger-subtle': '#341518',
      ring: '#7d9bff',
    },
  },
};

export const brands: Record<string, BrandConfig> = { [placeholder.id]: placeholder };

export function getBrand(id: string | undefined = process.env.BRAND_ID): BrandConfig {
  return (id && brands[id]) || placeholder;
}

/** CSS custom properties for the brand, light by default and dark via prefers-color-scheme. */
export function brandCss(brand: BrandConfig): string {
  const vars = (c: Record<ColorToken, string>) =>
    Object.entries(c)
      .map(([k, v]) => `--brand-${k}:${v};`)
      .join('');
  return `:root{${vars(brand.colors.light)}color-scheme:light;}` +
    `@media (prefers-color-scheme:dark){:root{${vars(brand.colors.dark)}color-scheme:dark;}}`;
}

// ---------------------------------------------------------------------------
// WCAG contrast helpers (used by tests to keep every brand accessible)
// ---------------------------------------------------------------------------
function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`expected #rrggbb, got ${hex}`);
  const n = parseInt(m[1]!, 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Text/background pairs the UI actually uses; each must meet WCAG AA (4.5:1). */
export const TEXT_PAIRS: Array<[ColorToken, ColorToken]> = [
  ['foreground', 'background'],
  ['foreground', 'surface'],
  ['muted', 'surface'],
  ['muted', 'background'],
  ['primary', 'surface'],
  ['primary-foreground', 'primary'],
  ['primary-foreground', 'primary-hover'],
  ['primary', 'primary-subtle'],
  ['success', 'success-subtle'],
  ['warning', 'warning-subtle'],
  ['danger', 'danger-subtle'],
  ['danger', 'surface'],
];

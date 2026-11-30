/**
 * Billing mode — chosen by configuration, never by code defaults that charge money.
 *
 *   disabled     (default) plans and proposed prices are shown; nothing can be bought.
 *   simulated    development/testing only: plan changes are applied locally, no money moves,
 *                every record is labelled "simulated". Refused when NODE_ENV=production
 *                unless explicitly allowed for a staging environment.
 *   stripe_test  Stripe test mode (sk_test_ keys): real Stripe API flows, test cards, no money.
 *   stripe_live  live charges. Requires ALL of: BILLING_MODE=stripe_live, an sk_live_ key,
 *                BILLING_LIVE_APPROVED=yes (the owner's explicit approval) and, per price,
 *                approved_at set in the plan catalogue.
 */
export type BillingMode = 'disabled' | 'simulated' | 'stripe_test' | 'stripe_live';

export interface BillingEnv {
  BILLING_MODE?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  BILLING_LIVE_APPROVED?: string;
  BILLING_ALLOW_SIMULATED_IN_PRODUCTION?: string;
  NODE_ENV?: string;
}

export type ModeResult = { mode: BillingMode; problems: string[] };

export function resolveBillingMode(env: BillingEnv): ModeResult {
  const wanted = (env.BILLING_MODE ?? 'disabled').trim();
  const problems: string[] = [];
  const key = env.STRIPE_SECRET_KEY ?? '';
  switch (wanted) {
    case 'disabled':
      return { mode: 'disabled', problems };
    case 'simulated':
      if (env.NODE_ENV === 'production' && env.BILLING_ALLOW_SIMULATED_IN_PRODUCTION !== 'yes') {
        problems.push('simulated billing is refused in production');
        return { mode: 'disabled', problems };
      }
      return { mode: 'simulated', problems };
    case 'stripe_test':
      if (!/^sk_test_|^rk_test_/.test(key)) problems.push('stripe_test needs a test-mode secret key (sk_test_…)');
      if (!env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_')) problems.push('a webhook signing secret (whsec_…) is required');
      return { mode: problems.length ? 'disabled' : 'stripe_test', problems };
    case 'stripe_live':
      if (!/^sk_live_|^rk_live_/.test(key)) problems.push('stripe_live needs a live secret key (sk_live_…)');
      if (!env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_')) problems.push('a webhook signing secret (whsec_…) is required');
      if (env.BILLING_LIVE_APPROVED !== 'yes') problems.push('live billing has not been approved (BILLING_LIVE_APPROVED=yes)');
      return { mode: problems.length ? 'disabled' : 'stripe_live', problems };
    default:
      problems.push(`unknown BILLING_MODE "${wanted}"`);
      return { mode: 'disabled', problems };
  }
}

/** Whether a price may be sold in this mode. Live mode only sells approved prices with a Stripe price id. */
export function priceSellable(mode: BillingMode, price: { approvedAt: Date | null; stripePriceId: string | null }): boolean {
  if (mode === 'simulated') return true;
  if (mode === 'stripe_test') return Boolean(price.stripePriceId);
  if (mode === 'stripe_live') return Boolean(price.stripePriceId && price.approvedAt);
  return false;
}

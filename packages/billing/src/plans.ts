/**
 * Plans, entitlements and plan changes — pure functions over DATA loaded from
 * the database (plans / plan_prices). No price, currency or limit value lives
 * in code: only the *names* of the limits and features the product enforces.
 */

/** Limits the product knows how to count and enforce. Values come from plan data. */
export const LIMIT_KEYS = ['members', 'active_lots', 'watchlist_items', 'saved_calculations', 'market_refreshes_per_day'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];

/** Features the product can switch on or off per plan. */
export const FEATURE_KEYS = ['community_sharing', 'advanced_reports'] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];

export interface Entitlements {
  /** null = unlimited. A key missing from the plan data means 0 (not included). */
  limits: Record<LimitKey, number | null>;
  features: Record<FeatureKey, boolean>;
}

/** Parses plan entitlements; anything missing or malformed is closed (0 / false), never open. */
export function parseEntitlements(json: unknown): Entitlements {
  const obj = (json && typeof json === 'object' ? json : {}) as { limits?: Record<string, unknown>; features?: Record<string, unknown> };
  const limits = {} as Entitlements['limits'];
  for (const k of LIMIT_KEYS) {
    const v = obj.limits?.[k];
    limits[k] = v === null ? null : typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
  }
  const features = {} as Entitlements['features'];
  for (const k of FEATURE_KEYS) features[k] = obj.features?.[k] === true;
  return { limits, features };
}

export type Interval = 'month' | 'year';

export interface Price {
  id: string;
  currency: string;
  interval: Interval;
  amountMinor: bigint;
  stripePriceId: string | null;
  /** null = pricing hypothesis, not approved for sale. */
  approvedAt: Date | null;
}

export interface Plan {
  code: string;
  name: string;
  description: string | null;
  sortOrder: number;
  trialDays: number;
  isDefault: boolean;
  entitlements: Entitlements;
  prices: Price[];
}

/**
 * Picks the price to show/sell: the first preferred currency that has a price
 * for the interval; otherwise the plan's available currencies in a stable order.
 * Never converts: a currency without a configured price simply has none.
 */
export function selectPrice(plan: Plan, interval: Interval, preferred: string[]): { price: Price; exactCurrency: boolean } | null {
  const forInterval = plan.prices.filter((p) => p.interval === interval);
  for (const cur of preferred) {
    const hit = forInterval.find((p) => p.currency === cur);
    if (hit) return { price: hit, exactCurrency: true };
  }
  const fallback = [...forInterval].sort((a, b) => a.currency.localeCompare(b.currency))[0];
  return fallback ? { price: fallback, exactCurrency: false } : null;
}

export type ChangeKind = 'upgrade' | 'downgrade' | 'same';

/** Plans are ordered by their configured sort order (data), not by price constants. */
export function changeKind(current: Plan, target: Plan): ChangeKind {
  if (current.code === target.code) return 'same';
  return target.sortOrder > current.sortOrder ? 'upgrade' : 'downgrade';
}

export type Usage = Partial<Record<LimitKey, number>>;

export interface Violation {
  key: LimitKey;
  used: number;
  limit: number;
}

/** What must be reduced before moving to `target` (a downgrade never deletes data). */
export function downgradeViolations(usage: Usage, target: Entitlements): Violation[] {
  const out: Violation[] = [];
  for (const key of LIMIT_KEYS) {
    const limit = target.limits[key];
    const used = usage[key];
    if (limit !== null && used !== undefined && used > limit) out.push({ key, used, limit });
  }
  return out;
}

/** A business may use a trial once, only on a plan that offers one. */
export function trialEligible(plan: Plan, trialAlreadyUsed: boolean): boolean {
  return plan.trialDays > 0 && !trialAlreadyUsed && !plan.isDefault;
}

export type SubscriptionStatus = 'incomplete' | 'incomplete_expired' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'unpaid' | 'paused';

/** Statuses that keep paid access (mirrors app.effective_plan in the database). */
export function hasPaidAccess(status: SubscriptionStatus): boolean {
  return status === 'trialing' || status === 'active' || status === 'past_due';
}

export interface SubscriptionView {
  planCode: string;
  status: SubscriptionStatus;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  pendingPlanCode: string | null;
  pendingChangeAt: Date | null;
}

export type DisplayState =
  | { kind: 'free' }
  | { kind: 'trialing'; endsAt: Date | null }
  | { kind: 'active'; renewsAt: Date | null }
  | { kind: 'canceling'; endsAt: Date | null }
  | { kind: 'past_due' }
  | { kind: 'inactive'; status: SubscriptionStatus };

export function displayState(sub: SubscriptionView | null): DisplayState {
  if (!sub) return { kind: 'free' };
  if (!hasPaidAccess(sub.status)) return { kind: 'inactive', status: sub.status };
  if (sub.status === 'past_due') return { kind: 'past_due' };
  if (sub.cancelAtPeriodEnd) return { kind: 'canceling', endsAt: sub.trialEndsAt && sub.status === 'trialing' ? sub.trialEndsAt : sub.currentPeriodEnd };
  if (sub.status === 'trialing') return { kind: 'trialing', endsAt: sub.trialEndsAt };
  return { kind: 'active', renewsAt: sub.currentPeriodEnd };
}

export function addInterval(from: Date, interval: Interval): Date {
  const d = new Date(from.getTime());
  if (interval === 'year') d.setUTCFullYear(d.getUTCFullYear() + 1);
  else {
    const day = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + 1);
    // 31 Jan + 1 month → last day of February, not 3 March.
    if (d.getUTCDate() < day) d.setUTCDate(0);
  }
  return d;
}

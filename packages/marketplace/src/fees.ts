// Fee estimates from the business's own fee settings (user-entered rates).
// Marketplaces publish category- and account-specific fee tables that change;
// no general fee-quote API was found for eBay, so the platform never invents
// rates. Actual fees come from the user's real sales.

export interface FeeProfile {
  currency: string;
  finalValueFeeBps: number;     // e.g. 1325 = 13.25 %
  perOrderFeeMinor: bigint;
  promotedListingBps: number;   // optional ad rate on the sale price
  otherFeeBps: number;
  feeAppliesToShipping: boolean;
}

export interface FeeEstimate {
  kind: 'estimate';
  basis: 'user_fee_settings';
  currency: string;
  finalValueFeeMinor: bigint;
  perOrderFeeMinor: bigint;
  promotedMinor: bigint;
  otherMinor: bigint;
  totalMinor: bigint;
}

/** Basis points of an amount, rounded half up. */
export function bps(amountMinor: bigint, basisPoints: number): bigint {
  return (amountMinor * BigInt(basisPoints) + 5000n) / 10000n;
}

export function estimateFees(profile: FeeProfile, salePriceMinor: bigint, shippingChargedMinor: bigint): FeeEstimate {
  if (salePriceMinor < 0n || shippingChargedMinor < 0n) throw new Error('amounts must be non-negative');
  const feeBase = salePriceMinor + (profile.feeAppliesToShipping ? shippingChargedMinor : 0n);
  const finalValueFeeMinor = bps(feeBase, profile.finalValueFeeBps);
  const promotedMinor = bps(salePriceMinor, profile.promotedListingBps);
  const otherMinor = bps(feeBase, profile.otherFeeBps);
  return {
    kind: 'estimate',
    basis: 'user_fee_settings',
    currency: profile.currency,
    finalValueFeeMinor,
    perOrderFeeMinor: profile.perOrderFeeMinor,
    promotedMinor,
    otherMinor,
    totalMinor: finalValueFeeMinor + profile.perOrderFeeMinor + promotedMinor + otherMinor,
  };
}

/** Effective fee rate of actual sales (fees ÷ gross), in basis points. */
export function actualFeeRateBps(sales: Array<{ grossMinor: bigint; feesMinor: bigint }>): number | null {
  const gross = sales.reduce((a, s) => a + s.grossMinor, 0n);
  const fees = sales.reduce((a, s) => a + s.feesMinor, 0n);
  return gross > 0n ? Number((fees * 10000n + gross / 2n) / gross) : null;
}

/**
 * Verification status of a sourcing price.
 *
 * Status comes only from recorded evidence:
 *  - a licensed feed received under an approved integration authorization;
 *  - confirmations and disputes from other businesses (a confirmation must include their own observation);
 *  - sold-out reports;
 *  - age.
 * Nothing here is inferred or invented.
 */

/** Where the buy price came from. */
export type PriceSource =
  /** A price row from an approved licensed feed / partner integration. */
  | 'authorized_feed'
  /** Recorded by the viewer's own business (manual entry, scan, receipt). */
  | 'your_team'
  /** A discovery another business shared with the community. */
  | 'community';

/** The three labels users see on every figure. */
export type Provenance = 'verified' | 'user_submitted' | 'estimate';

export type VerificationStatus = 'verified' | 'corroborated' | 'unverified' | 'disputed' | 'expired';

export interface PriceEvidence {
  source: PriceSource;
  observedAt: Date;
  /** Discoveries carry an expiry; plain observations do not. */
  expiresAt?: Date | null;
  confirms?: number;
  disputes?: number;
  soldOut?: number;
  /** An approved licensed-feed price within tolerance confirms this price (see app.discovery_evidence). */
  authorizedMatch?: boolean;
  /** Discovery withdrawn by its submitter. */
  withdrawn?: boolean;
}

/** Prices older than this are never ranked, whatever their source. */
export const MAX_RANKABLE_AGE_DAYS = 14;
/** Two independent sold-out reports expire a discovery. */
export const SOLD_OUT_EXPIRY_REPORTS = 2;

const DAY = 86_400_000;

export function ageDays(observedAt: Date, now: Date): number {
  return Math.max(0, (now.getTime() - observedAt.getTime()) / DAY);
}

export function verificationStatus(e: PriceEvidence, now: Date): VerificationStatus {
  if (e.withdrawn) return 'expired';
  if (e.expiresAt && now.getTime() > e.expiresAt.getTime()) return 'expired';
  if ((e.soldOut ?? 0) >= SOLD_OUT_EXPIRY_REPORTS) return 'expired';
  if (ageDays(e.observedAt, now) > MAX_RANKABLE_AGE_DAYS) return 'expired';
  if (e.source === 'authorized_feed' || e.authorizedMatch) return 'verified';
  const confirms = e.confirms ?? 0;
  const disputes = e.disputes ?? 0;
  if (disputes >= 1 && disputes > confirms) return 'disputed';
  if (confirms >= 1) return 'corroborated';
  return 'unverified';
}

/** Provenance label of the buy price itself. Resale prices and profit are always 'estimate'. */
export function priceProvenance(e: PriceEvidence): Provenance {
  return e.source === 'authorized_feed' || e.authorizedMatch ? 'verified' : 'user_submitted';
}

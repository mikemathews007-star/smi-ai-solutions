import type { VerificationStatus } from '@platform/sourcing';
import { Badge, type Tone } from '@/components/ui/badge';
import type { Messages } from '@/lib/i18n';

export const STATUS_TONE: Record<VerificationStatus, Tone> = {
  verified: 'success',
  corroborated: 'primary',
  unverified: 'neutral',
  disputed: 'danger',
  expired: 'warning',
};

export function StatusBadge({ status, m }: { status: VerificationStatus; m: Messages }) {
  return <Badge tone={STATUS_TONE[status]}>{m.intel.statuses[status]}</Badge>;
}

/** The three labels every figure carries: Verified, User-submitted, Estimate. */
export function ProvenanceBadge({ kind, m }: { kind: 'verified' | 'user_submitted' | 'estimate'; m: Messages }) {
  const tone: Tone = kind === 'verified' ? 'success' : kind === 'estimate' ? 'warning' : 'neutral';
  return <Badge tone={tone} className="whitespace-nowrap">{m.intel.provenance[kind]}</Badge>;
}

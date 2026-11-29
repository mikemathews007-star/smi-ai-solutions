import type { Messages } from '@/lib/i18n';

// Notices are passed in URLs as fixed keys only — never as free text — so a
// crafted link cannot inject arbitrary messages into the page.
const NOTICES = {
  'signed-out': { tone: 'success', pick: (m: Messages) => m.auth.signedOut },
  'link-invalid': { tone: 'danger', pick: (m: Messages) => m.auth.linkInvalid },
  'password-updated': { tone: 'success', pick: (m: Messages) => m.auth.passwordUpdated },
  'business-created': { tone: 'success', pick: (m: Messages) => m.businesses.created },
  'price-recorded': { tone: 'success', pick: (m: Messages) => m.sourcing.priceRecorded },
  'store-added': { tone: 'success', pick: (m: Messages) => m.sourcing.storeAdded },
} as const;

export type NoticeKey = keyof typeof NOTICES;

export function resolveNotice(value: unknown, m: Messages): { tone: 'success' | 'danger'; text: string } | null {
  if (typeof value !== 'string' || !(value in NOTICES)) return null;
  const n = NOTICES[value as NoticeKey];
  return { tone: n.tone, text: n.pick(m) };
}

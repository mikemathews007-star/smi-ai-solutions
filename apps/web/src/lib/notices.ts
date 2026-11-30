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
  'market-refreshed': { tone: 'success', pick: (m: Messages) => m.market.refreshed },
  'market-fresh': { tone: 'success', pick: (m: Messages) => m.market.fresh },
  'market-quota': { tone: 'danger', pick: (m: Messages) => m.market.quotaExceeded },
  'market-unavailable': { tone: 'danger', pick: (m: Messages) => m.market.notConfigured },
  'market-no-barcode': { tone: 'danger', pick: (m: Messages) => m.market.noBarcode },
  'market-failed': { tone: 'danger', pick: (m: Messages) => m.market.fetchFailed },
  'sale-recorded': { tone: 'success', pick: (m: Messages) => m.market.saleRecorded },
  'fees-saved': { tone: 'success', pick: (m: Messages) => m.market.feesSaved },
  'discovery-submitted': { tone: 'success', pick: (m: Messages) => m.intel.submitted },
  'discovery-reported': { tone: 'success', pick: (m: Messages) => m.intel.reported },
  'discovery-withdrawn': { tone: 'success', pick: (m: Messages) => m.intel.withdrawn },
  'report-duplicate': { tone: 'danger', pick: (m: Messages) => m.intel.alreadyReported },
  'report-failed': { tone: 'danger', pick: (m: Messages) => m.intel.reportFailed },
  'category-set': { tone: 'success', pick: (m: Messages) => m.intel.categorySet },
  'watch-removed': { tone: 'success', pick: (m: Messages) => m.watch.removed },
  'watchlist-deleted': { tone: 'success', pick: (m: Messages) => m.watch.listDeleted },
  'calc-deleted': { tone: 'success', pick: (m: Messages) => m.calc.deleted },
} as const;

export type NoticeKey = keyof typeof NOTICES;

export function resolveNotice(value: unknown, m: Messages): { tone: 'success' | 'danger'; text: string } | null {
  if (typeof value !== 'string' || !(value in NOTICES)) return null;
  const n = NOTICES[value as NoticeKey];
  return { tone: n.tone, text: n.pick(m) };
}

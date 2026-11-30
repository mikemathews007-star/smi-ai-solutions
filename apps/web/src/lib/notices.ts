import type { Messages } from '@/lib/i18n';

// Notices are passed in URLs as fixed keys only — never as free text — so a
// crafted link cannot inject arbitrary messages into the page.
const NOTICES = {
  'account-deleted': { tone: 'success', pick: (m: Messages) => m.account.deleted },
  'rate-limited': { tone: 'danger', pick: (m: Messages) => m.common.rateLimited },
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
  'purchase-recorded': { tone: 'success', pick: (m: Messages) => m.inv.saved },
  'lot-archived': { tone: 'success', pick: (m: Messages) => m.inv.archived },
  'lot-restored': { tone: 'success', pick: (m: Messages) => m.inv.restored },
  'sale-saved': { tone: 'success', pick: (m: Messages) => m.salesMod.saved },
  'sale-deleted': { tone: 'success', pick: (m: Messages) => m.salesMod.deleted },
  'invite-revoked': { tone: 'success', pick: (m: Messages) => m.team.revoked },
  'role-saved': { tone: 'success', pick: (m: Messages) => m.team.roleSaved },
  'member-removed': { tone: 'success', pick: (m: Messages) => m.team.removed },
  'team-owner-only': { tone: 'danger', pick: (m: Messages) => m.team.ownerOnly },
  'team-last-owner': { tone: 'danger', pick: (m: Messages) => m.team.lastOwner },
  'team-failed': { tone: 'danger', pick: (m: Messages) => m.team.failed },
  'invite-accepted': { tone: 'success', pick: (m: Messages) => m.team.accepted },
  'invite-declined': { tone: 'success', pick: (m: Messages) => m.team.declined },
  'invite-limit': { tone: 'danger', pick: (m: Messages) => m.billing.inviteLimit },
  'invite-unavailable': { tone: 'danger', pick: (m: Messages) => m.team.unavailable },
  'billing-changed': { tone: 'success', pick: (m: Messages) => m.billing.changed },
  'billing-trial': { tone: 'success', pick: (m: Messages) => m.billing.trialStarted },
  'billing-scheduled': { tone: 'success', pick: (m: Messages) => m.billing.scheduled },
  'billing-canceled': { tone: 'success', pick: (m: Messages) => m.billing.canceled },
  'billing-resumed': { tone: 'success', pick: (m: Messages) => m.billing.resumed },
  'billing-advanced': { tone: 'success', pick: (m: Messages) => m.billing.advanced },
  'billing-unavailable': { tone: 'danger', pick: (m: Messages) => m.billing.unavailable },
  'billing-not-sellable': { tone: 'danger', pick: (m: Messages) => m.billing.notSellable },
  'billing-too-much': { tone: 'danger', pick: (m: Messages) => m.billing.failed },
  'billing-failed': { tone: 'danger', pick: (m: Messages) => m.billing.failed },
  'billing-checkout-canceled': { tone: 'danger', pick: (m: Messages) => m.billing.checkoutCanceled },
  'billing-checkout-done': { tone: 'success', pick: (m: Messages) => m.billing.checkoutDone },
  'calc-deleted': { tone: 'success', pick: (m: Messages) => m.calc.deleted },
} as const;

export type NoticeKey = keyof typeof NOTICES;

export function resolveNotice(value: unknown, m: Messages): { tone: 'success' | 'danger'; text: string } | null {
  if (typeof value !== 'string' || !(value in NOTICES)) return null;
  const n = NOTICES[value as NoticeKey];
  return { tone: n.tone, text: n.pick(m) };
}

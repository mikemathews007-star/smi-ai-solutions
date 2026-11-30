# Global Sourcing Intelligence

Status: **implemented and tested.**
- Migration `0013`: 8 DB tests.
- `packages/sourcing` (verification and ranking): 11 tests.
- Web: opportunities feed, discoveries, watchlists, notifications and sourcing assumptions. 9 E2E tests across phone, small phone and desktop; the full suite (126 E2E tests) passes.

## 1. What it does
| Requirement | Where |
|---|---|
| Country, retailer, category, marketplace, profit, ROI filters | **Sourcing → Opportunities** filter panel (GET parameters, shareable). Also filters by price source, verification status and location. |
| Price-drop alerts | Database trigger on every new price → `price_alerts` → in-app `notifications` (bell with an unread count) |
| Product watchlists | **Watchlists** page plus **Watch this product** on each product page (optional target price, optional community alerts) |
| Sourcing opportunity submissions / user-submitted discoveries | **Submit as discovery** next to any price your team recorded. Visibility is either *only my business* or *community*. |
| Verification status | Verified · Corroborated · Unverified · Disputed · Expired (§3) |
| Data-source timestamps | Every price shows when it was observed; feeds show their provider; resale estimates show their basis and sample size |
| Location-specific information | Store name, store number, city, state/province and postal code, plus the shelf count seen. Filter by postal code, city or region. |
| Deal ranking from evidence | §4 |

## 2. Three labels on every figure
| Label | Meaning |
|---|---|
| **Verified** | Received from a licensed feed under an *approved* `integration_authorizations` row, or a person's price that such a feed matched (within 2 % and 48 hours) |
| **User-submitted** | Recorded by a person: your team, or another business's community discovery |
| **Estimate** | Every resale price, profit, ROI and score. The resale basis is always shown. |

Nothing is invented:
- **No resale data:** an opportunity without a resale estimate is listed under **Needs more evidence**, never ranked.
- **No settings:** missing fee settings or sourcing assumptions are never defaulted to zero. The opportunity waits until the business saves them.
- **No exchange rate:** a missing rate is never assumed; the opportunity says which rate is needed.
- **Inventory:** live inventory stays "Unavailable" unless an authorized source provides it. Shelf counts are labelled as observations.

## 3. Verification status (`packages/sourcing/src/verification.ts`)
Checked in this order:
1. **Expired:** withdrawn, past `expires_at`, two or more sold-out reports, or observed more than 14 days ago.
2. **Verified:** from a licensed feed, or an authorized feed match. `app.discovery_evidence` checks this, and only counts approved authorizations.
3. **Disputed:** at least one dispute and more disputes than confirmations.
4. **Corroborated:** at least one confirmation.
5. **Unverified:** everything else.

Reporting rules are enforced in the database:
- Only other businesses can report.
- Each business can report once per discovery.
- Only active community discoveries can be reported.
- A **confirmation must cite the reporter's own observation** of the same product at the same retailer and country within 7 days.

## 4. Ranking (`packages/sourcing/src/ranking.ts`)
```
estimated net profit = profit engine (packages/profit, identical to the calculator)
                       resale estimate − buy price − sales tax − marketplace fees − shipping − packaging
confidence           = buy evidence × recency × resale basis × demand
score                = net profit × confidence        (losses are NOT discounted)
order                = score ↓, confidence ↓, fresher ↓, id
```
| Factor | Values |
|---|---|
| Buy evidence | verified 1.0 · corroborated 0.9 · unverified 0.7 · disputed 0.3 |
| Recency | ≤ 1 day 1.0 · ≤ 3 days 0.9 · ≤ 7 days 0.75 · ≤ 14 days 0.5 · older: not ranked |
| Resale basis | your sales median (≥ 3) 1.0 · authorized completed sales median (≥ 3) 0.95 · active asking prices, lower quartile of fixed-price totals (≥ 5 listings, snapshot ≤ 7 days) 0.7 · submitter's estimate 0.5 |
| Demand | authorized sell-through ≥ 50 % 1.0 · ≥ 20 % 0.9 · ≥ 5 % 0.75 · lower 0.6 · **unknown 0.8** (not assumed good) |

**How it is shown and filtered:**
- **Why this rank:** each opportunity lists every factor.
- **Profit and ROI filters** apply only to ranked opportunities. An opportunity without evidence never passes a profit filter.

**Inputs per business:**
- **Fee settings** for the target marketplace (`business_fee_profiles`): the rate is the final value + promoted + other fee percentages, plus the per-order fee.
- **Sourcing assumptions** (`business_sourcing_defaults`): shipping per item, packaging, sales tax paid when buying, and the maximum price age.
- **Exchange rates** from `fx_rates`. They must be stored; nothing is assumed.

**Not included:** currency-conversion fees. The page says so and points to the calculator for a full estimate.

## 5. Discoveries and privacy
- **Evidence is copied, not typed:** a discovery is created from one of the business's own `user_submitted` or `receipt` observations. A trigger copies the price, stock, time and store into the discovery, and the evidence cannot be edited afterwards.
- **Submitter estimate:** the submitter may add a resale estimate. It is labelled "Submitter's estimate" and is used only when no market data exists.
- **Anonymity:**
  - Column privileges hide `business_id` and `submitted_by` from all clients; `app.discovery_is_mine(id)` answers ownership instead.
  - The underlying price observation stays private (RLS).
- **Validity:** a discovery is valid for 7 days after observation by default, and at most 30.
- **Withdrawal:** withdrawing hides a discovery from other businesses.

## 6. Watchlists and alerts
`price_alerts` is filled by triggers:
- **Below target:** a new observation at or below the item's target price, in the target's currency.
- **Price drop:** lower than the previous observation of the same product, retailer, country and currency. "Previous" orders by observation time, then entry order.
- **Community discovery:** a new community discovery of a watched product, for items with *include community* switched on. Never for the submitting business.

Visibility rules:
- A business only hears about observations it is allowed to see: its own, or licensed feeds.
- Each alert creates a notification for the person who created the watch, while they are still an active member.

## 7. Scaling nationally and internationally
- **Bounded queries:**
  - Each source (licensed feed, your team, community) is queried separately, capped at 150 rows, latest per product × retailer × store, and limited to the business's maximum price age.
  - The UI says when results were truncated.
- **Indexes for every filter:**
  - `product_prices (retailer_id, country_code, observed_at)`, plus partial indexes for feeds and per-business country.
  - `discoveries (country_code, observed_at) where community and active`.
  - Category, retailer and product indexes.
- **Batched evidence:** resale evidence is loaded in three batched queries per page (your sales, authorized sold data, latest listing snapshot), not per product. `fixed_total_p25_minor` and `fixed_total_count` are stored on each market snapshot, so the feed never re-reads raw listings.
- **Currencies and countries:**
  - Money is integer minor units per ISO 4217 (JPY 0 decimals, etc.).
  - Profit is computed in the business's reporting currency with stored rates.
  - Countries come from `retailer_markets`.
  - Categories are a platform taxonomy: slugs translated by the UI.
- **Pure ranking:** ranking runs per viewer, because profit depends on each business's fees, assumptions and currency. The scoring is pure and stateless, so it can move to a background job writing per-business snapshots once volume needs it.
- **Next steps at scale:**
  - Materialize per-business opportunity snapshots after each feed import.
  - Partition `product_prices` by month.
  - Send email and push notification channels through the existing `notification_preferences`.

## 8. Limitations
- **Data sources:** no licensed Home Depot feed is connected yet, so "Verified" prices appear only once an approved feed is imported. Until then prices come from people, labelled User-submitted.
- **Demand:** sell-through needs eBay's limited-release sold data (Marketplace Insights). Without it, demand is "unknown" (×0.8).
- **Category moderation:** a product's category is first-writer-wins until moderation exists.
- **Notifications:** in-app only for now.

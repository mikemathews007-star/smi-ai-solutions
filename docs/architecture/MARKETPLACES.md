# Marketplace Intelligence

Status: **implemented and tested.**
- `packages/marketplace`: 25 tests
- migration `0011`: 5 DB tests
- Market UI: 12 E2E tests across phone, small phone and desktop

First integration: **eBay** (13 country sites modelled; `EBAY_US` active).

## 1. Four kinds of price, never mixed

| # | Kind | What it is | Where it comes from | Stored in |
|---|---|---|---|---|
| 1 | **Active asking price** | What sellers ask *now*. Not a sale. | eBay Browse API | `marketplace_listings`, plus snapshots in `marketplace_listing_stats` (`basis = 'active_listings'`) |
| 2 | **Completed sale price** | What items actually sold for | **Only** an authorized source: eBay Marketplace Insights (limited release, not approved), or a sale the user reports | `marketplace_sales_observations` with `observation_kind` |
| 3 | **Estimated resale price** | *Our calculation*, with method, sample size, confidence and caveats | Computed on read from 1, 2 and 4. Never stored as an observation. | — |
| 4 | **Actual user sale** | The business's own sales | Manual entry now; eBay Fulfillment/Finances sync planned | `sales`, `sale_lines` |

**How the separation is kept:**
- **In code:** each kind is a distinct type (`kind: 'active_asking' | 'completed_sale' | 'estimated_resale' | 'user_actual_sale'`).
- **In the UI:** each has its own labelled panel (`data-price-kind`) with an explanation of what it is and isn't.
- **In the database:** each lives in different tables with provenance columns.

## 2. eBay APIs — what was verified (2026-11-29)

**How this was checked:**
- developer.ebay.com and api.ebay.com are blocked by this session's network policy.
- Field names were therefore confirmed from TypeScript types generated from **eBay's published OpenAPI specifications**. They ship in the `ebay-api` npm package (`buy_browse_v1_oas3`, `buy_marketplace_insights_v1_beta_oas3`, `sell_fulfillment_v1_oas3`, `sell_finances_v1_oas3`).
- Access rules and limits come from eBay's documentation pages and developer forums found by search (§9).

| API | Use here | Facts that shaped the design |
|---|---|---|
| **Browse API** `GET /buy/browse/v1/item_summary/search` | Active listings, condition, shipping, sellers, demand hints | See details below |
| Browse `getItem` | (not called yet) | `estimatedAvailabilities[].estimatedSoldQuantity` exists. A developer report shows it can be threshold-based or approximate, so it would be labelled as an estimate. Calling it per listing would spend the quota. |
| **Marketplace Insights API** `GET /buy/marketplace_insights/v1_beta/item_sales/search` | Completed sales | See details below |
| **Sell Fulfillment API** (orders) | The user's actual sales | `pricingSummary` {`priceSubtotal`, `deliveryCost`, `tax`, `total`} and `totalMarketplaceFee`. Needs the **seller's OAuth consent**. |
| **Sell Finances API** (transactions) | Actual fees | `totalFeeAmount` and `orderLineItems[].marketplaceFees[]` {`feeType`, `amount`}. Needs seller OAuth. |
| Fee quotes | — | **No general fee-quote endpoint found.** Fees are estimated from the user's own fee settings and reconciled with actual fees from real sales. |

**Browse API details:**
- **Query:** `q`, `gtin`, `epid`, `category_ids`, `filter`, `sort`, `limit`, `offset`, `fieldgroups`, `aspect_filter`.
- **Headers:** `X-EBAY-C-MARKETPLACE-ID`, and `X-EBAY-C-ENDUSERCTX` (with `contextualLocation` for location-based shipping).
- **`ItemSummary` fields:** `itemId`, `title`, `price` {`value`, `currency`}, `condition`, `conditionId`, `buyingOptions`, `bidCount`, `watchCount`, `shippingOptions[]` {`shippingCost`, `shippingCostType`}, `seller` {`username`, `feedbackScore`, `feedbackPercentage`, `sellerAccountType`}, `epid`, `itemLocation`, `itemWebUrl`, `categories`.
- **Paging:** `total` gives the full count of matching listings.
- **Default limit: 5,000 calls/day per application.** Higher limits need eBay's Application Growth Check.
- **Barcode search:** eBay's docs disagree on whether `gtin` accepts only UPC or also EAN and ISBN. The app sends the product's stored barcode.

**Marketplace Insights details:**
- **Access:** **limited release, approved developers only** (eBay business-unit approval; one developer reported a scope rejection).
- **Window:** up to **90 days**.
- **Required:** at least one `category_ids`.
- **Fields:** each `ItemSales` row gives `lastSoldPrice`, `lastSoldDate` and `totalSoldQuantity` **per listing**. That is not a list of every transaction, so rows are stored as `observation_kind = 'listing_last_sale'`.

**Other eBay requirements:**
- **Account deletion:** production keysets require subscribing to eBay's Marketplace Account Deletion notifications. An endpoint must be built before going live.
- **API License Agreement:** limits storage and display of eBay data. Listings are cached with `expires_at` (6 h) and seller usernames are stored only as keyed hashes. Retention must be confirmed against the agreement before launch.
- **Finding API retired:** its `findCompletedItems` call was decommissioned in Feb 2025. Sold prices **cannot** be taken from Browse or any public API.

## 3. Architecture

```
packages/marketplace
  types.ts         MarketplaceAdapter contract, price kinds, capabilities
  ebay/token.ts    OAuth client-credentials token (cached; Basic auth; scopes)
  ebay/parse.ts    spec-field parsing (Zod) → ListingObservation / SoldObservation
  ebay/adapter.ts  EbayAdapter: searchActive (Browse), searchSold (Insights, gated), capabilities()
  ebay/seller-sales.ts  Fulfillment + Finances → actual sales (for the planned account sync)
  analytics.ts     summarizeActive, competition, demandIndicators, estimateResale, summarizeSold
  fees.ts          estimateFees (from user fee settings), actualFeeRateBps
  conditions.ts    eBay conditionId → condition group (id and label kept)
  store.ts         PgFeedSink-style writer as `marketplace_writer`; per-business call logging
  planned.ts       Amazon, Walmart Marketplace, others — researched access status
```

**Shared infrastructure:** HTTP is the resilient client from `@platform/retail`. It provides rate limiting (a 5,000/day token bucket with burst), retries with `Retry-After`, a circuit breaker, timeouts, GET caching (15 min) and per-request logging with secrets stripped.

**Request flow:** *Refresh eBay listings* on a product's Market page does the following:
1. Requires `sourcing.write`, a barcode on the product, and configured credentials.
2. **Cache-first:** if a snapshot is newer than `EBAY_REFRESH_MIN_AGE_MINUTES` (default 360), no call is made.
3. **Per-business daily cap:** `EBAY_DAILY_CALLS_PER_BUSINESS` (default 200), counted from `integration_logs`, so one business can't exhaust the shared quota.
4. Searches by GTIN for the marketplace country (calculated shipping uses that location).
5. Stores the listings and a statistics snapshot as `marketplace_writer`.
6. If a `sold_data` authorization is approved, it also queries Insights using the listings' dominant category.

**Product matching:**
- Only **GTIN** or **ePID** matches are tied to a product and used for statistics.
- Keyword hits are stored untied (`match_method = 'keyword'`, enforced by a constraint) and never overwrite a barcode match.
- Prices in another currency (converted) are skipped, not mixed in.

**The `marketplace_writer` role:**
- It can write the shared marketplace cache and log calls, but **cannot read any tenant data** (tested).
- The web server switches to it only for those writes. Browsers and the Supabase API can never use it.

## 4. Intelligence shown per product
- **Active asking prices** (from the latest snapshot, with "as of" time): median, range, median including known shipping, the marketplace-reported total, and sample size.
- **Seller competition:** distinct sellers, the largest seller's share, business vs individual sellers, feedback bands, shipping mix (free, known, calculated or unknown) and the auction count.
- **Demand indicators,** each with source and caveat: active supply, watchers, auction bids. *Units sold* and *sell-through* appear **only** with authorized sold data. Your own units sold come from your sales.
- **Estimated resale price.** It uses the strongest available evidence, in this order:
  1. the median of your sales (3 or more);
  2. the median of authorized completed sales (3 or more);
  3. the lower quartile of fixed-price asking prices including shipping (5 or more), labelled *low confidence, asking-price based*.

  Otherwise it shows "not enough data". It never extrapolates.
- **Fees:** an estimate from your fee settings (final value %, per-order, promoted %, other %, whether it applies to shipping) on the estimated price, plus **your actual fee rate** from recorded sales.
- **Listings:** a sample with condition, price, shipping, total and seller feedback, and a link to eBay.
- **Market price history:** every fetched snapshot.
- **Record a sale:** an actual user sale, feeding estimates and actual fee rates.

## 5. Country-specific support
- `marketplaces` holds the eBay sites (US, CA, GB, IE, DE, AT, CH, FR, IT, ES, NL, PL, AU), each with its country, currency and locale. Only **EBAY_US** is active; activating another is a data change after its fees and terms are reviewed.
- Each request sends `X-EBAY-C-MARKETPLACE-ID`. Shipping uses that marketplace's country as the delivery location.
- Fee settings are per business **and** per marketplace, in the marketplace's currency.
- All money is integer minor units in the marketplace currency. Cross-currency comparison uses the FX tables (business base currency), never silent conversion.

## 6. Setup (owner actions)
1. **Join the eBay Developers Program** (free) and create a production keyset. Configure the **Marketplace Account Deletion** endpoint, which is required for production keys. Building that endpoint is a small follow-up task.
2. **Set server environment variables:** `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_ENVIRONMENT`, and `MARKETPLACE_HASH_KEY` (a random secret of at least 16 characters).
3. **Network:** allow outbound access to `api.ebay.com` (and `api.sandbox.ebay.com` for sandbox).
4. **Database role:** grant `marketplace_writer` to the web server's database login role, as `infra/local/dev-services.sh` does locally.
5. **Optional, sold data:** apply to eBay for **Marketplace Insights** access. If approved, record it in `integration_authorizations` (provider `ebay`, capability `sold_data`, `marketplace_id`, `agreement_ref`, `approved_at`).
6. **Optional, higher call limits:** apply for eBay's Application Growth Check.
7. **Fees:** each business enters its fee rates in **Settings → Fees**, copied from eBay's fee pages for its categories and store level.

## 7. Adding a marketplace
1. **Research authorized access first:** the official API, its data-use terms, limits and required approvals, with sources. Don't assume sold data exists.
2. **Database:** in a new migration, add `marketplaces` rows (id, platform, country, currency, locale, domain).
3. **Adapter:** implement `MarketplaceAdapter` in `packages/marketplace/src/<platform>/`.
   - `capabilities()` must state honestly what is and isn't available.
   - `searchActive()` returns `ListingObservation`s (`kind: 'active_asking'`) with a `matchMethod`.
   - `searchSold()` returns `capability_unavailable` / `not_authorized` unless an approved authorization exists. If the source summarizes per listing, use `observation: 'listing_last_sale'`.
   - Build on `ResilientHttpClient` (rate limit for the provider's quota, cache TTL its terms allow, credentials only in headers).
4. **Condition mapping:** map the marketplace's condition codes to the condition groups, keeping the original code and label.
5. **Actual sales:** add a mapping from the marketplace's order and finance records to `ActualSale` (pure function plus tests).
6. **Tests:** run against a local server returning spec-shaped responses (success, auth failure, 429 with `Retry-After`, currency mismatch, missing fields), plus capabilities with and without credentials or approvals.
7. **Register** the adapter in the web app (`lib/marketplace.ts`) and remove it from `planned.ts`.

**Candidates** (`planned.ts`):
- **Amazon:** Selling Partner API. Seller-authorized; catalog, pricing and fee-estimate capabilities and terms are **to verify**.
- **Walmart Marketplace:** APIs for approved sellers and solution providers; approval and terms **to verify**.
- **Other international marketplaces:** only with authorized APIs or licensed data.

## 8. Limitations
- **eBay can't be reached from this environment.** The eBay client is tested against a local, spec-shaped server; the first real call must be verified once credentials and network access exist.
- **No completed-sale prices from eBay** unless Marketplace Insights is approved, which is eBay's decision.
- **Seller account sync is not built.** The connect flow (OAuth consent, encrypted token storage in `integration_connections`, scheduled sync) is planned; the order and fee mapping is already built and tested.
- **Not implemented yet:** keyword search in the UI, an ePID lookup via the Catalog API, and `getItem` sold-quantity estimates.
- **Not distributed:** the rate limiter and cache are per server instance, so several instances need a shared store. Per-business quotas are already counted in the database.
- **No shipped fee rates:** none are included, because they are category- and account-specific and change over time. Users enter them.

## 9. Sources
- [Browse API overview](https://developer.ebay.com/api-docs/buy/browse/static/overview.html)
- [item_summary/search](https://developer.ebay.com/api-docs/buy/browse/resources/item_summary/methods/search)
- [getItem](https://developer.ebay.com/api-docs/buy/browse/resources/item/methods/getItem)
- [Marketplace Insights overview](https://www.developer.ebay.com/api-docs/buy/marketplace-insights/overview.html), [item_sales/search](https://developer.ebay.com/api-docs/buy/marketplace-insights/resources/item_sales/methods/search)
- [Marketplace Insights access discussion](https://community.ebay.com/t5/eBay-APIs-Talk-to-your-fellow/Marketplace-Insights-API-access/m-p/34838736)
- [API call limits](https://developer.ebay.com/develop/get-started/api-call-limits), [Application Growth Check](https://developer.ebay.com/api-docs/static/gs_request-an-application-growth.html)
- [estimatedSoldQuantity community report](https://community.ebay.com/t5/RESTful-Buy-APIs-Browse/Discrepancy-in-Product-Availability-Information-between-API-and/m-p/34601869/highlight/true)
- [Finding API decommission notice](https://community.ebay.com/t5/Traditional-APIs-Search/Alert-Finding-API-and-Shopping-API-to-be-decommissioned-in-2025/m-p/34517184)
- [eBay OpenAPI-derived types (`ebay-api` npm, v10.0.3)](https://www.npmjs.com/package/ebay-api)
- [Walmart Marketplace developer docs](https://developer.walmart.com/us-marketplace/docs)

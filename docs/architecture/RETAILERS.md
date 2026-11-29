# Retailer Integration Framework

Status: **implemented and tested.** `packages/retail` (49 tests), migration `0010` (5 DB tests), Sourcing UI (21 E2E tests across phone, small phone and desktop).
First integration: **The Home Depot — United States.**

## 1. Principles
1. **Authorized access only.** Data comes from:
   - the business's own people (manual entry, receipts, their own files);
   - a **licensed feed**;
   - an **official API**.

   Nothing scrapes retailer websites. Product links are parsed as text on our side and never fetched.
2. **No pretend inventory.** "Live inventory: Not available" is a first-class answer, shown in the UI. A person's shelf count is always labelled *"Recorded by a person at the time shown. Not live inventory."* Feed stock levels are stored only when an **inventory** authorization is approved, and the database enforces this.
3. **Every fact has a source and a time:**
   - `observed_at`: when it was true at the retailer;
   - `created_at` / `fetched_at`: when we received it;
   - `source_type`, `submitted_by`, `integration_authorization_id`, `source_ref`.
4. **Gates live in the database, too.** Even buggy code cannot write automated prices or stock without an approved `integration_authorizations` row that has a recorded agreement (migrations 0004/0005/0010).

## 2. Architecture

```
                         ┌──────────────── packages/retail ────────────────┐
 apps/web (as user) ───► │ AdapterRegistry ─► RetailerAdapter (per retailer)│
   • search, identify    │   descriptor: markets, SKU schemes, store #s     │
   • record prices       │   identify() / parseStoreNumber() / productUrl() │  pure, no network
   • stores, history     │   capabilities(authorizations)                    │
                         │   search/lookup/getPrices/findStores/availability │──► official API only
                         │        └─ ResilientHttpClient                     │    (when authorized)
                         │            circuit breaker → cache → rate limiter │
                         │            → timeout → retry/backoff/Retry-After   │
                         │            → sanitized log hook                    │
 worker / CLI ─────────► │ importPriceFeed / importStoreFeed ─► FeedSink     │
 (service_role)          │   validate → normalize → PgFeedSink (idempotent)  │
                         └──────────────────────────────────────────────────┘
                                             │
                     PostgreSQL: product_prices, retail_locations, product_identifiers,
                     integration_authorizations (gate), integration_logs (audit)
```

**Adapter vs platform services:**
- **An adapter knows one retailer:** markets and currencies, identifier schemes, how to read its product and store links, and how to fetch data from an *authorized* live source.
- **Platform services work for every retailer** without any retailer access: recording prices, stores, price history and search over products already on the platform.

### Capabilities (`adapter.capabilities(authorizations)`)
| Capability | Home Depot US today | Unlocked by |
|---|---|---|
| Identifier parsing | ✅ built in (Internet #, Store SKU #, UPC/EAN/ISBN, product and store links) | — |
| Product search / lookup | ❌ (search covers products already on the platform) | `catalog` authorization (feed/API) |
| Price collection | ✅ your team | `retail_prices` authorization adds licensed feed |
| Store locations | ✅ your team | `store_locations` authorization adds feed store directory |
| Inventory availability | ❌ **Not available** (shelf observations shown separately) | `inventory` authorization |
| Price history | ✅ | — |

### Error model
Adapters return `Result<T>`, never throw for expected failures. Every error carries a `retryable` flag and, where known, `retryAfterMs` and the HTTP status.

| Kind | Meaning | Retryable |
|---|---|---|
| `capability_unavailable` | No authorized source for this capability | no |
| `not_authorized` | 401/403, or authorization not approved | no |
| `invalid_input` / `not_found` | 4xx | no |
| `rate_limited` | Our limiter, or upstream 429 (honours `Retry-After`) | yes |
| `timeout` | No response within `timeoutMs` | yes |
| `upstream_error` | 502/503/504/network | yes |
| `circuit_open` | Paused after N consecutive failures (cooldown) | yes, later |
| `parse_error` | Invalid JSON or invalid feed data | no |

### Rate limiting and caching
- **Rate limiting:** a `TokenBucketLimiter` per key (provider + credential), with sustained rate, burst, and a maximum wait before giving up.
  - It is **in-memory**, which is correct for one worker process.
  - Several worker instances sharing a quota need a shared implementation of the same `RateLimiter` interface (Postgres or Redis). That is Phase 3 work.
- **Caching:** a `TtlCache` with LRU eviction and **single-flight** loading, so concurrent identical requests make one upstream call.
  - Only successful responses are cached. TTLs are set per request so they can follow each provider's terms (some APIs allow only short-lived caching).
- **Logging:** every attempt goes to the log hook, which feeds `integration_logs`. Secret query parameters and headers are injected at send time and never logged (tested), and the database rejects log metadata containing secret-like keys.

## 3. Home Depot US — what was verified (2026-11-29)
| Topic | Finding | Consequence |
|---|---|---|
| Public API | None found | Live search, prices and inventory report "no authorized source" |
| Affiliate program | Runs through Impact; described by affiliate sites as including a daily product feed. Impact's documentation covers catalog download via FTP or API. | Supported as provider `homedepot_affiliate_feed` (licensed feed) **once approved and its terms allow this use**. The feed's column format is **not known**, so no mapper was guessed; one is written from the real specification. |
| Internet # | Observed as 9 digits; appears at the end of product URLs (`/p/<slug>/<Internet #>`) | Read from links with certainty; bare 9-digit numbers marked "likely" |
| Store SKU # | Observed mostly as 10 digits starting `100`, sometimes 6 digits | Marked "likely". Users can pick the type explicitly. |
| Store number | 4 digits; store pages end in it (`/l/…/<store #>`) | Parsed from text or store links |

Formats are observations from sampled pages, not a published specification, so the adapter never rejects a number the user explicitly types as a given scheme.

## 4. Database additions (migration 0010)
- `product_identifiers.scheme`: a retailer can have several numbering systems. Uniqueness is per retailer, country and scheme.
- `register_product(…, p_scheme)`: finds or creates by scheme and fills a missing title without overwriting an existing one. `add_product_identifier()` attaches e.g. a shelf-tag UPC, is idempotent, and rejects conflicts.
- `product_prices.quantity_reported`: feed-reported stock. It is distinct from `quantity_seen` (a person's count) and allowed only on feed rows. A trigger requires an approved `inventory` authorization for any feed stock data.
- `product_prices_feed_record_uniq`: one row per authorization and source record, so re-importing a feed is a no-op.
- `retail_locations_business_store_uniq`: one store number per business per retailer market.

## 5. Licensed feeds
**Normalized record** (`feeds/schema.ts`):

```jsonc
{
  "recordId": "provider-row-id",                       // idempotency key
  "retailerSku": { "scheme": "hd_internet_number", "value": "205784953" },
  "gtin": "036000291452",                               // optional; check digit validated
  "title": "…", "brand": "…",
  "currency": "USD",                                    // must equal the market currency
  "price": "19.98", "regularPrice": "24.98",           // decimal strings → exact minor units
  "priceType": "sale",
  "storeNumber": "0589",                               // omit for online/national prices
  "availability": { "status": "in_stock", "quantity": 4 },  // kept only with inventory authorization
  "observedAt": "2026-11-28T15:00:00-06:00"
}
```

**Import flow** (`importPriceFeed`):
1. Checks the authorization; refuses to run if it isn't approved.
2. Validates every record. Rejects come back with a reason and row index.
3. Discards stock levels without an inventory authorization (counted in the summary).
4. Writes in batches: products are matched by GTIN or retailer SKU (created if new), stores must already exist from a store-directory import, and duplicates are skipped.
5. Records a run summary in `integration_logs`.

Imports run as trusted server code with the `service_role`, never from the browser.

**Activating a feed** (owner action):
1. Obtain the feed and confirm in writing that its terms permit this use.
2. Insert an `integration_authorizations` row with status `approved`, `agreement_ref` and `approved_at`, one per capability (`retail_prices`, plus `store_locations` and `inventory` only if licensed).
3. Write the provider mapper (raw feed row → normalized record) from the provider's specification, with tests on real sample rows.
4. Schedule the import in the worker (Phase 3).

## 6. Adding a retailer
1. **Research access first.** Document the official API or licensed feed, its terms (commercial use, caching, display, attribution) and its rate limits, with sources. If none exists, the retailer gets manual entry only. Never scraping.
2. **Database:** in a new migration, add the `retailers` row and a `retailer_markets` row per country with the correct currency. Verify the brand trades under that name in each country; banners often differ by country.
3. **Adapter:** create `packages/retail/src/adapters/<retailer>.ts` extending `BaseRetailerAdapter`:
   - `descriptor`: slug (must match `retailers.slug`), markets with hostnames, `identifierSchemes` (mark `documented: false` unless the retailer publishes the format), `storeNumber`.
   - `identifyFromUrl()`, `parseStoreNumber()`, `productUrl()`: pure text parsing only.
   - `providers`: map each authorized provider id to `licensed_feed` or `official_api`.
   - For an official API, override `searchProducts` / `lookupProduct` / `getPrices` / `findStores` / `getAvailability` using a `ResilientHttpClient`. Configure the provider's rate limit, cache TTLs allowed by its terms, credentials through `headers` / `secretParams`, and the `integration_logs` hook. **Return the `unavailable` availability answer whenever the source does not provide live stock.**
4. **Register it** in `defaultRegistry()` (`registry.ts`).
5. **Tests:**
   - identifier and URL parsing with real sample formats;
   - the capability report with and without authorization;
   - API behaviour against a local test server (success, 429 with `Retry-After`, 5xx retry, timeout, auth failure);
   - the feed mapper with real sample rows.
6. **Docs:** add a row to `planned.ts` (or move the retailer out of it) and to this document.

The UI needs no change: forms, search, stores, history and the retailer data page are driven by the registry and the database.

### Candidates and known access (see `planned.ts`)
| Retailer | Access found | Next step |
|---|---|---|
| Best Buy (US) | **Official Developer API**: products, stores, in-store availability; API key required | Owner creates a key; confirm commercial-use and caching terms. A good first official-API adapter. |
| Walmart (US) | Affiliate API via walmart.io; registration required | Confirm approval criteria and terms |
| Lowe's, Target, TJ Maxx, Marshalls, Ross, Kohl's, Michaels, Staples, Office Depot | Not yet researched | Research before any build; manual entry works meanwhile via the generic model |
| Canada, UK, Australia, Europe | Not yet researched | Per-country retailer lists, banners and currencies; the schema already supports any country |

## 7. Limitations
- **No automated Home Depot data** until an authorized source is approved. The live adapter methods intentionally return `capability_unavailable`.
- **Not distributed yet:** the rate limiter and cache are in-memory; a shared store is needed for multiple workers.
- **No feed runner:** a scheduler and a CLI for running feeds arrive with the worker (Phase 3).
- **Price history** is a table. Charts come with the dataviz pass.
- **Manual entry** currently covers retailers that have an adapter (Home Depot US). Others are added following §6.
- **Product catalog moderation:** any signed-in user can attach identifiers via RPC (conflicts are rejected). Review tooling comes later.

### Sources
- [Home Depot product page sample (Internet #, Store SKU #, Model #)](https://www.homedepot.com/p/Gates-Radiator-Cap-31408/307960649)
- [Home Depot affiliate program](https://www.homedepot.com/c/SF_MS_The_Home_Depot_Affiliate_Program)
- [Impact help: product catalogs via FTP/API](https://help.impact.com/en/support/solutions/articles/48001236914)
- [Best Buy Developer APIs](https://developer.bestbuy.com/apis), [Products API docs](https://developer.bestbuy.com/documentation/products-api)
- [Walmart affiliate API docs](https://affiliates.walmart.com/apidocs)

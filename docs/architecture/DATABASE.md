# Database Design

Status: **implemented and tested** (`packages/db`, migrations 0001–0016, 146 passing tests on PostgreSQL 16).
Target: PostgreSQL ≥ 15, compatible with Supabase.

## 1. Principles
1. **Tenant isolation in the database.** Every tenant-owned row has `business_id`, row-level security, and composite foreign keys that cannot point at another tenant's rows.
2. **Provenance on every market fact.** Prices, listings, sold prices and FX rates record their source and time. Automated third-party sources are blocked unless an approved authorization with a recorded agreement exists.
3. **No fabricated data.** Unknown is stored as `NULL` or `'unknown'`, never guessed. Rows flagged `is_synthetic` are rejected unless the session explicitly opts in (tests only).
4. **Exact money.** All amounts are integer minor units next to an ISO 4217 currency. FX rates use `numeric(28,12)`.
5. **History is immutable where it matters.** Transactions snapshot their FX rate. The inventory ledger is insert-only. Applied migrations are checksum-locked.
6. **Deny by default.** No privilege exists unless a migration grants it.

## 2. Conventions
| Topic | Convention |
|---|---|
| Keys | `uuid` (`gen_random_uuid()`); `bigint identity` for high-volume append-only tables (logs, ledger, FX) |
| Money | `<name>_minor` (`money_minor` = bigint) plus a `currency_code char(3)` on the same row; one currency per row |
| Percentages | `basis_points` integer (5348 = 53.48%) |
| Time | `timestamptz` (stored UTC). Business-local dates are derived using `businesses.timezone` (e.g. which day's FX rate applies). Pure dates (`expenses.incurred_on`) are local by definition. |
| Time zones | `iana_timezone` domain; IANA names only (`America/Chicago`), validated on write |
| Countries / currencies / locales | ISO 3166-1 alpha-2, ISO 4217, BCP 47, each a foreign key to a reference table |
| Enums | PostgreSQL enums for closed sets that code depends on; text plus a pattern check for open sets (providers, notification types) |
| Naming | snake_case, plural tables, `*_at` timestamps, `*_id` references |

## 3. Domain map

```mermaid
erDiagram
  users ||--o{ business_memberships : has
  businesses ||--o{ business_memberships : has
  businesses ||--o{ product_prices : "private observations"
  businesses ||--o{ sourcing_opportunities : owns
  businesses ||--o{ watchlists : owns
  watchlists ||--o{ watchlist_items : contains
  businesses ||--o{ purchases : owns
  purchases ||--o{ purchase_lines : contains
  purchase_lines ||--o{ inventory_items : "received as"
  inventory_items ||--o{ inventory_movements : "ledger"
  inventory_items ||--o{ business_listings : "listed as"
  businesses ||--o{ sales : owns
  sales ||--o{ sale_lines : contains
  sale_lines }o--|| inventory_items : "draws from"
  businesses ||--o{ expenses : owns
  businesses ||--o{ subscriptions : "billed by"
  businesses ||--o{ integration_connections : connects
  products ||--o{ product_identifiers : "identified by"
  products ||--o{ product_prices : priced
  products ||--o{ marketplace_listings : "listed on"
  products ||--o{ marketplace_sales_observations : "sold on"
  retailers ||--o{ retailer_markets : "operates in"
  retailer_markets ||--o{ retail_locations : has
  marketplaces ||--o{ marketplace_listings : hosts
  countries ||--o{ retailer_markets : ""
  currencies ||--o{ fx_rates : ""
```

## 4. Tables

### Reference (global; public read, server-only write) — `0002`, `0008`
| Table | Purpose / key rules |
|---|---|
| `currencies` | ISO 4217 code, numeric code, `minor_unit` (0–4) that drives all minor-unit conversion |
| `locales` | BCP 47 tags; `is_ui_supported` marks translated UI languages (only `en-US` today) |
| `countries` | ISO 3166-1; default currency and locale, calling code, postal-code requirement and pattern, address field order and required fields (JSON) |
| `country_subdivisions` | ISO 3166-2 codes (`US-TX`), checked against their country. **Not yet loaded** (see §10). |
| `marketplaces` | Sales destinations, e.g. `EBAY_US`, `EBAY_GB` (eBay MarketplaceIdEnum). Only `EBAY_US` is active. |
| `fx_rates` | Historical rates `1 base = rate quote` by source and date; unique per (source, date, pair) |

### Identity and tenancy — `0003`
| Table | Purpose / key rules |
|---|---|
| `users` | id = auth subject (Supabase `auth.users.id`); locale, timezone, preferred currency, home country. No credentials. |
| `businesses` | Tenants. `kind` = `individual` / `business`; base (reporting) currency, home country, default locale, timezone. Every sign-up gets an `individual` business (decision D4). |
| `business_memberships` | (business, user) → role (`owner`, `admin`, `manager`, `member`, `viewer`) and status. Triggers: the creator becomes owner; only owners can grant or change the owner role; a business always keeps one active owner. Changes are audited. |
| `business_invitations` | Hashed invitation tokens; at most one open invitation per email per business; never the owner role |
| `role_permissions` | Role → permission matrix (§6), shared by RLS and the app |
| `audit_log` | Append-only; written by triggers. Owners and admins can read it. |

### Catalog — `0004`
| Table | Purpose / key rules |
|---|---|
| `retailers` | Retail brands (`the-home-depot`) |
| `retailer_markets` | A retailer in one country: currency, site, SKU label/format. Home Depot US/CA/MX are seeded. |
| `addresses` | International address model (libaddressinput fields: recipient, organization, three address lines, dependent locality, locality, administrative area, ISO subdivision, postal code, sorting code, coordinates, time zone). The postal code must be present where the country requires one; it is stored normalized. `business_id NULL` = shared catalog address. |
| `retail_locations` | Stores, tied to a retailer market. `business_id NULL` = shared catalog store; otherwise a store the business added privately. Each has a time zone. |
| `integration_authorizations` | **The gate for automated data.** Provider, capability (`retail_prices`, `sold_data`), retailer or marketplace, and status. `approved` requires `agreement_ref` and `approved_at`. |
| `products` | Shared canonical catalog. Title may be `NULL` until known (never guessed); supports duplicate-merge pointers. |
| `product_localizations` | Per-locale title and description |
| `product_identifiers` | See §5 |
| `business_products` | A business's private notes, tags and own SKU for a product |

### Market data — `0005`
| Table | Purpose / key rules |
|---|---|
| `product_prices` | Retail price observations: price, regular price, price type (clearance/sale…), stock status (**default `unknown`**), quantity seen, store, `observed_at`, source. A user-submitted, receipt or import row is **private to its business**. A vendor or partner feed row is global and **requires an approved `retail_prices` authorization for that retailer**. The currency must match the retailer market; `observed_at` cannot be in the future. |
| `marketplace_listings` | Observed active listings (global cache). Seller stored only as a SHA-256 hash; `expires_at` bounds retention per marketplace API terms. Shipping cost `NULL` = unknown. |
| `marketplace_listing_stats` | Aggregated comps (sample size, min/p25/median/p75/max) with an explicit `basis`: `active_listings` vs `sold_observations`, so asking prices are never presented as sold prices |
| `marketplace_sales_observations` | Sold prices. `ebay_marketplace_insights` rows require an approved `sold_data` authorization for that marketplace. `user_reported` and `own_sale` rows are private. |

### Operations — `0006`
| Table | Purpose / key rules |
|---|---|
| `sourcing_opportunities` | Source country/retailer/price → destination marketplace/country. Buy and sale currencies, estimated fees, FX rates used, and base-currency cost/proceeds. **Profit, margin and ROI are generated columns.** Records the fee schedule, calculation version and inputs. |
| `watchlists`, `watchlist_items` | Per-business lists; items target a product, optionally a marketplace, retailer, country, target buy price, or minimum margin/ROI |
| `purchases`, `purchase_lines` | Purchase header (sourcing country, store, currency, subtotal/tax/shipping/discount → total) with an FX snapshot to base currency. Lines have quantity and unit cost. |
| `inventory_items` | Lots with landed unit cost and its base-currency snapshot. `quantity_on_hand` is **only** changed by the ledger. |
| `inventory_movements` | Insert-only ledger (received, sold, returned, adjusted, written off, transferred). A trigger applies each movement; stock can never go negative. |
| `business_listings` | The business's own marketplace listings, linked to inventory |
| `sales`, `sale_lines` | Orders by channel (marketplace, local, wholesale), destination country, all fee components and refunds. Net proceeds are computed; tax collected is recorded but excluded. Base-currency snapshot. `fees_are_actual` marks fees synced from the marketplace. Lines snapshot COGS and post `sold` movements; deleting a line posts a reversal. |
| `expenses` | Categorized expenses by local date, with FX snapshot, optionally linked to a purchase or sale |
| view `sale_profit` | Net proceeds − COGS per sale, flagged when COGS is incomplete. `security_invoker`, so the caller's RLS applies. |

### Onboarding preferences — `0009`
| Table | Purpose / key rules |
|---|---|
| `users.onboarding_completed_at` | Set when onboarding finishes; the app shell requires it |
| `business_sourcing_countries` | Countries a business buys inventory in (read: `business.read`, write: `business.update`) |
| `business_marketplaces` | Marketplaces a business sells on; one primary; only **active** marketplaces can be chosen (trigger) |
| `users` insert policy | Profile email must equal the verified email in the JWT claims, so nobody can create a profile under another address |

### QA fixes — `0016`
The reporting currency of a business cannot change once purchases, inventory, sales or expenses exist (SQLSTATE `PLN10`); see `LAUNCH_READINESS.md` QA-01.

### Billing and localization — `0015`
See `BILLING.md`:
- **Plans and prices:** plans gain `trial_days` and `is_default`; prices gain `approved_at` (null = hypothesis).
- **Subscriptions:** gain `provider` (stripe/simulated), pending period-end changes and `stripe_schedule_id`.
- **Billing history:** `billing_invoices`.
- **Entitlements:** `app.effective_plan()`, `app.plan_limit()`, `app.has_feature()`, `business_usage()` and `business_entitlements()`.
- **Limits:** limit triggers (`PLN01`) on memberships, invitations, inventory lots, watch items and saved calculations; a community-sharing feature trigger (`PLN02`).
- **`billing_writer` role:** writes billing tables only.
- **Locales:** UI locales enabled.

Plans and prices are loaded from `seeds/billing-plans.json` (`scripts/seed-plans.mjs`), not from migrations.

### Inventory management — `0014`
See `INVENTORY.md`:
- **Private products:** `products.owner_business_id`; the read policy is now "shared or own business". Created with `register_private_product()`.
- **Receiving purchases:** `receive_purchase()` creates lots with landed costs and posts "received" movements.
- **Listings:** sold out automatically when stock reaches zero.
- **`sale_profit`:** now marks sales without a full cost basis or exchange rate as incomplete.
- **Invitations:** `my_invitations()` and `respond_to_invitation()`.
- **Alerts:** the 0013 watchlist price-drop tie-break fix is shipped here. 0013 itself is left unchanged because applied migrations are immutable.

### Sourcing intelligence — `0013`
See `SOURCING.md`:
- **Categories:** `product_categories` (a platform taxonomy) and `products.category_slug`.
- **Assumptions:** `business_sourcing_defaults`, one row per business.
- **Discoveries:** `discoveries`. Evidence is copied from the business's own observation by trigger and is immutable; the submitter's identity is hidden by column privileges.
- **Reports:** `discovery_reports`. A confirmation requires the reporter's own matching observation. Report counts and licensed-feed matches come from `app.discovery_evidence()`.
- **Alerts:** `price_alerts` (price drop, below target, community discovery), filled by triggers that also write `notifications`. `watchlist_items.include_community` opts in to community alerts.
- **Market snapshots:** `marketplace_listing_stats.fixed_total_p25_minor` and `fixed_total_count`.
- **Indexes:** added for country- and feed-scoped queries.

### Profit calculations — `0012`
`profit_calculations`: immutable estimate snapshots (inputs in original currencies, `fx_snapshot`, outputs, calculator version); `kind` constrained to `'estimate'`; see `PROFIT.md`.

### Marketplace intelligence — `0011`
See `MARKETPLACES.md`: listing detail (condition id, buying options, seller feedback %, watch/bid counts, match method), richer listing snapshots, `observation_kind` for sold data, `business_fee_profiles`, and the `marketplace_writer` role (writes the shared cache only; no tenant access).

### Retail integration — `0010`
See `RETAILERS.md` §4: identifier schemes, `add_product_identifier()`, feed-reported quantities gated by inventory authorization, idempotent feed rows, per-business store numbers.

### Platform — `0007`
| Table | Purpose / key rules |
|---|---|
| `plans`, `plan_prices` | Plans with entitlements, priced per currency and interval (Stripe price ids). **Nothing seeded**: pricing is undecided. |
| `billing_accounts` | Business → Stripe customer |
| `subscriptions` | Mirror of the Stripe subscription (Stripe status values verbatim), at most one live subscription per business. Written only by the webhook (service role). |
| `stripe_events` | Webhook idempotency |
| `notifications`, `notification_preferences` | Per-user notifications (in-app, email, push) with delivery status. A user sees business notifications only while still a member. Preferences can be per business, type and channel. |
| `integration_connections` | A connected seller account (e.g. eBay OAuth). Tokens are stored **app-encrypted** with a key id. **Token columns are not granted to clients at all.** |
| `integration_logs` | Outbound calls and inbound webhooks: result, HTTP status, latency, request id, sanitized error. A check constraint rejects metadata containing secret-like keys. |

## 5. Product identifiers
- **Supported types:** `UPC_A`, `UPC_E`, `EAN_8`, `EAN_13`, `GTIN_12`, `GTIN_13`, `GTIN_14`, `ISBN_10`, `ISBN_13`, `RETAILER_SKU`, `MPN`, `MARKETPLACE_PRODUCT_ID`.
- **Normalization:** every GTIN-family value is check-digit validated and normalized to a generated `gtin14` column.
  - UPC-E is expanded to UPC-A.
  - ISBN-10 (including the `X` check character) is converted to ISBN-13.
  - Spaces and hyphens are stripped.
  - So `036000291452` (UPC-A), `0036000291452` (EAN-13) and `00036000291452` (GTIN-14) are the same item.
- **One GTIN, one product.** An exclusion constraint guarantees this, while still letting a product hold several equivalent forms (e.g. ISBN-10 and ISBN-13 rows).
- **Restricted-circulation numbers** (GS1 prefixes 020–029, 040–049, 200–299: in-store and variable-weight codes) are not globally unique. They must carry a retailer and are only unique within that retailer.
- **Scoped identifiers:**
  - Retailer SKUs are unique per retailer *market* (the same number in the US and Canada are different identifiers).
  - Marketplace product ids are unique per marketplace.
  - MPNs are indexed but not unique.
- **GTIN-14 packaging levels:** a code with a non-zero packaging indicator (a case) is a different product from the unit it contains. The containment relationship is not modelled yet.
- **Client RPCs:** clients use `register_product()` and `find_product_by_code()`. They cannot write the shared catalog directly, and the catalog does not record which business registered a product, because sourcing interest is confidential.

## 6. Security model

### Roles
| Role | Used by | RLS |
|---|---|---|
| `anon` | Not signed in | Reads public reference data and active plans only |
| `authenticated` | Signed-in users (JWT `sub` → `app.current_user_id()`) | Policies apply |
| `service_role` | Trusted server code only: Stripe webhooks, marketplace sync, FX ingestion, catalog loading | Bypasses RLS. **Never shipped to a browser.** |

Direct database connections are for trusted backend code only. Clients reach the database through the Supabase API or our server, both of which set JWT claims only after verifying the token.

### Permission matrix (`role_permissions`)
| Permission | owner | admin | manager | member | viewer |
|---|:-:|:-:|:-:|:-:|:-:|
| business.read · members.read · sourcing.read · watchlists.read · inventory.read · sales.read | ✓ | ✓ | ✓ | ✓ | ✓ |
| sourcing.write · watchlists.write · inventory.write · purchases.read/write | ✓ | ✓ | ✓ | ✓ | |
| sales.write · expenses.read/write · integrations.read | ✓ | ✓ | ✓ | | |
| business.update · members.manage · billing.read · integrations.manage · audit.read | ✓ | ✓ | | | |
| business.delete · billing.manage | ✓ | | | | |

`app.has_permission(business_id, permission)` checks an **active** membership in a non-deleted business. Suspending a member revokes access immediately (tested).

### Defences, each covered by tests
- **RLS on every public table.** A test fails if any table lacks it.
- **Deny-by-default privileges.** Supabase's default grants and PostgreSQL's default `EXECUTE` to `PUBLIC` are revoked, so every grant is explicit.
- **Column-level grants:**
  - users cannot change their email;
  - clients cannot write `quantity_on_hand`;
  - notifications expose only `read_at` for update;
  - token ciphertext is unreadable.
- **Composite tenant foreign keys** stop cross-tenant references even when an id is known (foreign-key checks bypass RLS). Where a reference may be global or private, a trigger checks the tenant instead.
- **Hardened SECURITY DEFINER functions:** every one has a pinned `search_path` (tested), and none is executable by `anon` (tested).
- **Server-derived values:** base currency and FX snapshots come from the business, not the client.

## 7. International design
- **Sourcing countries:** a business can source in many countries. Each `purchase`, `price` and `opportunity` carries its own country and currency.
- **Sales destinations:** marketplaces have a country and currency, and each `sale` records the buyer's destination country.
- **Currencies:**
  - Every money row carries its currency.
  - Reports use the per-row base-currency snapshot.
  - If a business changes its base currency, old rows keep their original snapshot (`base_currency` is stored per row). Reports must either filter or re-convert those rows.
- **FX** (`app.fx_lookup`):
  - Lookup order: identity → direct → inverse → cross via a common base (e.g. EUR for ECB rates).
  - Uses the latest rate on or before the date, within 7 days; otherwise there is **no rate** (unknown).
  - `app.convert_minor` handles currencies with different minor units (USD 2 decimals ↔ JPY 0).
  - A user-supplied rate (e.g. from a card statement) is kept and labelled `user_supplied`.
- **Time zones:** each business, user, store and address has one. A transaction's FX date is its **local business date** (tested: 23:30 UTC on 2 Nov is 2 Nov in London).
- **Addresses:** country-driven field model. Required postal codes are enforced in the database; format checks run in the app via `app.is_valid_postal_code()`. The regexes are not hard constraints because postal formats change and an over-strict database regex would reject real addresses.
- **Languages:** UI strings live in i18n catalogs. Product text can be localized (`product_localizations`). Users, businesses and notifications carry a locale.

## 8. Running migrations and tests
```bash
cd packages/db
pnpm install
# apply to any PostgreSQL 15+ database
DATABASE_URL=postgres://user:pass@host:5432/db pnpm migrate
DATABASE_URL=... pnpm migrate:status
# tests: create a throwaway database, migrate, run, drop
TEST_ADMIN_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test
```
- **Runner:** each migration runs in its own transaction under an advisory lock. Applied files are checksum-locked; editing one makes the runner refuse to continue (tested). To change something, write a new migration.
- **Tests:** each test runs in a transaction that is rolled back, switching between `anon`, `authenticated` (with JWT claims) and `service_role` exactly as Supabase does.

## 9. Supabase deployment notes
1. Apply the same SQL files with the runner, or copy them into `supabase/migrations/` for the Supabase CLI. Keep one source of truth (`packages/db/migrations`).
2. The `extensions` schema and the three roles already exist on Supabase; 0001 detects that.
3. A Supabase-only migration, added in Phase 2, will:
   - add `users.id → auth.users(id) on delete cascade`;
   - add an `auth.users` insert trigger that creates the `users` row and a personal `individual` business.
4. Expose only the `public` schema in the API settings; never expose `app`.
5. Storage: one **private** bucket for receipts, with policies keyed on `business_id` path prefixes (Phase 2).

## 10. Known limitations and follow-ups
| Item | Status / plan |
|---|---|
| ISO 3166-2 subdivisions | Table and constraints exist. Data not loaded; load from Unicode CLDR (freely licensed) per launch country. |
| Postal patterns and address field requirements | Initial values; verify against libaddressinput and postal operators before each country launch |
| Seeded markets | 15 countries, 9 currencies, 13 eBay marketplaces. Add more via new migrations. |
| Large-table partitioning | `product_prices`, `marketplace_listings`, `integration_logs` will be range-partitioned by month when volume warrants. Deferred because partitioning complicates unique and foreign-key constraints. |
| UUIDv4 vs v7 | v4 now (built in). v7 improves index locality; adopt with PostgreSQL 18 or a vetted function. |
| Retention jobs | `integration_logs` (90 days) and expired `marketplace_listings` need scheduled purges (worker, Phase 3) |
| Entitlements | Global vendor-feed prices are readable by every signed-in user. Plan-based entitlement checks come with billing (Phase 8). |
| Catalog moderation | Anyone signed in can register products via RPC. Duplicate merging and abuse controls come later. |
| Landed-cost allocation | Tax and shipping per unit is computed by the app into `inventory_items.unit_cost_minor`. No database allocation yet. |
| EAN-8 restricted (RCN-8) prefixes | Not flagged yet |
| GTIN-14 case ↔ unit containment | Not modelled |
| Financial column visibility | Members can read purchase costs. Hiding costs per role would need views or column-level design (later). |

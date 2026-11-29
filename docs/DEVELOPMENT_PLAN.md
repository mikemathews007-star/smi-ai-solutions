# Global Retail Arbitrage Intelligence Platform — Development Plan

Status: **DRAFT, awaiting owner approval.** No application code will be written until approved.
Date: 2026-11-29

---

## 1. Repository assessment (current state)

| Item | Finding |
|---|---|
| Contents | A static marketing site for **SMI AI Solutions** (AI receptionists / websites, Houston TX): `index.html`, `styles.css`, `script.js`, `assets/`, `serve.ps1`, `netlify.toml`, `README.md`. |
| History | 3 commits on `main` (initial site, deploy hardening, hero tweak). Working branch `claude/sweet-hamilton-25mxob` is identical to `main`. |
| Arbitrage code | **None.** No backend, database, tests, CI, package manager, or build tooling exists. |
| Deploy | Netlify with `publish = "."` — **every file in the repo root is published**. Adding app code at the root as-is would expose it on the public site. |
| Reusable parts | Brand palette (navy `#011025`, gold `#CFA657`→`#E9B461`) and logo assets. Nothing else is reusable for the platform. |

**Conclusion:** this is a greenfield build. The first task is to decide where the platform lives so the marketing site and the SaaS app don't interfere (see Decision D1).

---

## 2. Verified external constraints (the real limits we design around)

These were checked against public sources on 2026-11-29. Anything marked *verify* must be re-confirmed against official docs/terms before we build on it.

### eBay (first marketplace)
- **Browse API** (`item_summary/search`) — search **active** listings by keyword, category, or `gtin`. `gtin` cannot be combined with keyword `q`. Docs conflict on whether `gtin` accepts UPC only or UPC/EAN/ISBN → *verify*; fallback is keyword search. Calls are rate-limited per application per day; exact quota → *verify on eBay's API Call Limits page*.
- **Sold / completed-item data:** the Finding API (`findCompletedItems`) was **decommissioned (Feb 2025)**. Its replacement, **Marketplace Insights API, is restricted** and needs eBay business approval. ⇒ **At launch we can show active-listing competition, not historical sold prices**, unless eBay grants Insights access. The UI must never present asking prices as "sold" prices.
- **Sell APIs** (Inventory, Fulfillment, Finances) — available with the *user's own* OAuth consent; these give the user's real orders, payouts, and actual fees. This is how sales/inventory sync and true-fee reconciliation will work.
- **Compliance:** production keysets require subscribing to eBay's Marketplace Account Deletion notifications; the API License Agreement restricts data storage/display → *legal review before launch*.

### Home Depot (first retailer)
- **No official public product/pricing API was found.** Available options are third-party scrapers/aggregators (e.g., Apify actors, Bright Data, Trundler), which are paid and sit in a terms-of-service gray area.
- ⇒ Home Depot data acquisition is the **#1 business/legal risk**. The plan makes the platform fully useful *without* automated Home Depot data (user-entered prices + barcode scan), and isolates any automated source behind a swappable adapter that is only enabled after you approve the vendor, cost, and legal position (Decision D3).

### Barcode scanning
- Browser `BarcodeDetector` is not available in all browsers (notably iOS Safari) → use a JS decoder (ZXing-based) in a PWA, with manual entry fallback. No cost.
- GTIN → product metadata: eBay Browse `gtin` search (free tier), optionally a UPC database (UPCitemdb/GS1 — free tiers are limited, paid tiers need approval).

### Fees, shipping, tax, FX
- eBay fees vary by marketplace, category, store tier, and promotions; there is no simple public "fee quote" endpoint for this use. ⇒ Fees are modeled as **versioned fee schedules** (effective dates + source URL), labeled as *estimates*, and reconciled against actual fees from the Finances API when the user connects their account.
- Shipping: user-entered or rate tables first; carrier/aggregator APIs (USPS/UPS/FedEx, EasyPost/Shippo) later (may cost money → approval).
- FX: free daily reference rates (e.g., ECB) with timestamped snapshots; every conversion records the rate used.
- Sales tax / VAT / GST and import duties: modeled per country as configurable rules; flagged as estimates, never tax advice.

---

## 3. Product principles (non-negotiable)

1. **No fabricated data.** Every price, stock level, or listing shown carries `source`, `fetched_at`, `marketplace`, `currency`. Missing data shows as "unknown", never as a guess. Dev/test fixtures are clearly synthetic and can never reach production.
2. **Estimates are labeled.** Profit/ROI outputs show the fee schedule version, FX rate, and assumptions used.
3. **Retailer- and marketplace-agnostic core.** Home Depot and eBay are adapters behind interfaces; nothing in the domain layer knows their names.
4. **International from day one.** Money in integer minor units + ISO-4217 currency; country (ISO-3166), locale, marketplace ID, and timezone on every relevant record; i18n strings from the first UI commit.
5. **Tenant isolation and least privilege.** Users' sourcing data and connected-account tokens are business secrets.
6. **No spending without approval.** Everything in Phases 0–3 runs on free tiers / local Docker.

---

## 4. Proposed architecture

```
                 ┌────────────────────────── Web app (Next.js, PWA) ─────────────────────────┐
  Browser/phone  │  Dashboard · Scanner · Calculator · Opportunities · Inventory · Settings  │
                 └──────────────────────────────┬────────────────────────────────────────────┘
                                                │ HTTPS (session auth, CSRF, rate limits)
                 ┌──────────────────────────────▼────────────────────────────────────────────┐
                 │  API layer (Next.js route handlers / tRPC, Zod-validated)                  │
                 │  ── domain packages (pure TS, heavily unit-tested) ──                      │
                 │  money · product-identity (GTIN) · profit-engine · fee-schedules ·         │
                 │  opportunity-scoring · tenancy/authz                                       │
                 └───────┬───────────────────────────┬────────────────────────────┬──────────┘
                         │                           │ enqueue                    │
                 ┌───────▼────────┐        ┌─────────▼──────────┐      ┌──────────▼─────────┐
                 │ PostgreSQL     │◄───────┤ Worker (BullMQ)    │─────►│ Integration adapters│
                 │ (RLS per org)  │        │ price refresh,     │      │ marketplace: eBay  │
                 └────────────────┘        │ alerts, sync, FX   │      │ retailer: manual,  │
                 ┌────────────────┐        └─────────┬──────────┘      │  Home Depot (TBD)  │
                 │ Redis (queue,  │◄─────────────────┘                 │ fx: ECB            │
                 │ cache, limits) │                                     └────────────────────┘
                 └────────────────┘
```

**Stack (recommended; all open source, $0 to develop):**

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript end to end | One language for UI, API, workers, shared domain types. |
| Monorepo | pnpm workspaces + Turborepo | Shared domain packages, fast CI. |
| Web | Next.js (App Router) + Tailwind, installable PWA | Mobile scanning in stores without app-store review; desktop dashboard. Native apps can come later. |
| API | Next.js route handlers + tRPC/Zod | Typed contracts, input validation at the boundary. |
| DB | PostgreSQL 16 + Drizzle ORM + SQL migrations | Relational data, Row-Level Security for tenant isolation, time-series price history (partitioned tables; TimescaleDB optional). |
| Jobs | BullMQ on Redis, separate worker process | Scheduled price monitoring, API rate-limit-aware fetching, retries. |
| Auth | Auth.js (self-hosted) with email magic link + OAuth; TOTP 2FA | No per-seat vendor cost. Managed alternatives (Clerk/Auth0) are a cost decision. |
| Money math | Integer minor units + `decimal.js` for rates | No floating-point money errors. |
| Testing | Vitest (unit), Testcontainers (DB integration), recorded HTTP fixtures for adapters, Playwright (E2E) | See §7. |
| Local dev | Docker Compose (Postgres, Redis, Mailpit) | Free, reproducible. |
| CI | GitHub Actions: lint, typecheck, test, build, dependency + secret scanning | Free tier for this repo size. |
| Hosting | **Decision D5** (not chosen until approved) | |

### Core data model (initial)
- `organizations`, `users`, `memberships(role)` — individual resellers are a one-person org; businesses have teams.
- `products` (canonical) + `product_identifiers` (GTIN-14 normalized, with original type UPC/EAN/ISBN/MPN) — one product, many codes.
- `retailers`, `retailer_locations` (country, store ID), `retailer_offers` (price, currency, stock status, source, fetched_at).
- `marketplaces` (e.g., `EBAY_US`, `EBAY_GB`, `EBAY_DE`), `marketplace_snapshots` (active listing count, price distribution, source, fetched_at) — **active vs sold are separate, explicit types**.
- `price_history` (append-only, partitioned by month).
- `fee_schedules` (marketplace, category rules, effective_from/to, source_url, version).
- `fx_rates` (date, base, quote, rate, source).
- `profit_calculations` (inputs + schedule version + FX used → outputs; reproducible).
- `sourcing_leads`, `watchlists`, `alerts`.
- `inventory_items` (cost basis, location, condition, status), `sales` (gross, actual fees, shipping, net), `connected_accounts` (encrypted OAuth tokens).
- `audit_log`.

---

## 5. Phased delivery plan

Each phase ends with working, tested software, a short demo, and an ADR/changelog entry. Phases are sized for incremental review; I'll stop for your sign-off at each phase boundary.

### Phase 0 — Foundations
- Restructure repo per D1 (marketing site moved so it can't publish app code; Netlify config updated and verified).
- Monorepo scaffold, lint/format, strict TypeScript, Vitest, Docker Compose, GitHub Actions CI.
- `docs/adr/` with ADRs for stack, money model, tenancy, data provenance.
- `.env.example`, secrets policy, `SECURITY.md`.
- **Exit:** `pnpm test` and CI green on an empty-but-wired app.

### Phase 1 — Domain core (no external APIs)
- `money`: currency-safe arithmetic, rounding rules per currency, formatting per locale.
- `product-identity`: UPC-A/E, EAN-8/13, GTIN-14, ISBN-10/13 parsing, check-digit validation, normalization to GTIN-14. Exhaustive unit tests.
- `profit-engine`: buy cost, retailer tax, marketplace fees, payment/processing fees, shipping, packaging, promoted-listing %, FX → profit, margin, ROI, break-even sale price. Property-based tests.
- `fee-schedules`: data format + an **eBay US** schedule entered from eBay's published fee pages with source URLs and effective dates (I'll ask you to spot-check it).
- **Exit:** calculator logic 100% unit-covered; documented assumptions.

### Phase 2 — MVP app (useful with zero paid data)
- Auth, orgs/teams, roles, 2FA, tenant isolation via Postgres RLS (with tests proving cross-tenant reads fail).
- Barcode scanner PWA (camera + manual entry), product lookup/creation.
- Manual sourcing entry: user records retailer, store, price, quantity seen.
- Profit calculator UI, saved calculations, sourcing leads list.
- i18n framework (en-US first, structure for others), currency/country preferences.
- **Exit:** a reseller can scan an item in a store, enter the shelf price, and get a labeled profit estimate.

### Phase 3 — eBay integration (free developer tier)
- eBay developer keyset (you create the account; I never see your password — keys go in env/secrets).
- Application-token client with rate-limit budgeting, caching, retries, recorded-fixture tests.
- GTIN/keyword lookups → active-listing comps: count, min/median/max asking price, condition mix, seller count, shipping options — clearly labeled **"active listings"**.
- Competition score derived only from real fields.
- Marketplace Account Deletion webhook (required for production keys).
- Apply for Marketplace Insights access in parallel (sold data) — feature-flagged until granted.
- **Exit:** scan → real eBay active comps → profit estimate.

### Phase 4 — Retailer adapter framework + Home Depot
- `RetailerAdapter` interface (search, getOffer by SKU/GTIN, store availability, capabilities declaration).
- `ManualRetailerAdapter` (default, always available).
- Home Depot adapter implemented using the option you approve in D3; disabled by a feature flag until then. Terms/legal review recorded in an ADR.
- Price history storage and charts (only real observations).
- **Exit:** retailer price records with provenance; history view.

### Phase 5 — Monitoring & alerts
- Watchlists, scheduled refresh jobs respecting API quotas, price-drop / margin-threshold alerts (email + in-app; push later).
- **Exit:** user is notified when a watched item crosses their margin threshold, based on real refreshed data.

### Phase 6 — Inventory & sales
- Inventory (cost basis, lots, location, condition, status), manual sale entry, CSV import/export.
- eBay Sell API connection (user OAuth): import orders and **actual fees/payouts** from Finances API; reconcile against estimates to show estimate accuracy.
- Reports: realized profit, ROI, sell-through, aging inventory, per-marketplace/per-retailer performance.
- **Exit:** end-to-end "sourced → listed → sold → actual profit" for eBay sellers.

### Phase 7 — Opportunity discovery
- Opportunity feed combining retailer offers × marketplace comps × user's fee profile; transparent scoring (each factor shown); filters by country, category, ROI, competition, capital required.
- Only computed from data actually collected; empty states when data is insufficient.

### Phase 8 — Commercialization
- Plans/entitlements, usage metering (lookups count against API quotas), Stripe billing (**requires approval**), admin console, support tooling, Terms of Service / Privacy Policy (lawyer-reviewed).

### Phase 9 — International expansion
- Additional eBay marketplaces (UK, DE, CA, AU…) with their fee schedules, VAT/GST rules, locales, translations.
- Cross-border calculator: FX, shipping zones, duties as configurable estimates.
- Additional retailers per country via the same adapter interface; additional marketplaces (e.g., Amazon SP-API, Walmart, Mercari) via a `MarketplaceAdapter` interface.

### Phase 10 — Hardening & launch
- Security review & dependency audit, penetration test (paid → approval), load test, backups + restore drill, observability (logs, metrics, error tracking), incident runbook, data retention jobs.

---

## 6. Security & data protection

- **Secrets:** never committed; env vars locally, managed secret store in production. Secret scanning in CI.
- **OAuth tokens** (eBay user accounts): encrypted at rest with envelope encryption (per-environment key, rotation documented); minimal scopes; revocable by user.
- **Tenancy:** org ID on every row + Postgres RLS + authorization checks in the API; automated cross-tenant tests.
- **AppSec:** Zod validation on every input, parameterized queries only, CSRF protection, strict CSP, secure cookies, rate limiting, audit log of sensitive actions, 2FA.
- **Privacy:** data minimization; GDPR/UK GDPR/CCPA-ready (export & delete account data, documented retention); honor eBay account-deletion notifications; data residency considered before EU launch.
- **Business data:** users' sourcing leads and margins are never shared across tenants or used for aggregate features without explicit opt-in and anonymization (decision for later).
- **Supply chain:** pinned dependencies, lockfile, Dependabot/Renovate, minimal dependency footprint.

---

## 7. Testing strategy

| Layer | Approach |
|---|---|
| Domain (money, GTIN, profit, fees) | Unit + property-based tests; known-answer tests from published check-digit specs and hand-worked fee examples. |
| Database | Integration tests against real Postgres (Testcontainers); RLS isolation tests. |
| Integrations | Contract tests on **recorded real responses** (sanitized) — never invented payloads; scheduled live smoke test against sandbox/production with low quota usage. |
| API | Request-level tests incl. authz negative cases. |
| UI | Component tests + Playwright E2E for critical flows (sign-up, scan, calculate, save, connect eBay). |
| Non-functional | Lint, typecheck, dependency audit, bundle size, accessibility checks in CI. |

Definition of done for every feature: tests pass in CI, docs/ADR updated, no unlabeled estimates, no secrets, reviewed diff.

---

## 8. Risks & technical limitations

| Risk | Impact | Mitigation |
|---|---|---|
| No official Home Depot API | Can't legitimately automate HD prices/stock without a vendor or partnership | Manual + scan-first MVP; adapter isolation; vendor/legal decision (D3); pursue official partnership/affiliate channels. |
| eBay sold-price data restricted | Can't show historical sold prices at launch | Clear "active listings" labeling; apply for Marketplace Insights; use user's own sales history once connected. |
| API quotas | Lookups per day are capped per app, shared across all users | Caching with TTL, per-plan lookup limits, queue-based refresh, request quota increases from eBay. |
| eBay license / data terms | Storage, display, or caching rules could limit features | Legal review of eBay API License Agreement before production; design caching to be configurable. |
| Fee accuracy | Fees change; category/store specifics vary | Versioned schedules, source links, "estimate" labels, reconciliation with actual Finances data. |
| Local store pricing variance | Shelf price differs by store/region/clearance | Store-level offers, user-entered observed prices, timestamps. |
| International tax/duties | Complex and changing | Configurable rules, "estimate, not tax advice" labeling, country-by-country rollout. |
| Brand overlap | Platform vs. existing SMI AI Solutions agency site | Decision D1/D2. |

---

## 9. Decisions needed from you before Phase 0

- **D1 — Repo layout.** *Recommended:* turn this repo into a monorepo, move the marketing site to `apps/marketing-site/` and point Netlify at it (prevents app code from being published). Alternative: create a new dedicated repo for the platform (you'd need to create it and grant access).
- **D2 — Product name/brand.** Under SMI AI Solutions branding, or a separate product name?
- **D3 — Home Depot data source.** (a) manual/scan only at launch *(recommended to start)*; (b) a paid third-party data vendor after ToS/legal review; (c) pursue an official partnership/affiliate data feed. I won't sign up for any vendor without your approval.
- **D4 — Target users at launch.** Individual resellers first (simpler), or teams/businesses from day one? (Data model supports both either way.)
- **D5 — Hosting (later, needs approval when we deploy).** Options with free/cheap tiers: Vercel/Netlify (web) + Neon/Supabase (Postgres) + Upstash (Redis), or a single VPS/Fly.io/Render. No cost until we deploy beyond local.
- **D6 — Launch countries.** Recommended: US first (eBay US + Home Depot US), with UK/CA as the first expansion; schema is international from Phase 0 regardless.
- **D7 — Accounts you'll create.** eBay Developer Program account (free) needed by Phase 3. You keep ownership of all accounts and keys.

### Items that will cost money (none incurred without explicit approval)
Production hosting/DB/Redis beyond free tiers · Home Depot data vendor · UPC database paid tier · carrier/shipping-rate aggregator · Stripe fees (per transaction) · transactional email beyond free tier · error tracking/monitoring beyond free tier · legal review (ToS, privacy, eBay license) · penetration test · domain(s).

---

## 10. Immediate next step after approval

Phase 0 on branch `claude/sweet-hamilton-25mxob`: repo restructure per D1, monorepo scaffold, CI, Docker Compose, ADR-001..004. Then Phase 1 domain packages with full tests. I'll report back at the end of each phase with what was built, test results, and any newly discovered limitations.

---

### Sources consulted (2026-11-29)
- eBay Finding API `findCompletedItems` reference (deprecated/decommissioned): https://developer.ebay.com/DevZone/finding/CallRef/findCompletedItems.html
- eBay community: Finding & Shopping API decommission notice: https://community.ebay.com/t5/Traditional-APIs-Search/Alert-Finding-API-and-Shopping-API-to-be-decommissioned-in-2025/m-p/34517184
- eBay Browse API overview: https://developer.ebay.com/api-docs/buy/browse/static/overview.html
- eBay Browse `item_summary/search`: https://developer.ebay.com/api-docs/buy/browse/resources/item_summary/methods/search
- eBay Marketplace Insights `item_sales/search`: https://developer.ebay.com/api-docs/buy/marketplace-insights/resources/item_sales/methods/search
- Third-party Home Depot data (no official API stated): https://apify.com/api/home-depot-api, https://brightdata.com/products/web-scraper/homedepot/price

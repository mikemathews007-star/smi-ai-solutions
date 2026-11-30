# Global Retail Arbitrage Intelligence Platform — Development Plan

Version: **2** (incorporates owner decisions D1–D4)
Status: plan approved in direction; **repo migration awaiting go-ahead** (see `MIGRATION_PLAN.md`).
Date: 2026-11-29

---

## 0. Decision log

| ID | Decision | Consequence in this plan |
|---|---|---|
| D1 | **Monorepo in this repository.** Marketing site moves to `apps/marketing-site/`; structure supports multiple apps and shared packages. Preserve existing site functionality. | §4.1 layout; `MIGRATION_PLAN.md`; Phase 0a. |
| D2 | **Separate product brand.** SMI Solutions LLC is the parent company. Final name, logo and visual identity are deferred until the MVP works. Branding must be configurable. | §4.3 `packages/brand`; codename `ARBITRAGE_PLATFORM` in code; no product name is hard-coded in UI strings. |
| D3 | **Home Depot: manual entry, barcode scanning, and user-submitted prices first.** Architecture ready for an authorized vendor or an official partnership. No unauthorized scraping; no assumed live inventory. | §4.4 adapter model with an authorization gate; §5 `price_observations`; stock defaults to `unknown`. |
| D4 | **Individuals and businesses from day one.** Individual-friendly UX; multi-tenant organizations, memberships and RBAC built in from the start. Advanced team management comes later. | §5 tenancy schema; §4.5 RBAC; Phase 2 (personal org auto-created, team UI hidden); Phase 6b (team management). |
| S1 | **Stack evaluated** (`architecture/STACK_EVALUATION.md`): Next.js + TypeScript + Supabase (Postgres, Auth, Storage) + Vercel (web tier) + Stripe. Auth moves from Auth.js to **Supabase Auth**; migrations are **plain SQL** (not Drizzle) so RLS/triggers are reviewed directly; workers stay off Vercel (Postgres-native queue to be evaluated before adding Redis). | Pending approval of the paid plans when needed. |
| S2 | **Global database implemented and tested** (`architecture/DATABASE.md`, `packages/db`, 8 migrations, 106 tests on PostgreSQL 16). | Schema work from Phases 1–8 is front-loaded; app phases build on it. |
| S3 | **Application foundation built** (`architecture/APP.md`): Next.js app with Supabase Auth (local: open-source Supabase Auth server + Mailpit), onboarding, dashboard, settings, multi-business. Tested with 72 E2E tests on two phone sizes and desktop. | Covers Phase 2's account/onboarding scope. Scanner, sourcing and eBay remain. |
| S4 | **Retailer integration framework + Home Depot US** (`architecture/RETAILERS.md`): adapters, resilient HTTP (rate limits, retries, circuit breaker, caching), licensed-feed importer gated by DB authorizations, Sourcing UI (record prices, stores, search, price history, honest inventory labels). No Home Depot API exists; automated HD data awaits an approved licensed feed. | Delivers Phase 4. Next adapter candidate: Best Buy official API (needs your key + terms check). |
| S5 | **Marketplace intelligence + eBay** (`architecture/MARKETPLACES.md`): eBay APIs researched against published specs; active listings (Browse), competition, shipping, demand indicators, fee estimates from user settings, actual sales, market price history; four price kinds kept separate. Sold prices need eBay's limited-release Marketplace Insights approval. | Needs your eBay keyset + network access to api.ebay.com for live use. |
| S6 | **International profit calculator** (`architecture/PROFIT.md`): exact multi-currency engine (`packages/profit`), break-even and max purchase price solvers, sensitivity grid, immutable estimate snapshots with exchange rates, estimate vs actual separation. | FX feed (ECB) blocked here; users enter rates until ingestion runs. |
| S7 | **Global sourcing intelligence** (`architecture/SOURCING.md`): opportunities feed with country/retailer/category/marketplace/profit/ROI/source/status/location filters; evidence-weighted ranking (`packages/sourcing`) that never ranks without recorded buy and resale evidence; discoveries (private or anonymous community) with confirm/dispute/sold-out verification; watchlists with price-drop, target and community alerts; in-app notifications. | Verified prices need an approved licensed feed; sell-through needs eBay sold-data approval. |
| S8 | **Inventory & business management** (`architecture/INVENTORY.md`): multi-line purchases with landed-cost allocation, lots with condition/location/listing status, stock ledger, sales with actual fees and realized profit, reports (inventory value, money invested, revenue, realized profit, ROI, unsold ageing, best products) with projections kept separate, team invitations and role management. Migration 0014 adds private products and fixes `sale_profit` so sales without a cost basis are not counted as profit. | eBay order/fee sync needs keys + seller consent; emailed invitations need an email provider (cost decision). |
| S9 | **Subscriptions + localization foundation** (`architecture/BILLING.md`, `architecture/LOCALIZATION.md`): Stripe evaluated (recommended: Billing + Checkout + Customer Portal); plans/prices/limits/features as data (seed file, prices are unapproved hypotheses); DB-enforced limits and feature gates; trials, upgrades (prorated), period-end downgrades blocked when usage exceeds the target, cancel/resume, billing history; Stripe adapter + signed webhooks verified against SDK types; development simulator. Live billing locked behind `BILLING_LIVE_APPROVED` + per-price approval. UI in en-US/en-GB/en-CA/en-AU/de-DE with regional spelling, tax terms, Intl formatting and comma-decimal input. | Needs owner decisions: Stripe account, local-currency prices, tax approach, German translation review. |
| S10 | **QA review / launch readiness** (`LAUNCH_READINESS.md`): verdict NOT READY for public launch (7 blockers: privacy/GDPR features, eBay account-deletion endpoint, live eBay, production email, hosting+CI, Supabase auth FK migration, German review). Fixed during review: QA-01 reporting-currency lock (migration 0016), QA-02 PostCSS advisories, QA-03 CSP for Stripe, QA-04 HttpOnly session cookies, QA-05 /sourcing 10 s → 0.3 s, QA-06 inventory totals beyond 300 lots. | Owner decisions listed in the report. |
| D5–D7 | Open: hosting, launch countries (recommended: US first, then UK/CA), eBay developer account. | Needed by Phases 3 and 8. |

---

## 1. Repository assessment (unchanged from v1)
- **Greenfield.** The repo contains only the static SMI AI Solutions marketing site, deployed on Netlify with `publish = "."`.
- **Important:** the existing site sells SMI's *agency services* (AI receptionists, websites). It is not a marketing site for the arbitrage product. Under D2, the product will later get its own landing site (`apps/product-site`, deferred until branding is final), while `apps/marketing-site` remains SMI Solutions' agency site.

---

## 2. Verified external constraints (unchanged from v1, summarized)
- **eBay Browse API:** active listings only; can search by `gtin` (UPC confirmed; EAN/ISBN to be verified) or by keyword; daily per-app call quota.
- **eBay sold data:** Finding API decommissioned (Feb 2025); Marketplace Insights is restricted and needs approval. **We will not label asking prices as sold prices.**
- **eBay Sell APIs:** need the user's own OAuth consent; they provide the user's real orders, fees and payouts.
- **eBay production requirements:** keys require the Marketplace Account Deletion webhook; data terms need legal review.
- **Home Depot:** no official public API was found. Per D3, we use no scraping and no assumed live inventory.
- **Barcodes:** a ZXing-based decoder in the PWA (the browser's `BarcodeDetector` is unavailable on iOS Safari), with manual entry as a fallback.
- **Fees, FX, tax:** versioned estimates with sources, reconciled against actual eBay fees once the user connects their account.

Sources are listed at the end.

---

## 3. Product principles
1. **No fabricated data.** Every price and listing record carries `source_type`, `source_ref`, `observed_at`/`fetched_at`, `currency` and `country`. Missing data is shown as "unknown". Synthetic fixtures exist only in tests and dev seeds, flagged with `is_synthetic = true` and blocked in production by a DB check plus an environment guard.
2. **Estimates are labeled** with the fee schedule version, FX rate and assumptions.
3. **Adapters, not hard-coding.** The domain layer never names Home Depot or eBay.
4. **International from day one:** minor-unit money with ISO-4217 currency, ISO-3166 country, BCP-47 locale, IANA timezone.
5. **Tenant isolation and least privilege.**
6. **Brand-neutral code.** All user-visible product names, logos and colors come from brand config (D2).
7. **No spending without approval.**

---

## 4. Architecture

### 4.1 Monorepo layout (D1)

```
apps/
  marketing-site/   SMI Solutions agency site (static, no build) — migrated as-is
  web/              Platform: Next.js PWA — UI + API route handlers        (Phase 0b/2)
  worker/           Background jobs: refresh, alerts, sync, FX (BullMQ)    (Phase 3)
  product-site/     Product landing page                                    (deferred, after branding)
packages/
  config/           shared tsconfig, ESLint, Prettier, Vitest presets
  brand/            brand config + design tokens (name, logo, colors, legal entity)
  ui/               shared React components consuming brand tokens
  i18n/             message catalogs, locale/currency formatting
  core/             pure domain: money, product-identity (GTIN), profit-engine,
                    fee-schedules, opportunity-scoring, permissions
  db/               Drizzle schema, SQL migrations, RLS policies, seed (synthetic, dev only)
  integrations/     adapter interfaces + implementations:
                      retailer-manual, retailer-homedepot (gated), marketplace-ebay, fx-ecb
  testing/          test utilities, Testcontainers helpers, recorded-fixture loader
docs/
  DEVELOPMENT_PLAN.md · MIGRATION_PLAN.md · adr/
.github/workflows/  CI (per-package, Turborepo-cached)
```

Dependency rules, enforced by ESLint boundaries:
- `core` depends on nothing internal.
- `integrations` and `db` may depend on `core`.
- `apps/*` may depend on any package.
- Packages never depend on apps.
- `marketing-site` depends on nothing and has no build step.

### 4.2 Runtime architecture

```
 Browser / phone ── Next.js PWA (apps/web) ── API route handlers (tRPC + Zod)
                                                  │  authz: requirePermission(org, perm)
                                                  │  tenant context → SET app.org_id
                ┌─────────────────────────────────┼─────────────────────────────┐
                ▼                                 ▼                             ▼
        PostgreSQL 16 (RLS)               Redis (queues, cache,        apps/worker (BullMQ)
        packages/db                        rate-limit budgets)          → packages/integrations
                                                                          (eBay, FX, retailer adapters)
```

**Stack** (unchanged from v1): TypeScript, pnpm + Turborepo, Next.js App Router + Tailwind, tRPC/Zod, PostgreSQL + Drizzle, BullMQ/Redis, Auth.js with TOTP 2FA, Vitest/Testcontainers/Playwright, Docker Compose for local development, GitHub Actions for CI. All of these cost $0 for development.

### 4.3 Configurable branding (D2)
`packages/brand` exports one typed config, selected by the `BRAND_ID` environment variable:

```ts
// shape only — values are placeholders until branding is decided
export interface BrandConfig {
  productName: string;          // e.g. "Arbitrage Platform" (placeholder)
  shortName: string;            // PWA short name
  legalEntity: string;          // "SMI Solutions LLC"
  supportEmail: string;
  domains: { app: string; marketing?: string };
  logo: { light: string; dark: string; mark: string }; // asset paths
  tokens: { color: Record<string, string>; radius: ...; font: ... }; // → CSS variables
}
```

- The UI reads colors only through CSS variables generated from `tokens`. There are no literal brand hex values in components.
- The product name appears in i18n messages via an interpolated `{productName}`, never hard-coded.
- The PWA manifest, email templates, page `<title>` and legal footer are all generated from the config.
- **Rebranding means:** add a new brand file plus logo assets and change `BRAND_ID`. No component edits. A CI test greps the UI packages for hard-coded product names and brand hex values.

### 4.4 Retailer integration architecture (D3)

```ts
interface RetailerAdapter {
  id: string;                         // "manual", "homedepot-us", ...
  capabilities: {
    priceLookup: boolean;  storeLevelPrice: boolean;
    stockStatus: boolean;  search: boolean;  gtinLookup: boolean;
  };
  authorization: { kind: 'none' | 'vendor' | 'partner'; agreementRef?: string };
  lookup(q: OfferQuery): Promise<RetailerObservation[]>;
}
```

- **`manual` (always on):** wraps user submissions. Has no network access.
- **`homedepot-us`:** at launch it is a *catalog record only* (name, country, currency, store-ID format, SKU/Internet # formats) with **no automated fetching**. A future vendor- or partner-backed implementation plugs in here.
- **Authorization gate:** the adapter registry refuses to enable any automated adapter unless the `retailer_integrations` row has `authorization_status = 'approved'`, an `agreement_ref`, and an ADR. This is enforced in code and covered by a test.
- **Stock:** stored as `in_stock | limited | out_of_stock | unknown`, defaulting to `unknown`. A user's "I saw N on the shelf" is stored as an observation with a timestamp, never as live inventory.

### 4.5 Tenancy and permissions (D4)
- **Every user belongs to at least one organization.** Signing up creates a **personal organization** (`kind = 'individual'`) with the user as `owner`. The UI hides organization concepts until the user invites someone or converts to a business. Individual UX, business-ready data.
- **Built-in roles:** `owner`, `admin`, `manager`, `member`, `viewer`.
- **Permissions** are fine-grained strings mapped to roles in `packages/core/permissions` (versioned in code), for example:
  - `sourcing.read`, `sourcing.write`
  - `inventory.read`, `inventory.write`
  - `sales.read`
  - `financials.read` (cost basis, profit)
  - `integrations.manage`, `members.manage`, `billing.manage`, `org.delete`
- **Two layers of enforcement:**
  1. API middleware `requirePermission`.
  2. Postgres RLS on `org_id`, using a per-request `SET LOCAL app.org_id`. The app's DB role has no `BYPASSRLS`.
- **Later (Phase 6b):** custom roles, invitations UI, per-member activity, ownership transfer, multiple organizations per user via an org switcher. The schema supports all of these from Phase 2.

---

## 5. Database design (initial schema)

Conventions:
- Primary keys are UUIDv7. Times are `timestamptz` in UTC.
- Money is stored as `bigint` minor units plus a `char(3)` currency.
- Every tenant-owned table has `org_id NOT NULL` + an RLS policy + an `(org_id, …)` index.
- Rows have `created_at`/`updated_at`; sensitive tables use soft delete.

### Identity and tenancy
| Table | Key columns |
|---|---|
| `users` | id, email (citext, unique), name, locale, timezone, default_currency, totp_secret_enc, created_at |
| `auth_accounts`, `sessions`, `verification_tokens` | Auth.js standard tables |
| `organizations` | id, name, **kind** (`individual`/`business`), default_country, default_currency, default_marketplace_id, plan_id, created_by |
| `memberships` | org_id, user_id, **role**, status (`active`/`invited`/`suspended`), invited_by, joined_at — unique (org_id, user_id) |
| `invitations` | org_id, email, role, token_hash, expires_at, accepted_at *(UI in Phase 6b)* |
| `org_settings` | org_id, fee_profile (eBay store tier, promoted %, etc.), tax settings, alert defaults |
| `audit_log` | org_id, actor_user_id, action, entity, entity_id, metadata jsonb, ip_hash, at — append-only |

### Reference / global (not tenant-owned; read-only to app role)
| Table | Key columns |
|---|---|
| `countries`, `currencies` | ISO codes, minor-unit exponent |
| `retailers` | id, slug, name, country, currency, identifier_formats jsonb |
| `retailer_locations` | retailer_id, external_store_id, name, address, country, timezone |
| `retailer_integrations` | retailer_id, adapter_id, **authorization_status** (`none`/`pending`/`approved`/`revoked`), agreement_ref, capabilities jsonb, enabled |
| `marketplaces` | id (`EBAY_US`, `EBAY_GB`…), platform, country, currency, site_url |
| `fee_schedules` | marketplace_id, version, effective_from/to, rules jsonb, **source_url**, verified_by, verified_at |
| `fx_rates` | date, base, quote, rate numeric(20,10), source |

### Products
| Table | Key columns |
|---|---|
| `products` | id, title, brand, model, category_hint, image_url, created_from (`scan`/`manual`/`ebay`) — global canonical catalog |
| `product_identifiers` | product_id, **gtin14** (normalized, unique), original_type (`UPC_A`/`UPC_E`/`EAN_8`/`EAN_13`/`ISBN_10`/`ISBN_13`/`GTIN_14`), original_value |
| `retailer_products` | product_id, retailer_id, retailer_sku, retailer_url — unique (retailer_id, retailer_sku) |
| `org_products` | org_id, product_id, custom_title, notes, tags — the org's private view of a product |

### Pricing observations (D3)
| Table | Key columns |
|---|---|
| `price_observations` | id, **org_id**, product_id, retailer_id, location_id (nullable), price_minor, currency, regular_price_minor, is_clearance, **stock_status** default `unknown`, quantity_seen, **source_type** (`user_submitted`/`receipt`/`vendor`/`partner_feed`/`import`), source_ref, submitted_by, observed_at, photo_ref, **visibility** (`private`/`org`), is_synthetic. Partitioned by month. |

Observations are private to the organization by default. Community or shared pricing is not planned. If ever added, it requires explicit opt-in, an anonymization design and a new ADR.

### Marketplace data
| Table | Key columns |
|---|---|
| `marketplace_snapshots` | id, product_id, marketplace_id, **kind** (`active`/`sold`), query (gtin/keyword), listing_count, price_min/p25/median/p75/max_minor, currency, seller_count, condition_breakdown jsonb, fetched_at, source (`ebay_browse`/`ebay_insights`), raw_ref, expires_at |
| `marketplace_listings_sample` | snapshot_id, external_item_id, price_minor, shipping_minor, condition, seller_feedback — short retention, subject to eBay terms |

### Analysis
| Table | Key columns |
|---|---|
| `profit_calculations` | org_id, product_id, inputs jsonb, fee_schedule_id, fx_rate_ids, outputs (profit, margin_bps, roi_bps, breakeven) — reproducible |
| `sourcing_leads` | org_id, product_id, observation_id, best_calculation_id, status (`new`/`watching`/`bought`/`passed`), assigned_to |
| `watchlists`, `watchlist_items` | org_id, product_id, target_margin_bps, target_buy_price_minor |
| `alerts`, `alert_events` | org_id, rule jsonb, channel, last_triggered_at / event payload, delivered_at |

### Inventory and sales
| Table | Key columns |
|---|---|
| `inventory_lots` | org_id, product_id, quantity, unit_cost_minor, currency, purchased_at, retailer_id, location_id, receipt_ref |
| `inventory_items` | org_id, lot_id, condition, storage_location, status (`in_stock`/`listed`/`sold`/`returned`/`written_off`) |
| `listings` | org_id, inventory_item_id, marketplace_id, external_listing_id, list_price_minor, status |
| `sales` | org_id, listing_id, sold_at, gross_minor, shipping_charged_minor, **actual_fees_minor**, shipping_cost_minor, tax_minor, net_minor, currency, source (`manual`/`ebay_sync`) |
| `connected_accounts` | org_id, provider, external_user_id, scopes, **access/refresh tokens encrypted** (envelope), expires_at, connected_by |

### Platform
| Table | Key columns |
|---|---|
| `plans`, `subscriptions`, `usage_counters` | Phase 8 (Stripe; requires approval) |
| `feature_flags` | key, scope (global/org), enabled |
| `jobs_log` | job, status, error — operational, not tenant data |

---

## 6. Development roadmap

Every phase ends with tests passing in CI, an updated ADR/changelog, a demo summary, and **a stop for your sign-off**.

| Phase | Scope | Exit criteria |
|---|---|---|
| **0a. Repo migration** | Per `MIGRATION_PLAN.md`: move the site to `apps/marketing-site/` with checksum and screenshot verification. | Site files byte-identical; screenshots match; one revertible commit. |
| **0b. Monorepo foundations** | pnpm + Turborepo, `packages/config`, strict TypeScript, ESLint boundaries, Vitest, Docker Compose (Postgres, Redis, Mailpit), GitHub Actions (lint, typecheck, test, HTML/link check for the marketing site, secret scan), `.env.example`, `SECURITY.md`, ADRs 001–006 (monorepo, money, tenancy/RLS, provenance, branding, retailer authorization gate). | CI green; `pnpm dev` starts an empty web app. |
| **1. Domain core** | `packages/core`: money, GTIN parsing/validation/normalization, profit engine, fee-schedule format plus an eBay US schedule (sourced and dated; spot-checked by you), permission map. `packages/brand`: config and token pipeline. | 100% unit coverage of the calculator and GTIN logic; property-based tests. |
| **2. MVP (individual-first)** | Auth plus 2FA; auto-created personal org; memberships/RBAC/RLS live, with team UI hidden; scanner PWA; product creation and lookup; manual price observations (store, price, clearance, quantity seen, photo optional); calculator UI; saved calculations; sourcing leads; i18n scaffolding; country/currency preferences. | A user can scan, enter a shelf price and get a labeled profit estimate. Cross-tenant access tests fail closed. |
| **3. eBay active comps** | Browse API client (app token, quota budgeting, cache, recorded real fixtures); GTIN/keyword comps labeled "active listings"; competition metrics; account-deletion webhook; `apps/worker`. Apply for Marketplace Insights. | Scan → real eBay active comps → profit estimate. |
| **4. Retailer framework** | Adapter registry and authorization gate; `manual` adapter; Home Depot catalog record (no fetching); store locations; price history charts from real observations; CSV import of observations and receipts. | Gate test proves no automated adapter runs without approval. |
| **5. Monitoring and alerts** | Watchlists, scheduled eBay comp refresh, margin/price alerts (email and in-app). | Alerts fire from real refreshed data. |
| **6a. Inventory and sales** | Lots/items/listings/sales; eBay Sell API OAuth sync; actual fees from the Finances API; estimate-vs-actual reconciliation; reports. | Sourced → sold → real profit, end to end. |
| **6b. Team management** | Invitations, role changes, org switcher, convert individual → business, member activity view, ownership transfer; custom roles optional. | Business onboarding works for multiple users. |
| **7. Opportunity discovery** | Transparent scoring across observations × comps × the org's fee profile; filters; empty states when data is insufficient. | Every score shows its contributing factors and data age. |
| **8. Commercialization** | Plans, entitlements, usage metering, Stripe *(approval)*, admin console, ToS/Privacy *(legal review)*. Product branding finalized → `apps/product-site`. | Paid sign-up works in test mode. |
| **9. International** | eBay UK/DE/CA/AU fee schedules, VAT/GST rules, translations, cross-border calculator; additional retailers/marketplaces via adapters. | First non-US marketplace live. |
| **10. Hardening and launch** | Security review, pen test *(approval)*, load test, backups and restore drill, observability, runbooks, retention jobs. | Launch checklist complete. |

---

## 7. Security and data protection
- **Secrets:** never committed; CI secret scanning; a managed secret store in production.
- **OAuth tokens:** envelope-encrypted, with minimal scopes, and revocable.
- **Tenancy:** RLS plus API authorization, with automated cross-tenant tests in every phase.
- **AppSec:** Zod validation, parameterized SQL, CSRF protection, strict CSP, secure cookies, rate limiting, audit log, 2FA.
- **Privacy:** GDPR/UK GDPR/CCPA-ready (data export and deletion), documented retention, eBay account-deletion handling.
- **Business data:** price observations and margins stay private to the organization; there is no cross-tenant use without opt-in.
- **Supply chain:** lockfile, pinned dependencies, Renovate/Dependabot.

## 8. Testing strategy
- **Domain logic:** unit and property-based tests.
- **Database:** Testcontainers against real Postgres, including RLS tests.
- **Integrations:** contract tests on *recorded real, sanitized responses* only.
- **API:** tests covering authorization negative cases.
- **End to end:** Playwright for critical flows.
- **Marketing site:** checksum and screenshot regression for the migration; HTML validation and link check in CI.

## 9. Risks and limitations
- **Home Depot:** no API. Handled by user-submitted data and the authorization gate.
- **eBay sold data:** restricted. Shown as "active listings" until Insights access is granted.
- **API quotas:** caching, per-plan limits, quota-increase requests.
- **eBay license terms:** legal review before production.
- **Fee drift:** versioned schedules reconciled against actual fees.
- **Store price variance:** observations are tied to a store and timestamped.
- **International tax:** estimates with clear labeling.
- **Netlify misconfiguration during migration:** see `MIGRATION_PLAN.md` R1.
- **Low data density early on:** observations are private per org, so a new user starts with no history. The UX is designed around the user's own scans, and this is accepted as a trade-off for data privacy.

## 10. Items that cost money (none without approval)
- Production hosting, database and Redis
- Home Depot data vendor or partnership
- Paid UPC database tier
- Shipping-rate aggregator
- Stripe fees
- Email and monitoring beyond free tiers
- Legal review
- Penetration test
- Domains and product branding

---

### Sources (checked 2026-11-29)
- https://developer.ebay.com/DevZone/finding/CallRef/findCompletedItems.html
- https://community.ebay.com/t5/Traditional-APIs-Search/Alert-Finding-API-and-Shopping-API-to-be-decommissioned-in-2025/m-p/34517184
- https://developer.ebay.com/api-docs/buy/browse/static/overview.html
- https://developer.ebay.com/api-docs/buy/browse/resources/item_summary/methods/search
- https://developer.ebay.com/api-docs/buy/marketplace-insights/resources/item_sales/methods/search
- https://apify.com/api/home-depot-api

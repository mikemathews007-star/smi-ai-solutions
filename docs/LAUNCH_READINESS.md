# Launch-Readiness Report — Global Retail Arbitrage Intelligence Platform

Review date: 2026-11-30 · Branch `claude/sweet-hamilton-25mxob` · Environment: local development stack (PostgreSQL 16, Supabase Auth/GoTrue, Next.js 15 production build, mock eBay API). **Nothing was deployed publicly and no paid service was activated.**

## Verdict: **NOT READY for public launch**
The core product works end to end and passed every automated test, but there are launch blockers (§1). Several integrations the scenarios depend on are **not supported yet**:
- non-US retailers;
- non-US eBay sites;
- live eBay data;
- live billing.

A private beta with invited US users is feasible once the P0 items are closed.

### 1. Launch blockers (P0)
| # | Blocker | Why it blocks | Owner action |
|---|---|---|---|
| B1 | **No privacy policy, terms of service, account deletion or data export** | UK GDPR and EU GDPR (UK and DE users), Australian Privacy Act and Canadian PIPEDA require a privacy notice and data-subject rights. | Legal review; build deletion/export (est. 2–3 days of engineering). |
| B2 | **eBay Marketplace Account Deletion endpoint not built** | eBay requires it before issuing production keys. | Build the endpoint (small); join the eBay Developers Program. |
| B3 | **eBay never called live** | No API keys, and `api.ebay.com` is blocked in this environment. Only a test mock was used. | Provide keys and network access; verify against eBay's sandbox and production. |
| B4 | **Production email not configured** | Sign-up and password-reset emails need an SMTP provider. Supabase's built-in sender is rate-limited and meant for testing. | Choose a provider (cost, §6). |
| B5 | **No production environment or CI** | No hosted database, no deployment target, no CI pipeline running the 165 E2E and 326 unit/DB tests. | Approve the hosting choice; add CI. |
| B6 | **Supabase-specific migration not written** | `users.id` has no FK to `auth.users`, so deleting a login orphans its data. | Write before deploying to Supabase (small). |
| B7 | **German translation not reviewed** | AI-produced; legal and billing wording must be checked by a native speaker. | Native review. |

## 2. Scenario testing
All four scenarios were run as browser tests on phone (Pixel 7), small phone (375×667) and desktop: **12/12 passed** (`apps/web/e2e/qa-scenarios.spec.ts`). Amounts below are synthetic and were checked by hand.

| Scenario | What works today | What is NOT supported |
|---|---|---|
| **1. US — Home Depot → eBay US** | Record a Home Depot price by link, Internet # or UPC.<br>Pull matched eBay US listings (mock).<br>Resale estimate.<br>Ranked opportunity: $25.02 projected profit.<br>Purchase with 8.25 % tax → landed cost $63.87.<br>Sale on eBay US → realized profit **$21.15**, matching the reports dashboard. | eBay data is from a test mock only (B3).<br>Sold-price history needs eBay Marketplace Insights approval.<br>No Home Depot data feed (manual entry only, by design: D3). |
| **2. Canada → eBay US** | CAD purchase at Home Depot with 13 % HST.<br>Sale in USD on eBay US.<br>The app **requires** a USD→CAD rate rather than assuming one (1.3950 entered).<br>Realized profit **CA$34.09**.<br>Reporting currency locked after records exist (fix QA-01). | **No Canadian retailer integration**: price recording offers Home Depot US only, so Canada has no price history, opportunities or watch alerts from store prices.<br>eBay Canada not enabled.<br>No automatic exchange rates. |
| **3. Australia → international (eBay US)** | AUD purchase of a no-barcode item (private product).<br>International sale on eBay US with USD→AUD rate.<br>Realized profit **A$55.47**. | **eBay Australia not enabled** (shown disabled).<br>No Australian retailers.<br>The new sales form has no buyer-destination country (the Market page form has one).<br>No customs or duty tracking on sales. |
| **4. Germany → European marketplace** | German interface, comma decimals (`39,99`), EUR formatting.<br>Realized profit **16,43 €**. | **No European marketplace is supported**: eBay Germany and all European eBay sites are disabled. The only option is to record the sale as "Other" with the platform name in notes.<br>No German retailers.<br>No VAT logic (margin scheme or reclaimable VAT). |

## 3. Review by area
Status key: ✅ complete and tested · 🟡 partial · ❌ missing.

| Area | Status | Evidence / notes |
|---|---|---|
| Authentication | 🟡 | ✅ Tested end to end: sign-up with email confirmation, sign-in, sign-out, password reset and change, route protection, no account enumeration.<br>✅ Session cookies are now HttpOnly + Secure (fix QA-04).<br>❌ No MFA, email change, social login or breached-password check.<br>❌ Auth emails are English only and need production SMTP (B4). |
| Authorization | ✅ | Five roles from a database permission matrix. All 42 server actions check the active business and permission, or rely on RLS. Owner guards: only owners grant ownership, at least one owner always remains. E2E covers viewer, member, manager and owner. |
| Database security | ✅ | Every public table has RLS and at least one policy. Every SECURITY DEFINER function pins `search_path`. None is executable by PUBLIC or anon. `anon` can read only reference data and the public plan catalogue. Every view uses `security_invoker`. Column-level grants protect tokens and identities. Dedicated `marketplace_writer` and `billing_writer` roles have no tenant access. |
| Row-level security | ✅ | 146 DB tests include cross-tenant isolation for every module: discoveries hide the submitter, private products, billing tables, invitations. |
| Product identification | 🟡 | ✅ GTIN/UPC/EAN check digits; Home Depot Internet #, Store SKU and product links; private products for items without a barcode.<br>🟡 Home Depot number formats are **inferred, not documented** by Home Depot.<br>❌ No camera barcode scanning; no other retailers' identifiers. |
| Retailer integrations | 🟡 | ✅ Framework, Home Depot US adapter, licensed-feed importer gated by authorization records.<br>❌ **No live retailer data source** (no API, feed or partnership).<br>❌ Home Depot Canada and Mexico are listed in the database, but the adapter supports the US only.<br>❌ No UK, AU, CA or DE retailers. |
| Marketplace integrations | 🟡 | ✅ eBay Browse client, analytics, fees from user settings, four price kinds kept separate; verified against eBay's published spec with a mock.<br>❌ Never run live (B3).<br>❌ Marketplace Insights (sold data) needs eBay approval.<br>❌ Account-deletion endpoint (B2).<br>❌ Only eBay US is enabled.<br>❌ No Amazon, Walmart, Etsy or other marketplaces.<br>❌ No order/fee import (seller OAuth). |
| Profit calculations | ✅ | Exact integer-cent engine with break-even and maximum buy price solvers and sensitivity. Four international scenarios were checked against an independent Python implementation. The ranking uses the same engine. |
| Currency conversion | 🟡 | ✅ Exact conversion; stored rate or user-entered rate, never assumed; rate source and date shown.<br>❌ **No automatic rate feed**: the ECB is blocked here and no worker exists, so users enter rates.<br>✅ Changing the reporting currency after records exist is now refused (fix QA-01). |
| Inventory tracking | 🟡 | ✅ Purchases, landed-cost allocation, lots with condition, location and listing status, stock ledger, adjustments, archive.<br>✅ The inventory summary is now correct beyond 300 lots (fix QA-06).<br>❌ No pagination: lists show the latest 300 lots and 200 purchases or sales.<br>❌ No CSV import or export, barcode labels, multi-location transfers, or FIFO/average costing. |
| Sales reporting | 🟡 | ✅ Realized profit, ROI, revenue, invested, inventory value, unsold ageing, best products; projections kept separate; incomplete sales excluded and counted.<br>❌ Business expenses are not deducted (schema only).<br>❌ No CSV export, tax reports or charts. |
| Notifications | 🟡 | ✅ In-app watchlist alerts (price drop, target, community) with an unread badge.<br>❌ No email or push delivery; no notification preferences UI. |
| Subscription permissions | 🟡 | ✅ Plan limits enforced in the database; feature gates; trials; upgrade, downgrade, cancel and resume; billing history. Tested in simulator mode.<br>❌ **Stripe never called** (no account or keys); live billing is locked (by design, awaiting approval).<br>❌ Prices are unapproved hypotheses, USD only; no tax handling. |
| Mobile responsiveness | ✅ | All **31 app routes** checked on three screen sizes: no horizontal scroll, no server errors, no browser console errors (`qa-routes.spec.ts`). All flows tested on phones. |
| Application performance | ✅ (after fix) | Volume test (one business: 2,000 lots, 3,000 sales, 6,000 price observations, 600 products). After fix QA-05, every page loads in **< 1.5 s** (timings in §7). The JS bundle shared by all pages is 102 kB.<br>Not tested: concurrent users, production network latency, cold starts. |
| Localization | 🟡 | ✅ en-US, en-GB, en-CA, en-AU and de-DE; Intl formatting; comma decimals; browser-language negotiation.<br>❌ German not reviewed (B7). Untranslated: auth emails, database reference names, engine errors.<br>❌ US-only address labels in the store form. |

## 4. Security findings
| ID | Severity | Finding | Status |
|---|---|---|---|
| QA-02 | High (build-time) | 4 advisories in PostCSS ≤ 8.5.22, bundled by Next.js 15.5.29 (file read via sourceMappingURL, XSS in stringify). They only touch our own CSS at build time, so they are not exploitable here. | **Fixed**: pnpm override `postcss@8.5.32`. `pnpm audit --prod`: no known vulnerabilities. |
| QA-04 | Medium | Supabase session cookies were readable by JavaScript and lacked `Secure`, which would let any future XSS steal sessions. | **Fixed**: `HttpOnly` + `Secure` in production; E2E asserts that `document.cookie` holds no session. |
| QA-01 | Medium (integrity) | Changing the reporting currency after records exist mixed currencies in totals. | **Fixed**: migration 0016 refuses the change once records exist; DB and E2E tests added. |
| QA-03 | Low | CSP `form-action 'self'` would block the redirect to Stripe Checkout and the Portal after a form post. | **Fixed**: the two Stripe hosts are allowed. |
| QA-08 | Medium | **No application rate limiting** on server actions (price recording, invitations, discoveries). Supabase Auth limits sign-in attempts and eBay lookups have a daily quota, but other writes can be spammed by an authenticated user. | **Open**: add a per-user limiter or platform WAF rules before public launch. |
| QA-09 | Low | Plan limits are checked with a count before insert. Concurrent requests can exceed a limit by a few rows. | Open: acceptable for launch; can use advisory locks later. |
| QA-10 | Low | The `web_app` database role is a member of `billing_writer`, so a compromised web server could edit billing rows. Stripe remains the source of truth. | Open: optional move of webhook processing to a separate service. |
| QA-11 | Low | The marketing site's Netlify config publishes the repo root and blocks internal paths with a **deny-list**. Any new top-level folder would become public. | Open: move the marketing site to `apps/marketing-site` (decision D1, awaiting your approval). |
| QA-12 | Low | Community discovery notes are free text. Users could post personal data despite the on-screen warning. | Open: moderation/reporting process needed. |
| QA-13 | Info | Only membership changes are written to the audit log; there is no audit viewer. | Open. |
| — | Verified OK | Strict CSP with nonces, HSTS, `X-Frame-Options DENY`, `nosniff`, Referrer and Permissions policies, COOP; open-redirect protection; signed Stripe webhooks with mode check and replay protection; no secrets committed; parameterized SQL throughout (user input never interpolated); no `dangerouslySetInnerHTML` except brand CSS; server actions' built-in origin checks (CSRF). | — |

Not performed: external penetration test, dependency licence review, load and concurrency testing, accessibility audit with assistive technology. Recommended before public launch.

## 5. Required API credentials and accounts
| Service | Needed for | Cost to obtain | Status |
|---|---|---|---|
| eBay Developers Program: production keyset (client ID/secret) | Active listings (Browse API) | Free to join | **Missing**; requires B2 |
| eBay Marketplace Insights access | Sold-price history | Approval-based (limited release) | **Missing** |
| eBay seller OAuth (Sell Fulfillment/Finances) | Importing users' own orders and fees | Free | Not built |
| Supabase project (URL, anon key, service connection) | Auth + database | Paid plan recommended (§6) | **Missing** |
| SMTP/email provider API key | Auth emails, future notifications | Free tier or paid (§6) | **Missing** |
| Stripe account + secret key + webhook secret | Subscriptions | No monthly fee; per-transaction fees | **Missing**; live billing locked |
| Home Depot licensed feed / affiliate (e.g. via Impact) | Automated Home Depot prices | Unknown; needs an agreement | **Missing** (manual by design) |
| FX rates provider (e.g. ECB reference rates) | Automatic exchange rates | ECB data is free | Worker not built |
| `MARKETPLACE_HASH_KEY` (random secret) | Hashing seller ids | — | Generate at deploy |

## 6. Estimated monthly infrastructure expenses (not purchased)
Third-party figures are marked; confirm on each vendor's page before buying.

| Item | Minimal launch | Recommended | Source / note |
|---|---|---|---|
| Next.js hosting | $20 (Vercel Pro, 1 seat) | $20–24 | [Vercel pricing](https://vercel.com/pricing): $20/user/month; monthly billing may be $24 ([Vendr](https://www.vendr.com/marketplace/vercel)). Netlify Pro reported at about $19–20, **unverified** ([CostBench](https://costbench.com/compare/vercel-vs-netlify/)). |
| Supabase (database + auth) | $25 (Pro, Micro compute included) | $25–35 (+$100 for 7-day point-in-time recovery if wanted) | [Supabase pricing](https://supabase.com/pricing); compute and PITR figures from [third-party](https://schematichq.com/blog/supabase-pricing) summaries |
| Transactional email | $0 (free tier, 3,000/month, 100/day) | $20 (50,000/month) | [Resend pricing](https://resend.com/pricing) |
| Error monitoring | $0 (developer tier) | $26–29 (Team) | Third-party summary of [Sentry pricing](https://www.activepieces.com/blog/sentry-pricing-2026-developer-team-business-plans) |
| Domain + DNS | ~$1–2 | ~$1–2 | Estimate; not verified |
| Marketing site (Netlify) | existing | existing | Current setup |
| eBay API | $0 | $0 | Free developer program |
| **Total fixed** | **≈ $46–47 / month** | **≈ $92–110 / month** (≈ $192–210 with PITR) | |
| Stripe (usage-based) | — | ≈ 0.7 % Billing + 2.9 % + $0.30 per US card payment, e.g. ≈ $2.06 per $49 charge | See BILLING.md; non-US card rates unverified |
| Stripe Tax (optional) | — | 0.5 % per transaction where registered, or a subscription | See BILLING.md |

## 7. Testing results
| Suite | Result |
|---|---|
| Database (RLS, integrity, migrations 0001–0016) | **146 / 146 passed** |
| Profit engine | 17 / 17 |
| Retail framework | 49 / 49 |
| Marketplace (eBay) | 25 / 25 |
| Sourcing ranking | 11 / 11 |
| Billing | 15 / 15 |
| Web unit (validation, i18n, inventory math, redirects) | 53 / 53 |
| **End-to-end (Playwright, 3 screen sizes)** | **165 / 165 passed**; 24 opt-in specs skipped (screenshots, volume) |
| QA scenarios (4 × 3 sizes) | 12 / 12 |
| Route sweep (31 routes × 3 sizes) | 3 / 3 (no overflow, errors or console errors) |
| Volume test (`QA_PERF=1`) | Passed after fix QA-05. Timings below. |
| Type-check (all packages) | Clean |
| Dependency audit (`pnpm audit --prod`) | No known vulnerabilities (after QA-02) |

**Volume test timings.** Warm, desktop, local production build:

| Page | Time |
|---|---|
| `/dashboard` | 374 ms |
| `/inventory` | 527 ms |
| `/inventory?status=all` | 583 ms |
| `/sales` | 734 ms |
| `/reports?period=all` | 1,398 ms |
| `/reports?period=30` | 572 ms |
| `/sourcing` | **9,964 ms before QA-05 → 321 ms after** |
| `/sourcing/opportunities` | 768 ms |
| `/settings/billing` | 198 ms |

**Bugs found and fixed during this review:**
| ID | Bug | Fix |
|---|---|---|
| QA-01 | Changing the reporting currency after records exist mixed currencies | Change is now refused |
| QA-05 | `/sourcing` took 10 s at 6,000 prices: a per-row count subquery under RLS | Rewritten with window functions |
| QA-06 | Inventory totals only counted the first 300 lots | Aggregate query, plus a truncation notice |
| QA-02, 03, 04 | Security fixes | See §4 |

## 8. Completed features
- **Accounts:** authentication, onboarding, profiles, multiple businesses per user, business switcher.
- **Teams:** invitations, roles (owner, admin, manager, member, viewer), role changes and removal with owner safeguards.
- **Sourcing:** Home Depot US price recording (link, Internet #, Store SKU, UPC), stores, price history, honest inventory labels.
- **Marketplace intelligence:** eBay US against a mock; four price kinds, competition, demand, fees from user settings.
- **Profit calculator:** multi-currency, break-even, maximum buy price, sensitivity, saved snapshots, estimate vs actual.
- **Sourcing intelligence:** evidence-ranked opportunities with filters; anonymous community discoveries with verification; watchlists with alerts; in-app notifications.
- **Inventory and sales:** purchases with landed cost, lots, listings, stock ledger, sales with actual fees and realized profit, reports dashboard with projections kept separate.
- **Subscriptions:** plans, limits and features as data; DB-enforced limits; trials, upgrade, downgrade, cancel; billing history; Stripe adapter and webhooks verified offline; development simulator.
- **Localization:** five UI locales with regional formatting.

## 9. Incomplete or missing features
**Compliance and accounts:**
- GDPR, PIPEDA and Australian Privacy Act basics: privacy policy, terms, account deletion, data export, cookie and privacy notice (B1).
- MFA, email change, social login.

**Integrations:**
- Live eBay connection, account-deletion endpoint, sold data, seller order/fee import, other eBay sites, other marketplaces.
- Retailers beyond Home Depot US; any live retailer data feed; Home Depot Canada and Mexico in the adapter.
- Automatic FX rate ingestion and the background worker (`apps/worker`).

**Product features:**
- Email and push notifications; notification preferences.
- Pagination; CSV import and export; expenses UI and expense deduction; tax and VAT reporting; FIFO costing.
- Camera barcode scanning; image capture; receipt upload (storage bucket not configured).
- Audit-log viewer; admin console; content moderation for community discoveries.

**Billing and operations:**
- Live Stripe billing; tax; local-currency prices; yearly prices.
- CI pipeline, staging environment, monitoring and alerting, backups policy.

## 10. Known limitations
1. **No live data:** no retailer or marketplace data is fetched live in this environment. Every external figure in tests is synthetic.
2. **Resale estimates:** without eBay sold-data approval, estimates rely on asking prices and are labelled low confidence.
3. **Manual rates:** users must enter exchange rates until a rate feed runs.
4. **Store prices are US-only:** the platform is international for purchases, sales, currencies and language, but store price recording is US-only.
5. **One reporting currency:** each business keeps one reporting currency once it has records (QA-01).
6. **Billing:** billing runs in simulator or disabled mode; prices are unapproved USD hypotheses.
7. **Untranslated text:** German is unreviewed; auth emails are English.
8. **Proposed plan settings:** the Free plan's limits are proposals and need your decision.

## 11. Deployment instructions (staging first — do not deploy publicly without approval)
1. **Approve costs** (§6) and create accounts. Choose a Supabase region: an EU region for UK/DE data residency, or US. This is a legal decision.
2. **Database:**
   1. Write and apply the Supabase-only migration (B6).
   2. Apply migrations: `DATABASE_URL=<service connection> node packages/db/scripts/migrate.mjs`.
   3. Create the `web_app` login role, `NOINHERIT`, with a strong password from a secret store. Grant it `anon, authenticated, marketplace_writer, billing_writer`; `infra/local/dev-services.sh` shows the SQL.
   4. Load plans: `node packages/db/scripts/seed-plans.mjs` (prices stay unapproved).
   5. Expose only the `public` schema in the Supabase API settings.
3. **Auth:**
   1. Enable email confirmation.
   2. Set the site URL and redirect URLs to the app domain.
   3. Configure custom SMTP (B4).
   4. Install the email templates from `infra/local/email-templates`.
   5. Set the minimum password length to 8 or more; enable leaked-password protection if the plan includes it.
4. **App hosting** (Vercel or Netlify, Node runtime):
   - Monorepo root: build with `pnpm install --frozen-lockfile && pnpm --filter @platform/web build`.
   - Environment (see `apps/web/.env.example`):

     | Variable | Value |
     |---|---|
     | `APP_URL` | the app's public URL |
     | `SUPABASE_URL`, `SUPABASE_ANON_KEY` | from the Supabase project |
     | `DATABASE_URL` | as `web_app`, through the Supabase pooler; transaction mode works because all role and claim settings are transaction-local |
     | `MARKETPLACE_HASH_KEY` | a random secret |
     | `BILLING_MODE` | `disabled` |
     | eBay variables | **left empty** until B2/B3 are done |

   - **Never** set `BILLING_ALLOW_SIMULATED_IN_PRODUCTION` or `BILLING_LIVE_APPROVED` in production without approval.
5. **Smoke test on staging:**
   - Run the E2E suite against the staging URL, adjusting the Playwright `baseURL`. Note it needs the mock eBay server and Mailpit, so it is meant for local or CI use.
   - Then a manual pass: sign up, confirm email, onboard, record a price, a purchase, a sale, reports.
6. **CI:** add a pipeline running `pnpm typecheck`, all unit and DB tests (on a Postgres service), the E2E suite and `pnpm audit`.
7. **Before public launch:** close B1–B7 and QA-08; run a penetration test; get legal review of the terms, privacy policy and eBay data-use terms.
8. **Marketing site:** keep it separate until the move to `apps/marketing-site` (D1) is approved.

Sources (pricing):
- [Vercel pricing](https://vercel.com/pricing) · [Vendr: Vercel](https://www.vendr.com/marketplace/vercel) · [CostBench: Vercel vs Netlify](https://costbench.com/compare/vercel-vs-netlify/)
- [Supabase pricing](https://supabase.com/pricing) · [Schematic: Supabase pricing](https://schematichq.com/blog/supabase-pricing)
- [Resend pricing](https://resend.com/pricing)
- [Activepieces: Sentry pricing](https://www.activepieces.com/blog/sentry-pricing-2026-developer-team-business-plans)
- Stripe sources: see BILLING.md.

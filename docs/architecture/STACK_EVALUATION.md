# Stack Evaluation

Date: 2026-11-29 · Status: **recommendation, pending owner approval**

This evaluates the requested technologies against the platform's requirements: multi-tenant SaaS, international from day one, strict data isolation, a mobile barcode-scanning web app, background jobs (price refresh, alerts, marketplace sync), and subscription billing in several currencies.

Pricing and plan terms change often. Items marked **verify** must be checked on the vendor's current pricing/terms pages before we commit money. **Nothing here has been purchased.**

## Summary

| Technology | Verdict | Role |
|---|---|---|
| TypeScript | **Adopt** | Single language for UI, API, workers, shared domain logic |
| Next.js | **Adopt** | Web app (PWA), server-side API route handlers |
| PostgreSQL | **Adopt** | System of record; RLS for tenant isolation |
| Supabase | **Adopt, with guardrails** | Managed Postgres, Auth, private file storage |
| Vercel | **Adopt for the web tier only, after a plan decision** | Hosting for `apps/web`; not for long-running workers |
| Stripe | **Adopt** | Subscriptions, multi-currency prices, customer portal |

## TypeScript — adopt
- End-to-end types from the database to the UI reduce a whole class of money and identifier bugs. Domain logic (GTIN rules, profit engine) is shared between client and server.
- Strict mode, no `any` in domain packages.
- **Risk:** type safety stops at I/O boundaries. All external input (API bodies, eBay responses, CSV imports) is validated at runtime (Zod).

## Next.js — adopt
**Strengths:**
- Server components and route handlers let one app serve the UI and a typed API.
- Mature i18n patterns (locale routing, message catalogs).
- PWA capable, so in-store scanning works without app-store review.
- Largest React hiring pool.

**Risks:**
- Fast-moving framework; App Router caching semantics have changed between versions. Mitigation: pin the version, upgrade deliberately, and keep business logic in framework-free packages (`packages/core`) so a framework change doesn't touch it.
- Next.js does not run background workers. These live in `apps/worker` (see Vercel below).

**Alternatives considered:**
- Remix/React Router and SvelteKit are both viable.
- Neither offers enough advantage to give up Next.js's ecosystem and Vercel integration.

## PostgreSQL — adopt
**Features this design relies on**, all verified in the test suite on PostgreSQL 16:
- Row-level security
- Exclusion constraints (one product per GTIN while allowing equivalent forms)
- Generated columns (normalized GTIN-14, profit/margin/ROI)
- `NULLS NOT DISTINCT` unique indexes
- Column-level privileges
- `security_invoker` views
- Exact `numeric` arithmetic for FX
- **Minimum version: PostgreSQL 15.**

**Alternatives considered:** MySQL lacks RLS, and document databases lack relational integrity for ledgers and money. Postgres is the clear choice.

## Supabase — adopt, with guardrails
**What it gives us:**
- Managed Postgres, backups, Supabase Auth (email, OAuth, MFA), private Storage for receipt photos, and an auto-generated REST API (PostgREST) that enforces our RLS policies.
- Its role model (`anon`, `authenticated`, `service_role`) and JWT claims are what our RLS is written against.

**Lock-in is low for data, moderate for auth:**
- The schema is plain PostgreSQL and is tested on vanilla Postgres 16 without Supabase.
- Moving away later means replacing Supabase Auth (users would need password resets or re-linking OAuth) and Storage.

**Guardrails:**
1. **`service_role` key is server-only.** It is used only for Stripe webhooks, marketplace sync and FX ingestion, never in browser code or `NEXT_PUBLIC_*` variables. It bypasses RLS.
2. **Default grants are revoked.** Supabase grants all privileges on new tables to `anon`/`authenticated`. Migration 0001 revokes those defaults so every privilege is explicit, and a test asserts that `anon` can only read reference data.
3. **Private helpers stay unexposed.** Helper functions live in the `app` schema, which is not exposed by the API.
4. **Data residency:** a Supabase project lives in one region. EU/UK data-residency requirements, if they apply, would need a separate project per region. Decide before the first EU launch. **verify**
5. **Free tier is for development only.** Free projects have limits and may be paused when inactive. **verify current limits** Production needs a paid plan, which is a cost approval.

**Alternatives:** Neon or AWS RDS plus a separate auth provider (Auth.js, Clerk). That means more moving parts and no integrated storage. Revisit if Supabase pricing or limits become a problem.

> **Change from plan v2:** auth moves from self-hosted Auth.js to Supabase Auth, and migrations are plain SQL instead of Drizzle-generated, so RLS, triggers and exclusion constraints are written and reviewed directly. A typed query layer can still be generated from the schema.

## Vercel — adopt for the web tier, after a plan decision
**Strengths:** first-class Next.js hosting, preview deployments per pull request, edge CDN.

**Constraints:**
- **Plan terms:** Vercel's Hobby plan is limited to non-commercial use. A commercial SaaS needs a paid plan. **verify current terms and pricing (cost approval needed)**
- **Function limits:** serverless/edge functions have execution-time limits. Long jobs (bulk marketplace sync, scheduled refreshes) do not belong there. **verify current limits**
- **No persistent processes:** Vercel cannot host an always-on worker. `apps/worker` needs another home.

**Worker hosting options:**
- (a) A small container host (Fly.io, Render, Railway).
- (b) Postgres-native scheduling and queues (Supabase cron/queues, or `pg-boss`), which could remove Redis entirely.

**Recommendation:** evaluate (b) in Phase 3 before adding Redis. A Postgres-native queue means one less service to operate and pay for.

**Alternatives:** Netlify (already used for the marketing site), Cloudflare, or a container host for everything.

## Stripe — adopt
**Strengths:**
- Stripe Billing handles subscriptions, trials, proration and dunning, plus a hosted Customer Portal.
- Prices can be set per currency, which `plan_prices` models with one row per plan × currency × interval.
- Webhooks drive our `subscriptions` table. The `stripe_events` table gives idempotency, and `last_stripe_event_at` lets us ignore out-of-order events.

**Tax:**
- Stripe is **not a merchant of record**. SMI Solutions LLC stays responsible for collecting and remitting sales tax / VAT / GST wherever it has an obligation (for example EU VAT on digital services to consumers).
- Stripe Tax can calculate and collect this for an extra fee. **verify**
- A merchant-of-record provider (for example Paddle) would take on that liability in exchange for higher fees. This is a business and tax decision for the owner and an accountant. Flagged for Phase 8.

**Other notes:**
- **Cost:** per-transaction fees, plus extra fees for Stripe Tax and Billing features. **verify** No account is needed until Phase 8.
- **PCI:** card data never touches our systems (Checkout, Elements, Portal). The schema stores only Stripe ids, and a column note forbids card numbers.

## Resulting architecture

```
 Browser / phone (PWA)
        │  Supabase Auth session (JWT)
        ▼
 apps/web — Next.js on Vercel
   • UI (server + client components), i18n by locale
   • Route handlers: run as the signed-in user → Postgres RLS applies
   • Stripe webhook handler: verifies signature, writes billing as service_role
        │
        ▼
 Supabase — PostgreSQL 16 (RLS) · Auth · Storage (private receipts bucket)
        ▲
        │ service_role (server-only)
 apps/worker — container host or Postgres-native queue
   • eBay Browse comps refresh (quota-budgeted) · FX ingestion (ECB) · alerts · eBay order/finance sync
```

## Costs needing approval (none incurred)
- Supabase paid plan (production)
- Vercel paid plan (commercial use)
- Worker host, if not Postgres-native
- Stripe fees and optional Stripe Tax
- Optional merchant-of-record provider
- Error tracking/monitoring beyond free tiers

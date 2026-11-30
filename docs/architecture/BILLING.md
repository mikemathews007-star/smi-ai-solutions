# SaaS Subscriptions and Billing

Status: **foundation implemented and tested; live billing NOT active.**
- Default mode is `disabled`: plans and proposed prices are shown, and nothing can be bought.
- Plan changes were tested end to end with the development **simulator**.
- The Stripe adapter is tested against the official SDK's types (Stripe API version `2026-10-28.endive`), including real webhook signature verification. No call to Stripe was made: `api.stripe.com` is blocked by this environment's network policy and no keys exist.

**Tests:**
- Migration `0015`: 6 DB tests.
- `packages/billing`: 15 tests.
- E2E: billing 2 tests × 3 screen sizes.
- Full E2E suite: 150 passing.

## 1. Stripe evaluation
| Need | Stripe Billing | Verified how |
|---|---|---|
| Recurring plans, monthly or yearly, multi-currency prices | Yes: products and prices, one price per currency and interval | SDK types (`Price`, `currency`, `recurring.interval`) |
| Free trials without a card | `subscription_data.trial_period_days` plus `payment_method_collection: 'if_required'`; `trial_settings.end_behavior.missing_payment_method` decides what happens if no card is added | SDK types; Stripe docs ([free trials](https://docs.stripe.com/payments/checkout/free-trials)) |
| Upgrades with proration | `subscriptions.update(items, proration_behavior)` | SDK types |
| Downgrade at period end | Subscription schedules (`from_subscription`, then phases) | SDK types |
| Cancel at period end, resume | `cancel_at_period_end` | SDK types |
| Billing history, invoices, payment methods | Invoices (`hosted_invoice_url`, `invoice_pdf`) and Customer Portal | SDK types |
| Reliable state | Signed webhooks (`webhooks.constructEvent`) | Tested with `generateTestHeaderString` |
| Hosted payment page (PCI scope stays with Stripe) | Checkout | — |
| US, UK, Canada, Australia, Germany | Stripe operates in all five | Stripe's public country list. Not re-verified here, because stripe.com is blocked. |

**Costs (none incurred; check before approving):**
- **Stripe Billing:** reported as **0.7 % of billing volume**, on top of payment processing. Found on Stripe's regional pricing pages and third-party summaries; the US pricing page could not be opened here ([Stripe Billing pricing](https://stripe.com/en-us/billing/pricing), [July 2024 changes](https://support.stripe.com/questions/july-2024-changes-to-stripe-billing)).
- **Card processing:** US domestic cards **2.9 % + $0.30** ([Stripe pricing](https://stripe.com/pricing)). UK, EEA, Canadian and Australian rates differ and were **not verified**; check each country's pricing page.
- **Stripe Tax (optional):** 0.5 % per transaction where you are registered (no-code), or a Tax Complete subscription for registrations and filings ([Stripe Tax pricing](https://stripe.com/tax/pricing), [support article](https://support.stripe.com/questions/understanding-stripe-tax-pricing)). **Not enabled.**

**Recommendation:** Stripe Billing with Checkout plus the Customer Portal. It covers every requirement without handling card data, and the pinned SDK lets the integration be verified offline.

**Alternative worth comparing if tax compliance is a concern:** a merchant of record (for example Paddle or Lemon Squeezy). It handles VAT/GST in the UK, Germany and Australia for a higher fee. Not evaluated in depth.

## 2. What is built
| Requirement | Implementation |
|---|---|
| Subscription plans | `plans` and `plan_prices` (0007), loaded from **`packages/db/seeds/billing-plans.json`** by `scripts/seed-plans.mjs`. **Not hard-coded:** prices, currencies, limits, features and trial length are data. Code only knows the *names* of the limits and features it enforces. |
| Usage limits | `members` (including open invitations), `active_lots`, `watchlist_items`, `saved_calculations`, `market_refreshes_per_day`. **Database triggers** enforce them (SQLSTATE `PLN01`); the UI explains them. |
| Feature permissions | `community_sharing` (enforced by trigger, `PLN02`) and `advanced_reports` (the reports page). |
| Subscription status | Stripe statuses kept verbatim. Paid access while `trialing`, `active` or `past_due` (Stripe retrying); otherwise the default (Free) plan. `app.effective_plan()` decides, mirrored by `hasPaidAccess()`. |
| Billing history | `billing_invoices` (0015), filled from Stripe invoice webhooks or simulator invoices. Shown to owners and admins (`billing.read`). |
| Upgrade / downgrade | **Upgrade:** immediate, prorated. **Downgrade:** at the end of the period. **Move to Free:** cancel at the end of the period. A downgrade is **refused while usage exceeds the target plan**, listing what to reduce; nothing is ever deleted. Only the owner can change plans (`billing.manage`). |
| Trials | Per plan (`trial_days`, 14 in the hypothesis), **once per business**, no card needed. With Stripe, a trial that ends without a card cancels. |

## 3. Pricing hypotheses (not approved)
| Plan | USD / month | Team | Lots in stock | Watched | Saved calcs | Market lookups/day | Community sharing | Advanced reports |
|---|---|---|---|---|---|---|---|---|
| Free | 0 | 1 | 50 | 10 | 10 | 5 | – | – |
| Starter | 19 | 2 | 500 | 100 | 200 | 50 | ✓ | – |
| Pro | 49 | 5 | 5 000 | 1 000 | ∞ | 250 | ✓ | ✓ |
| Business | 99 | 15 | ∞ | ∞ | ∞ | 1 000 | ✓ | ✓ |

- **Your proposal vs mine:** the prices are yours. The limits, features and 14-day trial are **my proposals for your review**.
- **Approval:** each price has `approved_at = null` (hypothesis) and is shown with a "Proposed price" badge. Live mode refuses to sell a price that is not approved.
- **Other currencies:** only USD prices exist. **GBP, CAD, AUD and EUR prices are not invented** by converting. Businesses in those countries see the USD price with "Not yet priced in {currency}". Setting local prices, and whether they include tax, is your decision.

## 4. Modes and the live-billing lock
`BILLING_MODE` (see `packages/billing/src/mode.ts`):
- **`disabled`** (default): no purchases.
- **`simulated`**: development only; refused when `NODE_ENV=production` unless `BILLING_ALLOW_SIMULATED_IN_PRODUCTION=yes`, which is meant for staging and E2E only.
- **`stripe_test`**: needs an `sk_test_` key and a `whsec_` webhook secret.
- **`stripe_live`**: needs **all** of:
  - an `sk_live_` key;
  - a webhook secret;
  - **`BILLING_LIVE_APPROVED=yes`**;
  - an `approved_at` and a `stripe_price_id` on every price sold.

The webhook endpoint `/api/billing/stripe/webhook` also rejects events whose test/live mode differs from the configured mode.

## 5. Data flow and security
**Stripe is the source of truth.**
- **Updates come from webhooks.** Subscription and invoice rows change only via signed webhooks:
  - `stripe_events` makes each event apply once;
  - `last_stripe_event_at` ignores out-of-order events.
- **Pending downgrades.** A scheduled downgrade is recorded as `pending_plan_code` until Stripe confirms it.
- **`billing_writer`.** Webhooks and the simulator write as this database role. It can write billing tables, read plans and business ids, and **cannot read any tenant data**; a DB test proves it.
- **Clients.** Clients can only read billing data (RLS, `billing.read`), plus their effective plan and usage through `business_entitlements()` / `business_usage()`.
- **No card data.** None ever reaches the platform: Stripe Checkout and the Portal are hosted by Stripe.

## 6. Going live — checklist (needs your approval at each cost step)
1. Create a Stripe account for SMI Solutions LLC. Complete business verification and tax details.
2. In **test mode**, create products and prices that match the catalogue, add their `stripePriceId`s to `billing-plans.json`, and run `seed-plans.mjs`.
3. Configure the webhook endpoint for the events in `HANDLED_EVENTS`. Set `STRIPE_SECRET_KEY` (test), `STRIPE_WEBHOOK_SECRET` and `BILLING_MODE=stripe_test`.
4. Configure the Customer Portal (allowed plan changes, cancellation). Test with Stripe test cards and test clocks.
5. Decide on tax: Stripe Tax and registrations, or a merchant of record. Decide local prices.
6. Set `approvedAt` on the approved prices, switch to live keys, and set `BILLING_LIVE_APPROVED=yes`.

## 7. Limitations
- **Untested against the real API:** the Stripe flows have not run against Stripe (network blocked, no keys). They are verified against the SDK's types, unit-tested with a fake client, and must be run in Stripe test mode before launch.
- **No tax yet:** prices are tax-exclusive hypotheses and no tax is calculated. UK/DE VAT, AU GST and CA GST/HST obligations for selling software subscriptions have not been assessed. **Get advice.** Consumer price display rules (tax-inclusive prices for B2C in the UK, EU and AU) are not implemented.
- **Monthly only:** no yearly prices are configured. The schema and UI support yearly once prices exist.
- **One currency per subscription:** a business keeps one currency for its subscription; switching currency means cancelling first. This mirrors a Stripe constraint.
- **Proration:** the simulator rounds per minor unit. Stripe computes its own proration, and the invoice is authoritative.
- **Disputes and refunds:** these and the dunning emails are left to Stripe's defaults and dashboard.
- **Invoice language:** documents follow Stripe's localization; `locale: 'auto'` is passed to Checkout.
- **Seat pricing:** the "members" limit counts open invitations; there is no per-seat billing.

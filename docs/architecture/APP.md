# Web Application Foundation (`apps/web`)

Status: **implemented and tested locally** (no hosted services, no paid accounts).
Stack: Next.js 15 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · Supabase Auth · PostgreSQL (RLS).

## 1. What exists
| Area | Pages / behaviour |
|---|---|
| Authentication | Sign up with email confirmation; sign in / out; forgot password → emailed link → choose a new password (other sessions signed out); change password with re-authentication. |
| Onboarding | One screen: profile (name, language, time zone, country, display currency), business (individual vs business, name, country, reporting currency, time zone), markets (sourcing countries, marketplaces). Smart defaults: the country fills currency, language, business country, sourcing country and marketplace until the user changes them; time zone and language are detected from the device. |
| Dashboard | Greeting, four stat cards from **real queries** (zeros and "No data yet" for new accounts), setup checklist (features not built yet are marked "Soon"), business details card (role, country, currency, local time, markets). |
| Settings | Profile + password, Business, Markets, Members (read-only list; invitations are a later phase). Business and Markets are editable only with `business.update`, read-only otherwise. |
| Businesses | List every membership with role; switch the active business; create another business (you become its owner). |
| App shell | Desktop sidebar; on phones a top bar plus an accessible slide-over drawer. Business switcher, account menu, skip link. |

**Sourcing** (record prices, stores, search, price history, retailer data) is documented in `RETAILERS.md`.

**Not built (no stand-ins, no fake data):** inventory, sales, watchlists screens; eBay connection; team invitations; email change; social login; translations other than English. Navigation shows these as "Soon".

## 2. Request flow and security model

```
Browser ──► middleware.ts ─────────────► Server component / server action
            • refresh Supabase session    • getAuthUser(): supabase.auth.getUser() (validated by the auth server)
              cookie (rotating tokens)    • withUser(user, fn): BEGIN; SET LOCAL ROLE authenticated;
            • redirect guests away from      set request.jwt.claims = {sub, email}; fn(); COMMIT
              protected routes            • PostgreSQL RLS decides what is visible / writable
            • nonce-based CSP
```

- **The browser never talks to Supabase.** All auth calls happen in server actions; no Supabase key or URL is sent to the client. Session cookies are HTTP-only and managed by `@supabase/ssr`.
- **The database role fails closed.** The web server logs in as `web_app`, a role with **no table privileges of its own**. It can only act by switching to `anon`/`authenticated` inside `withUser()`/`withAnon()`. A query written without the user context fails with "permission denied" rather than bypassing RLS. `service_role` is not used by the web app at all.
- **Authorization has two layers.**
  1. Server actions check the permission (`can(ctx, 'business.update')`) and that the target is the active business.
  2. RLS enforces the same rule in the database.
  The E2E suite forces a submit from a viewer with the UI disabled and checks that the server refuses and nothing changes.
- **Active business** is an HTTP-only cookie. It is only a preference: it is honoured only if RLS shows an active membership. A tampered cookie falls back to the user's own business (E2E tested).
- **Anti-enumeration:** sign-up, resend-confirmation and password-reset respond identically whether or not the email exists.
- **Email links** (`/auth/confirm?token_hash=…`) open a page with a button. Verification is a POST, so link-prefetching mail scanners cannot consume one-time tokens. Links work on any device (token-hash flow, not browser-bound PKCE). Tokens are single-use (E2E tested).
- **Open redirects:** `next` parameters pass through `safeNextPath()` (unit tested against protocol-relative, backslash, scheme and control-character tricks).
- **URL notices** are fixed keys mapped to messages, never free text.
- **Headers:**
  - Per-request nonce CSP (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `frame-ancestors 'none'`, `form-action 'self'`).
  - `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy` (camera allowed for this origin only, for future barcode scanning).
  - COOP, plus HSTS in production. `X-Powered-By` is removed.
- **Server actions** are protected by Next.js's built-in origin check. Every action re-validates its input with Zod and re-checks codes (country, currency, time zone, locale, marketplace) against database reference data.
- **Passwords:** minimum 8 characters, maximum 72 *bytes* (the bcrypt limit), whitespace-only rejected. Changing a password requires the current one. A reset signs out the account's other sessions.

## 3. Internationalization
- **UI strings:** every string lives in `src/lib/i18n/en.ts`. Other languages are partial catalogs that fall back to English, and validation errors are message keys. Only English ships. Other languages are offered as "formats only": choosing one changes `<html lang>` and number/date/currency formatting now, and the interface text when a translation is added.
- **Reference names:** countries, currencies and languages are named in the viewer's language from ISO codes via `Intl.DisplayNames`. Nothing is hard-coded.
- **Time zones:** the full IANA list with live, DST-aware UTC offsets, grouped by region in a native `<select>`, which gives the platform picker on phones.
- **Money:** formatted from integer minor units with exact decimal strings (no floating-point loss).

## 4. Design system
- **Tokens:** come from `packages/brand` as CSS variables (light and dark), mapped into Tailwind via `@theme`. Components never use literal brand colors. A unit test checks every text/background pair the UI uses for WCAG AA contrast (4.5:1) in both schemes.
- **Components** (`src/components/ui`): `Button`/`ButtonLink`, `SubmitButton` (pending state), `Field`/`TextField`/`SelectField`/`PasswordField` (labels, hints, errors wired with `aria-describedby`/`aria-invalid`), `ChoiceCard`/`ChoiceGroup`, `Card`, `Badge`, `Alert`, `PageHeader`, `StatCard`, `EmptyState`, `Avatar`, `DetailList`, icons.
- **Shared form sections** (`components/forms/sections.tsx`) are used by onboarding (controlled, smart defaults) and settings (uncontrolled).
- **Mobile-first:**
  - 44px minimum touch targets.
  - Safe-area insets.
  - Native selects.
  - No horizontal scrolling (asserted in E2E).
  - Respects `prefers-reduced-motion` and `prefers-color-scheme`.
- **Branding (D2):** product name, monogram, legal entity and colors come from `BRAND_ID`. The placeholder name is "Arbitrage Platform".

## 5. Running locally
```bash
pnpm install
pnpm services:up      # Postgres DB + migrations, Supabase Auth, Mailpit, auth gateway; writes apps/web/.env.local
pnpm dev              # http://localhost:3000   — emails at http://localhost:8025
pnpm test             # DB (111) + brand + web unit tests
pnpm test:e2e         # Playwright: 35 scenarios × phone (Pixel 7), small phone (375×667), desktop = 105 tests (a test-only eBay stand-in runs alongside)
SCREENSHOTS=1 pnpm test:e2e e2e/screens.spec.ts   # visual tour → apps/web/test-results/screens/
```
- **Prerequisites:** PostgreSQL 15+ on `localhost:5432`, Docker, Node 20+, pnpm.
- **What the services script runs:**
  - the open-source Supabase Auth server (`supabase/gotrue`) against the local database;
  - a small gateway that gives it the same `/auth/v1` URL shape as hosted Supabase;
  - Mailpit, which catches all email.
- Everything in `infra/local` is development-only.

## 6. Production configuration (when approved)
| Setting | Value |
|---|---|
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | The hosted project's URL and anon/publishable key (server-side env only) |
| `DATABASE_URL` | Connect through Supabase's pooler as a dedicated login role that is `NOINHERIT` and a member of `anon` and `authenticated` only (same as local `web_app`). Never the service role or `postgres`. |
| Supabase Auth settings | Confirm email ON; minimum password length 8; site URL = `APP_URL`; email templates copied from `infra/local/email-templates/` (they link to `/auth/confirm?token_hash=…`); custom SMTP for deliverability. |
| Migrations | `packages/db/migrations` (0001–0009) |

## 7. Defects found by testing and fixed
Found by the E2E suite and by reviewing screenshots on phone sizes, before commit:
- **Selects after a failed submit:** React 19's automatic form reset made native `<select>`s show their first option while app state kept the user's choice, so a user could re-submit values they never picked. Fixed by `useForm()`, which submits without reset. Regression tests on onboarding and profile.
- **Wrong error text:** an empty required select was omitted from the form data and produced a generic "Something went wrong" instead of "Choose a country". Fixed with explicit required messages.
- **Broken mobile drawer:** it rendered inside the sticky header, because `backdrop-filter` creates a containing block, so it was only 56px tall. Fixed with a portal. A regression test asserts full height.
- **Duplicate ids:** two business-switcher instances shared one `id`, so the drawer's label pointed at the hidden sidebar control. Fixed with `useId()`.
- **Account enumeration:** a repeated sign-up for the same address returned "Too many attempts" (the per-address email limit) instead of the neutral "Check your email". Fixed.

## 8. Known limitations / follow-ups
- **Translations:** English only.
- **Email change:** not yet implemented (shown as read-only).
- **Team invitations and role management UI:** later phase. The database supports them; in E2E, memberships are granted directly in the database.
- **Rate limiting:** relies on Supabase Auth's built-in limits for auth endpoints. App-level rate limiting for other actions comes with the API work.
- **CSP `style-src` allows inline styles** (brand CSS variables, React style attributes). Scripts are nonce-restricted.
- **Linting:** no ESLint configured yet. TypeScript strict mode plus tests are the gate.
- **Marketing site:** still served from the repo root (migration to `apps/marketing-site` awaiting your go-ahead). Netlify blocks `/apps/*`, `/packages/*`, `/infra/*` and workspace files.

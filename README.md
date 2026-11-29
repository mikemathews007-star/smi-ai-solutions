> **This repository also contains the arbitrage platform** (monorepo: `apps/web`, `packages/*`, `infra/local`).
> Start with `docs/DEVELOPMENT_PLAN.md` and `docs/architecture/APP.md`. The section below documents the existing marketing site.

# SMI AI Solutions — website

Static site. No build step, no dependencies. Open `index.html` to view it locally.

```
index.html      all page content
styles.css      styling (brand colors sampled from the logo)
script.js       mobile menu, scroll reveal, contact form
netlify.toml    deploy config + caching headers
assets/         logo.png, logo-full.png, favicon.png
serve.ps1       optional local preview server
```

**Brand colors** (taken from the logo, don't guess replacements):
navy `#011025` · gold `#CFA657` → `#E9B461` · deep gold `#CA9A3D`

---

## Deploying to Netlify (free)

1. Go to [netlify.com](https://netlify.com) and create an account.
2. **Sites → Add new site → Deploy manually.**
3. Drag the whole `smi-ai-solutions` folder onto the upload area.
4. You'll get a live URL like `random-name-123.netlify.app`.
5. **Domain settings → Add custom domain →** `smisolutions.io`, then follow the DNS
   instructions at whoever you bought the domain from. HTTPS is automatic and free.

Later, put this folder in a GitHub repo and connect it to Netlify so pushing a change
redeploys the site automatically.

---

## Contact form

The form is already wired for **Netlify Forms** — no code changes needed. Once the site
is deployed on Netlify, Netlify detects the form automatically.

To get emailed on each submission:
**Site dashboard → Forms → `audit-request` → Settings → Form notifications →
Add notification → Email notification →** send to `info@smisolutions.io`.

Free tier covers 100 submissions/month. Submissions are also stored in the dashboard.
A hidden honeypot field blocks most spam bots.

### If you host somewhere other than Netlify

Netlify Forms only works on Netlify. Use [Formspree](https://formspree.io) instead
(free tier ~50 submissions/month):

1. Create a Formspree account and a new form, pointed at `info@smisolutions.io`.
2. Copy the endpoint URL it gives you (`https://formspree.io/f/xxxxxxx`).
3. In `script.js`, edit the config block near the bottom:

```js
var FORM_MODE = "formspree";
var FORM_ENDPOINT = "https://formspree.io/f/xxxxxxx";
```

Nothing else changes.

---

## Before going live — check these

- [ ] `info@smisolutions.io` actually receives mail
- [ ] Phone number `1-800-511-6915` is correct and forwards to you
- [ ] Office address is right: 17350 State Hwy 249, Suite 220, Houston, TX 77064
- [ ] Pricing is current: **$297/month starting, 3-month minimum, then month to month**
      (appears in the hero, the price band, the FAQ, and the schema markup — update all four)
- [ ] Submit a test form entry and confirm it lands in your inbox

## Business claims currently on the site

Written as fact — make sure each is true, or tell me to change it:

- Free 30-minute audit, no cost, no obligation
- Response within one business day
- 3-month minimum, then month to month, cancel any time
- Hours: Mon–Fri, 8am–6pm CT
- On-site visits available in the Houston area
- Client owns all accounts, data, and logins
- Written scope with fixed pricing, no hourly billing

There are **no testimonials, client counts, or review badges** on the site — those would
be fabricated until you have real customers. Send real quotes when you have them and
they can be added.

## Ideas for later

- Case studies / testimonials once you have customers
- Individual service pages (better for Google than one combined section)
- Live chat widget — good proof of the product you're selling
- Google Business Profile listing for Houston local search

# Monorepo Migration Plan (D1)

Status: **PROPOSED, not executed.** Nothing has been moved yet.
Date: 2026-11-29

## Goal
Reorganize this repository into a monorepo that can hold the platform web app, the existing marketing site, shared packages, and future apps, **without changing what the live marketing site serves**.

## Current state (relevant facts)
- The marketing site is plain static files at the repo root: `index.html`, `styles.css`, `script.js`, `assets/` (3 PNGs), plus `serve.ps1` (local preview), `netlify.toml`, `README.md`.
- Every asset reference in `index.html` is **relative** (`assets/logo.png`, `styles.css`, `script.js`). The contact form uses Netlify Forms (`data-netlify="true"`) and posts to the current path. Nothing references the repo root by absolute path, so the site can move as one folder unchanged.
- `netlify.toml` uses `publish = "."` and 404-redirects for `README.md`, `serve.ps1`, `netlify.toml`, `docs/*`.
- **Unknown:** how the live site is deployed today. The README describes manual drag-and-drop to Netlify, with Git-connected deploys as a "later" step. This determines one manual step below (see Risk R1).

## Target layout (after migration, before any app code)

```
/
├── apps/
│   └── marketing-site/        ← existing site, files byte-identical
│       ├── index.html
│       ├── styles.css
│       ├── script.js
│       ├── assets/
│       ├── serve.ps1
│       ├── netlify.toml       ← publish = "." (relative to this folder)
│       └── README.md          ← existing site README (deploy steps updated)
├── packages/                  ← empty until Phase 0 scaffold
├── docs/
│   ├── DEVELOPMENT_PLAN.md
│   ├── MIGRATION_PLAN.md
│   └── adr/
├── README.md                  ← new: monorepo overview
├── .gitignore                 ← extended for Node tooling
└── (Phase 0b adds) package.json, pnpm-workspace.yaml, turbo.json, tsconfig.base.json, .github/workflows/
```

`apps/web` (platform), `apps/worker` (background jobs) and `packages/*` are added in Phase 0b and later. They are never inside the marketing site's publish directory, so they can't be served by its Netlify deploy.

## Steps

**Step 1: Baseline snapshot (no changes).**
- Record SHA-256 checksums of every file the site serves.
- Serve the site locally and capture desktop and mobile screenshots with Playwright, plus a check that the nav, mobile menu, FAQ, and form markup (including Netlify attributes and the honeypot) are present.

**Step 2: Move with history.**
- Use `git mv` to move each site file into `apps/marketing-site/` (history is preserved; view with `git log --follow`).
- Move `netlify.toml` and the site `README.md` into the same folder.
- Remove the root-level `docs/*` redirect, because `docs/` is no longer inside the published folder.

**Step 3: Root files.**
- Add a new root `README.md` describing the monorepo.
- Extend `.gitignore` with `node_modules/`, `.next/`, `dist/`, `.turbo/`, `.env*` (but keep `.env.example`), `coverage/`.

**Step 4: Verify.**
- Re-run the checksums. Served files must be byte-identical; only their location changes.
- Re-serve from `apps/marketing-site/` and repeat the screenshots and markup checks. They must match the baseline.
- Confirm the publish folder contains only site files plus the three internal files that are already 404-blocked.

**Step 5: Commit and push to `claude/sweet-hamilton-25mxob`.**
- One focused commit ("Move marketing site to apps/marketing-site"), separate from any tooling changes, so it's easy to review and to revert.
- **Nothing reaches the live site until you merge to `main` and update the Netlify setting below.**

**Step 6: Netlify change (you, one time, at merge).**
- **If Git-connected:** Netlify → Site configuration → Build & deploy → **Base directory = `apps/marketing-site`**, publish directory `.` (or blank). Netlify then reads `apps/marketing-site/netlify.toml`. Check the deploy preview before publishing.
- **If deployed by drag-and-drop:** drag the `apps/marketing-site` folder instead of the repo folder. No settings change.

**Step 7: Phase 0b (separate commit/PR).**
- Workspace tooling: pnpm, Turborepo, TypeScript config, lint, CI.
- The marketing site stays build-free. CI only checks it (HTML validation and a link check) and never builds it.

## Risks to existing functionality

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Netlify keeps publishing the repo root after merge, so the live site shows a 404/directory or exposes `apps/`, `docs/`, and future app source | **High if the base directory isn't set** | High | Merge only together with Step 6. Use a deploy preview first. Until then, `main` is untouched and the live site keeps working. |
| R2 | Netlify Forms stops detecting the form | Low | High (lost leads) | The form markup is unchanged and Netlify detects forms from the published HTML. After the first deploy, check that Forms → `audit-request` still exists and submit a test entry. |
| R3 | The internal files (`README.md`, `serve.ps1`, `netlify.toml`) become publicly readable | Low | Low | The redirects move with `netlify.toml` and stay relative to the publish folder. Verify with `curl -I` on the deploy preview (expect 404). |
| R4 | Broken asset paths | Very low | Medium | All paths are relative and the folder moves intact. Checksums and screenshots verify this. |
| R5 | Future Node tooling (package.json at the root) triggers a Netlify build of the whole repo | Medium (Phase 0b) | Medium | With base = `apps/marketing-site`, Netlify ignores the root. Optionally add `ignore` rules so platform-only commits don't redeploy the site. |
| R6 | Lost file history | Very low | Low | `git mv` plus `git log --follow`. |
| R7 | Broken local preview (`serve.ps1`) | None | n/a | It serves from its own folder (`Split-Path $MyInvocation`), so it works after the move. |

**Rollback:** revert the single migration commit, and set the Netlify base directory back to blank.

## Questions for you
1. How is the live site deployed today: Git-connected Netlify, or manual drag-and-drop? (This decides Step 6.)
2. OK to proceed with Steps 1–5 on the working branch? (No production impact until merge.)

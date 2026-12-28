---
schema_version: 1
id: specbook-004
title: "PWA shell and gate-assertion auth for specbook.easonsi.site"
status: review
priority: high
delivery: commit
review: true
---

## Objective

Make the specbook web app a proper installed PWA (tier 2 tool app in the `pwa` skill's terms) and make the server safe to put behind `specbook.easonsi.site` (tx04 Caddy + passkey gateway, `gate_all`). The lead deploys the tunnel, Caddy site and gate entry in parallel; this issue owns everything inside the repository.

## Context

- Read the `pwa` skill (`/root/.claude/skills/pwa/SKILL.md` and its `references/design.md`, `desktop.md`, `keys.md`, `palette.md`) and the `security-baseline` skill's "Gate assertion" section first. Reference implementations to copy from (read, never edit): forge `/data/projects/vibe/forge/packages/web/src/components/{page-menu,trail}.tsx`, `src/lib/title.ts`; baton `/data/projects/index/baton/packages/web/src/lib/{version,viewport}.ts`, `src/shell.tsx`, `src/pages/about.tsx`, `public/sw.js`; intake `/data/projects/input/intake/packages/web/src/shell.tsx`; the gate verifier `/data/projects/index/baton/packages/gate/verify/assertion.ts` (copy the file into the repo, do not import across repos).
- Current web app: `packages/web` (React + Vite + Tailwind), pages `ideas`, `idea`, `agents`, `runs`; icon at `packages/web/public/{icon,favicon}.svg` (teal `#0f766e` tile, keep that hue as the app's accent). Server: Hono on `127.0.0.1:33049` serving `packages/web/dist`, `/api/*`, `/demos/<slug>/<buildId>/*`, `/health`.
- The live service is the systemd unit `specbook` running from the main checkout `/data/projects/vibe/specbook` against the production DB. Work in this worktree only; the lead merges and restarts.
- Who calls the API: only browsers through the gate, plus local tools on devcloud_cpu at `127.0.0.1:33049` (the lead, agents, tests). There is no app key system yet.

## Tasks

- [ ] **Auth (second factor behind the gate)**: copy `assertion.ts`; verify `X-Gate-Assertion` against `GATE_ASSERTION_PUBKEY` (pinned env, host `specbook.easonsi.site`, owner `eason`) on `/api/*` and `/demos/*` when the request arrives through the tunnel. Local callers on loopback without any gate header keep working (loopback is the trust boundary on devcloud_cpu, like loupe); but a request carrying `X-Gate-*` headers or `X-Forwarded-For` (i.e. via Caddy) must carry a valid assertion, else 401. Decide the exact rule, write it in `.ea/docs/architecture.md`, and unit-test: valid assertion ok, bad/expired/wrong-host/unknown-owner 401, proxied request without assertion 401, plain loopback ok. If `GATE_ASSERTION_PUBKEY` is unset, proxied requests fail closed. `/health`, `/manifest.webmanifest`, icons and `/version.json` stay public. `/health` returns no data beyond `{ok, db, commit}`.
- [ ] **Demo isolation**: demos are model-written HTML served from the same origin as the app. Serve `/demos/*` with a restrictive CSP (`sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads`, no same-origin) or an equivalent, so a demo's script cannot call `/api/*` with the user's session. Make sure the QA smoke and the in-app preview still work, and test it.
- [ ] **PWA basics**: `manifest.webmanifest` (name, short_name, `display: standalone`, theme/background colors light+dark, icons 192/512 PNG + SVG, `orientation: portrait`), `apple-touch-icon.png` (180), `favicon.ico`, iOS meta tags, `<link rel="manifest" ... crossorigin="use-credentials">` (gated app), viewport `viewport-fit=cover, maximum-scale=1, user-scalable=no`, safe-area padding, no zoom (gesture block), inputs 16 px on phone. Generate the PNG icons from `icon.svg` at build or commit them.
- [ ] **Service worker** per the skill: skipWaiting/claim, versioned cache, navigations network-first with ~3 s fallback, hashed assets cache-first, icons/manifest stale-while-revalidate, never `/api`, `/demos`, or other origins.
- [ ] **Shell**: one identity row (icon + "Specbook" wordmark linking home, search, ⋯ menu) and one hierarchy row (breadcrumb; suppressed when empty) in one sticky header; fixed app shell with a scrolling `main` (keyboard-safe on iOS, per baton `viewport.ts`); bottom tab bar on phone (Ideas, Runs, Agents, More), sidebar or top nav on desktop with the tall-screen `md` variant; tap header empty space / active tab scrolls to top.
- [ ] **⋯ page menu** (Radix `modal={false}` or equivalent): page actions, Back to top (phone), Share… (when available), Copy link, Reload, About.
- [ ] **Every level is a URL with a clickable breadcrumb**: Ideas → Idea (`/ideas/:slug`) → Build (`/ideas/:slug/builds/:id` or `/builds/:id`, add the route if missing, showing the build's QA report, lineage, demo link) ; Runs → Run; Agents → Agent. Short ids and absolute times on hover; links out to etho where recorded.
- [ ] **Tab titles** name the object, most specific first, app last (`<idea title> · Specbook`, `Build <short id> · <idea title> · Specbook`).
- [ ] **About page** (`/about`, linked from nav footer / More): loaded build vs served build, server version/commit/started-at, standalone mode, SW state. Build stamp in `vite.config.ts` → `__BUILD__` + `dist/version.json` (no-cache), server `/version.json` or `/api/version`; new-version bar polling on load/focus/5 min.
- [ ] **⌘K palette** over ideas, builds, agents (All + chips, recent first, all words must match, two-line rows; phone search sheet) per `references/palette.md`; `?` help sheet listing keys.
- [ ] UI text stays 100% English; light and dark both checked.
- [ ] **Tests and checks**: unit tests for the auth rule and demo CSP; `npm run typecheck && npm test && npm run build` pass. Run a temporary server from the worktree on a free port against `specbook_test` and check with `playwright-cli -s=sb-004` at 1280×800 and 390×844 (light and dark): installability (manifest parsed, SW active), zero console errors, header rows, breadcrumb, ⌘K, About. Save screenshots under `/data/specbook/e2e-004/` and list them in the Outcome. Stop the server by PID.
- [ ] Update `.ea/docs/architecture.md` (auth rule, demo CSP, PWA shell) and `AGENTS.md` if commands change.

## Acceptance

- [ ] Checks pass; auth and demo-CSP tests prove the fail-closed cases.
- [ ] Screenshots at desktop and phone widths, light and dark, show the one-identity-row header, breadcrumb, tab bar (phone), About page and ⌘K palette with zero console errors.
- [ ] Committed on branch `issue/specbook-004` (not pushed, not merged) with the Outcome written; "Live checks after merge" lists what the lead must verify through `https://specbook.easonsi.site`.

## Boundaries

Always:
- Follow `AGENTS.md`; UI text English; comments and docs English.
- Stop only processes you started, by PID; always `playwright-cli -s=<unique>`.

Never:
- Print secrets or read env files; `GATE_ASSERTION_PUBKEY` is not secret but comes from the lead (`curl https://<host>/_gate/pubkey`), do not hardcode it.
- Restart the `specbook` unit, touch the main checkout or the production DB, edit other repositories, or change tx04/Caddy/gate config (the lead does that).
- Push or merge.

Ask:
- Only if the demo isolation cannot be done without breaking the QA smoke or the in-app preview.

## Outcome

**Status:** done, ready for review (branch `issue/specbook-004`, not pushed or merged).

**Summary.**
- **Gate-assertion auth** (`packages/server/src/security.ts`, verifier copied verbatim to `gate-assertion.ts`):
  - Loopback without proxy or gate headers is trusted.
  - Any proxied request (`X-Forwarded-*`, `X-Gate-*`, non-loopback) needs a valid `X-Gate-Assertion` from `GATE_ASSERTION_PUBKEY`. The assertion's `host` must equal the served host (app or demo host), and the owner must be `eason`. Otherwise the request gets 401.
  - Fails closed without the key.
  - `/health` (now `{ok, db, commit}`), the manifest, the icons and `/version.json` are public.
  - `/api` refuses `Sec-Fetch-Site: same-site|cross-site` for every caller (CSRF from demos).
- **Demo isolation (lead's option A):**
  - With `SPECBOOK_DEMO_ORIGIN` set, a demo on the app host is 302'd to `specbook-demos.easonsi.site`. The demo host serves only `/demos/*` and `/health` (404 otherwise), and it needs an assertion for its own host.
  - **The demo host uses origin separation only, without the CSP sandbox.** A sandboxed document is an opaque origin, and Chromium then does not send the gate's host-only `SameSite=Lax` cookie on the demo's own JS/CSS requests (reproduced), so its assets would 401 at the gate.
  - When `SPECBOOK_DEMO_ORIGIN` is unset, and on loopback, demos keep the strict sandbox (`sandbox allow-scripts …`, no `allow-same-origin`).
  - QA artifacts stay on the app host with an inert CSP.
- **PWA:**
  - manifest (standalone, portrait, teal theme, SVG + 192/512 + maskable icons); apple-touch-icon, favicon.ico, iOS meta tags, `crossorigin="use-credentials"`;
  - no-zoom viewport, safe-area padding, 16 px inputs on phone;
  - network-first `sw.js` per the pwa skill; build stamp, `version.json`, new-version bar.
- **Shell:**
  - fixed app shell; one sticky header with an identity row plus a breadcrumb row;
  - desktop top nav; phone tab bar Ideas/Runs/Agents/More; a tap on the header or the active tab scrolls to top;
  - ⋯ page menu, ⌘K palette (chips), `?` help sheet, About and More pages;
  - every level is a URL, including `/ideas/:slug/builds/:id`, `/builds/:id`, `/runs/:id` and `/agents/:slug`; tab titles name the object;
  - new `GET /api/runs/:id`, `GET /api/agents/:idOrSlug` and `/api/version`.
  - Teal palette; light and dark.

**Files changed.**
- Server: `packages/server/src/{security.ts,gate-assertion.ts}` (new), `app.ts`, `main.ts`.
- Tests: `test/security.test.ts` (new), `test/api.test.ts`.
- Web: `index.html`, `vite.config.ts`, `src/vite-env.d.ts`, `src/index.css`, `src/main.tsx`.
- Web lib: `src/lib/{chrome.tsx,title.ts,version.ts,viewport.ts,format.ts}`.
- Web shell: `src/shell/*`.
- Web pages: `src/pages/{build,run,about,more}.tsx` (new), `ideas/idea/runs/agents.tsx`.
- Web public files and scripts: `public/{manifest.webmanifest,sw.js,icon-*.png,apple-touch-icon.png,favicon.ico}`, `scripts/icons.mjs`.
- Docs: `.ea/docs/architecture.md` §3F and §4, `AGENTS.md`.

**Verification.**
- `npm run typecheck && npm test && npm run build`: clean, with 79/79 tests passing (14 new in `security.test.ts`, using a synthetic Ed25519 key).
- Temporary server from this worktree on port 33449 against `specbook_test`, behind three local stand-in gates (one signing for the app host, one for the demo host, one not signing). curl results:
  - `/api/meta` was 200 with an assertion and 401 without.
  - Public paths were 200; `/` without an assertion was 401.
  - A demo on the app host was 302'd to the demo origin.
  - The demo host served the demo and its assets with no CSP, and returned 404 for `/api/meta` and `/`.
  - On loopback the demo got the sandbox CSP; the QA png got the inert CSP.
- Playwright through the signing gate at 1280×800 and 390×844, light and dark:
  - manifest parsed with 0 installability errors; SW active;
  - titles right; trail `Ideas / Pixel Garden / 9cd72010` with clickable crumbs;
  - the palette and its chips worked; menu entries were right; About filled; phone tab bar shown;
  - 0 console errors.
- Screenshots: `/data/specbook/e2e-004/{desktop,phone}-{light,dark}-{ideas,idea,build,palette,menu,about}.png`, `phone-{light,dark}-runs.png`, `desktop-light-help.png`.
- The temp server and gates were stopped by PID.

**Notes.**
- Caddy's public list has no `/icon-maskable-*.png` or `/version.json`. Both are only fetched by signed-in pages, so this is fine; add them to Caddy if install from a signed-out browser should show maskable icons.
- The app also accepts the comma-separated `GATE_ASSERTION_PUBKEY` for key rotation.

**Live checks after merge.**
1. Set `SPECBOOK_DEMO_ORIGIN=https://specbook-demos.easonsi.site` in the `specbook` unit, rebuild, and restart.
2. `curl https://specbook.easonsi.site/health` shows only `{ok, db, commit}`, and the commit matches the merge.
3. Signed in at https://specbook.easonsi.site: pages and `/api/meta` work, and the About page shows the commit and served build. Without a session, `/api/meta` is stopped by the gate.
4. Open a demo: it lands on `specbook-demos.easonsi.site/demos/...` and its assets load. `https://specbook-demos.easonsi.site/api/meta` is 404.
5. Install to the home screen on iOS and desktop Chrome: icon, standalone, SW active (About → Environment).

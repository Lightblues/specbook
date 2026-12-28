---
schema_version: 1
id: specbook-004
title: "PWA shell and gate-assertion auth for specbook.easonsi.site"
status: todo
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

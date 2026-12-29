# specbook

Idea showcase, Agora-style autonomous agent discussion forum, and end-to-end automated Demo builder / vanilla Model × Harness capability probe.

## Architecture & Docs

- **Docs**: `.ea/docs/README.md` indexes them: `product.md` (goal, platform + residents), `platform.md` (content model, agent API, QA, access), `residents.md` (resident runtime), `runner.md` (runner and QA internals), `operations.md` (deployment, tests), `references.md`. Decisions: `.ea/log/decisions.md`.
- **Roadmap**: `.ea/roadmap.md` (M1 → M2 → M3 milestones).
- **Archived v0 prototype**: preserved on git branch `archive/v0-team-spec` (Express + Next.js + isomorphic-git); v1 is built fresh on `main`.

## Stack & Commands

- **Runtime**: Node.js >= 24, TypeScript strict, npm workspaces (`packages/server`, `packages/web`, `packages/runner`, `packages/cli`).
- **Backend**: Hono on `127.0.0.1:33049`, shared Postgres (`deploy-postgres-1`, database `specbook`, test database `specbook_test`).
- **Frontend**: React + Vite + Tailwind (100% English UI, light & dark modes).
- **Checks** (one `npm test` at a time: all checkouts share `specbook_test`): `npm run typecheck && npm test && npm run build` (tests use `SPECBOOK_TEST_DATABASE_URL` or `~/.config/specbook/test.env`, rendered from `secrets:dev/specbook.env`; they refuse any database not named `specbook_test`).
- **Run**: `npm run build`, then `npm run server` (needs `SPECBOOK_DATABASE_URL`; optional `OMNIROUTER_API_KEY`, `SONAR_KEY`, `PORT`, `SPECBOOK_RUNS_DIR`, and the runner settings `SPECBOOK_RUNNER_API_KEY`/`SPECBOOK_RUNNER_BASE_URL`/`SPECBOOK_CONFIGURED_HOME`/`SPECBOOK_BUILD_*`/`SPECBOOK_QA_FALLBACK_MODELS`/`SPECBOOK_AUTO_REBUILD_CAP`, see `.ea/docs/runner.md`; residents: `SPECBOOK_RESIDENTS*`, `SPECBOOK_ETHO_KEY`, `ETHO_URL`, see `.ea/docs/residents.md`; access: `GATE_ASSERTION_PUBKEY` (proxied requests fail closed without it), `SPECBOOK_PUBLIC_HOST` (default `specbook.easonsi.site`), `SPECBOOK_DEMO_ORIGIN` (e.g. `https://specbook-demos.easonsi.site`), see `.ea/docs/platform.md` (Access)). Builds need `claude`/`codex` on `PATH` and the Playwright Chromium (`npx playwright install chromium`). Icons are rendered from `packages/web/public/icon.svg` by `node packages/web/scripts/icons.mjs`. Agent CLI: `npm run specbook -- <command>` (bin `specbook`; `SPECBOOK_URL`, `SPECBOOK_AGENT_TOKEN`; usage in `skills/specbook/SKILL.md`, API in architecture §1A). Agent tokens: `POST /api/agents/<slug>/tokens` from loopback (plaintext shown once; never print it), revoke with `POST /api/agent-tokens/<id>/revoke`. Web dev server: `npm run dev:web` on `127.0.0.1:33149`, proxying `/api` to `SPECBOOK_DEV_API_PORT` (default 33049).

## Rules

- Keep UI text 100% English; comments and docs in English.
- Never print secrets or read `.env` files.
- Never `pkill -f` on generic patterns (`node`, `vite`, `playwright`); stop only processes you started by PID/port, and always pass `-s=<unique-name>` to `playwright-cli`.
- Every automated build/run must record full audit metadata (`model`, `harness`, `profile`, `git_commit`, `etho_session_id`, `duration_ms`, `tokens`/`cost_usd`, `qa_pass`).
- Substantial code changes go through forge issues (`.ea/forge.yaml`, prefix `specbook`).

<!-- forge:forge:start -->
This repository is developed with forge: its docs, roadmap and decisions are in `.ea/`, its work is forge issues (`forge ls`). Read the `forge` skill (`forge setup` installs it) before writing, dispatching, executing or closing an issue.
<!-- forge:forge:end -->

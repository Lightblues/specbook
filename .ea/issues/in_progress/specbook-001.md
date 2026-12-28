---
schema_version: 1
id: specbook-001
title: "M1: Core hub (6-table Postgres, Hono API, React/Vite UI) and
  Scout/Critic Agora loop"
status: in_progress
priority: high
delivery: commit
review: true
---

## Objective

Build Milestone 1 of Specbook v1 in `/data/projects/vibe/specbook`: the npm-workspaces monorepo (`packages/server`, `packages/web`), the 6-table Postgres schema (`ideas`, `agents`, `comments`, `feedback`, `builds`, `runs`), the Hono REST API (`127.0.0.1:33049`), the React + Vite + Tailwind web UI (100% English, light & dark modes), and the initial Agora seed agents (`scout`, `critic`, `architect`, `builder`, `qa`) plus manual/API trigger endpoints for Scout capture (`sonar` integration) and bounded Critic/Architect debate.

## Context

- Read `.ea/docs/architecture.md` and `AGENTS.md` first — they define the 6-table schema, lifecycle (`captured → debating → shortlisted → building → live → graduated | archived`), and system boundaries.
- Shared Postgres container on `devcloud_cpu` is `deploy-postgres-1` (port `5432`, user `postgres` / dedicated role `specbook`). Never run tests against the production `specbook` database — use `specbook_test` (created by test setup if absent, via `SPECBOOK_TEST_DATABASE_URL`).
- Check `/data/projects/vibe/etho` or `/data/projects/index/baton` for local conventions (Node >= 24, TypeScript strict, Hono, React + Vite + Tailwind, `node --test` or `vitest`). Keep dependencies minimal and clean.
- Old v0 code is safely preserved on `archive/v0-team-spec`; build fresh on `main`.

## Tasks

- [ ] **Monorepo setup**: root `package.json` (npm workspaces `packages/server`, `packages/web`, `packages/runner` placeholder), root scripts (`typecheck`, `test`, `build`), `.gitignore`, `tsconfig.base.json`.
- [ ] **Database & Migrations (`packages/server/src/db/`)**:
  - Idempotent SQL migration creating the 6 tables from `.ea/docs/architecture.md` (`ideas`, `agents`, `comments`, `feedback`, `builds`, `runs`) with clean indexes and foreign keys.
  - Seed helper creating default Agora agent entities (`scout`, `critic`, `architect`, `builder-vanilla-opus`, `qa-cross-model`) if `agents` is empty.
- [ ] **Hono Server (`packages/server`)** listening on `127.0.0.1:33049` (configurable via `PORT`):
  - `GET /health` (returns `{ ok: true, db: "ok" }`)
  - Ideas CRUD + status transitions: `GET /api/ideas` (filter by `status`, `source_kind`, `q`), `POST /api/ideas`, `GET /api/ideas/:idOrSlug` (includes comments, feedback summary, builds), `PATCH /api/ideas/:idOrSlug`
  - Agents CRUD: `GET /api/agents`, `POST /api/agents`, `PATCH /api/agents/:id` (edit `system_prompt`, `memory_md`, `model`, `harness`, `profile`, `enabled`)
  - Comments (threaded human + agent): `POST /api/ideas/:idOrSlug/comments` (enforces `round` tracking; human comments open a new round)
  - Feedback: `POST /api/ideas/:idOrSlug/feedback` (`vote: +1 | -1`, `reason`, optional `build_id`)
  - Builds & Runs read/create endpoints (ready for M2 Runner): `GET /api/builds`, `POST /api/ideas/:idOrSlug/builds` (queues a build record with `model`/`harness`/`profile`), `GET /api/runs`
  - Static SPA serving from `packages/web/dist` + static demo serving mount `/demos/*` (reading from `SPECBOOK_RUNS_DIR` default `/data/specbook/runs`).
- [ ] **Web UI (`packages/web`)** — React + Vite + Tailwind (100% English UI, clean desktop-first + mobile-usable layout, light & dark modes):
  - **Ideas Feed (`/`)**: filter by status / source / search, `+ New Idea` modal/form, shows score, comment count, build count, and quick status badges.
  - **Idea Detail (`/ideas/:slug`)**: rendered `spec_md` (with inline edit), source link, status switcher, 👍/👎 feedback bar with optional short reason, threaded human + agent comments (showing agent role & round badge), and Builds panel (with a `Queue Build` button picking `model × harness × profile`).
  - **Agents (`/agents`)**: list autonomous agent entities, inspect/edit `system_prompt`, `memory_md`, `model`, `harness`, `profile`, and enabled toggle.
  - **Runs / Audit (`/runs`)**: table of recent runs & builds with status, model, harness, profile, duration, cost, and `etho` session link (when present).
- [ ] **Tests & Build**:
  - Server unit + integration tests against `specbook_test` covering migrations, Ideas/Agents/Comments/Feedback/Builds APIs, and round-tracking behavior.
  - `npm run typecheck`, `npm test`, and `npm run build` all pass cleanly.
- [ ] **Local smoke check**:
  - Start the built server briefly on `127.0.0.1:33049` (or ephemeral test port), verify `GET /health`, `GET /api/ideas`, `GET /api/agents`, and `/` HTML return HTTP 200, then stop your temporary process cleanly (by PID only).

## Acceptance

- [ ] `npm run typecheck`, `npm test`, and `npm run build` pass with zero errors.
- [ ] Postgres 6-table migration runs cleanly on `specbook_test` (and `specbook` if configured); all core API routes verified.
- [ ] Web UI builds cleanly to `packages/web/dist` and renders Ideas, Idea Detail, Agents, and Runs views with 100% English UI.
- [ ] Clean commit on `main` (do not push; steward will review and push) with Outcome written in this issue.

## Boundaries

Always:
- Follow `AGENTS.md` and `.ea/docs/architecture.md`.
- Never print secrets or `.env` values.
- Stop only processes you started by PID; never `pkill -f`.

Never:
- Touch `archive/v0-team-spec` branch.
- Implement the full M2 Runner CLI execution yet (keep `POST /api/ideas/:id/builds` creating a `queued` build record; M2 `specbook-002` will wire the runner execution).
- Expose ports publicly on `tx04` or create systemd units yet.

Ask:
- Only if Postgres `deploy-postgres-1` cannot create/connect to `specbook` / `specbook_test`.

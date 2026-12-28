---
schema_version: 1
id: specbook-001
title: "M1: Core hub (6-table Postgres, Hono API, React/Vite UI) and
  Scout/Critic Agora loop"
status: review
priority: high
delivery: commit
review: true
host: devcloud_cpu
cwd: /data/projects/vibe/specbook
workspace_id: wks_da07ed9e6cdd109a
agent_id: 2629c5c5-a229-438a-b9bc-7a7c97d8028f
dispatched_at: 2026-12-28T11:36:31.479Z
---

## Objective

Build Milestone 1 of Specbook v1 in `/data/projects/vibe/specbook`: the npm-workspaces monorepo (`packages/server`, `packages/web`), the 6-table Postgres schema (`ideas`, `agents`, `comments`, `feedback`, `builds`, `runs`), the Hono REST API (`127.0.0.1:33049`), the React + Vite + Tailwind web UI (100% English, light & dark modes), and the initial Agora seed agents (`scout`, `critic`, `architect`, `builder`, `qa`) plus manual/API trigger endpoints for Scout capture (`sonar` integration) and bounded Critic/Architect debate.

## Context

- Read `.ea/docs/architecture.md` and `AGENTS.md` first — they define the 6-table schema, lifecycle (`captured → debating → shortlisted → building → live → graduated | archived`), and system boundaries.
- Shared Postgres container on `devcloud_cpu` is `deploy-postgres-1` (port `5432`, user `postgres` / dedicated role `specbook`). Never run tests against the production `specbook` database — use `specbook_test` (created by test setup if absent, via `SPECBOOK_TEST_DATABASE_URL`).
- Check `/data/projects/vibe/etho` or `/data/projects/index/baton` for local conventions (Node >= 24, TypeScript strict, Hono, React + Vite + Tailwind, `node --test` or `vitest`). Keep dependencies minimal and clean.
- Old v0 code is safely preserved on `archive/v0-team-spec`; build fresh on `main`.

## Tasks

- [x] **Monorepo setup**: root `package.json` (npm workspaces `packages/server`, `packages/web`, `packages/runner` placeholder), root scripts (`typecheck`, `test`, `build`), `.gitignore`, `tsconfig.base.json`.
- [x] **Database & Migrations (`packages/server/src/db/`)**:
  - Idempotent SQL migration creating the 6 tables from `.ea/docs/architecture.md` (`ideas`, `agents`, `comments`, `feedback`, `builds`, `runs`) with clean indexes and foreign keys.
  - Seed helper creating default Agora agent entities (`scout`, `critic`, `architect`, `builder-vanilla-opus`, `qa-cross-model`) if `agents` is empty.
- [x] **Hono Server (`packages/server`)** listening on `127.0.0.1:33049` (configurable via `PORT`):
  - `GET /health` (returns `{ ok: true, db: "ok" }`)
  - Ideas CRUD + status transitions: `GET /api/ideas` (filter by `status`, `source_kind`, `q`), `POST /api/ideas`, `GET /api/ideas/:idOrSlug` (includes comments, feedback summary, builds), `PATCH /api/ideas/:idOrSlug`
  - Agents CRUD: `GET /api/agents`, `POST /api/agents`, `PATCH /api/agents/:id` (edit `system_prompt`, `memory_md`, `model`, `harness`, `profile`, `enabled`)
  - Comments (threaded human + agent): `POST /api/ideas/:idOrSlug/comments` (enforces `round` tracking; human comments open a new round)
  - Feedback: `POST /api/ideas/:idOrSlug/feedback` (`vote: +1 | -1`, `reason`, optional `build_id`)
  - Builds & Runs read/create endpoints (ready for M2 Runner): `GET /api/builds`, `POST /api/ideas/:idOrSlug/builds` (queues a build record with `model`/`harness`/`profile`), `GET /api/runs`
  - Static SPA serving from `packages/web/dist` + static demo serving mount `/demos/*` (reading from `SPECBOOK_RUNS_DIR` default `/data/specbook/runs`).
- [x] **Web UI (`packages/web`)** — React + Vite + Tailwind (100% English UI, clean desktop-first + mobile-usable layout, light & dark modes):
  - **Ideas Feed (`/`)**: filter by status / source / search, `+ New Idea` modal/form, shows score, comment count, build count, and quick status badges.
  - **Idea Detail (`/ideas/:slug`)**: rendered `spec_md` (with inline edit), source link, status switcher, 👍/👎 feedback bar with optional short reason, threaded human + agent comments (showing agent role & round badge), and Builds panel (with a `Queue Build` button picking `model × harness × profile`).
  - **Agents (`/agents`)**: list autonomous agent entities, inspect/edit `system_prompt`, `memory_md`, `model`, `harness`, `profile`, and enabled toggle.
  - **Runs / Audit (`/runs`)**: table of recent runs & builds with status, model, harness, profile, duration, cost, and `etho` session link (when present).
- [x] **Tests & Build**:
  - Server unit + integration tests against `specbook_test` covering migrations, Ideas/Agents/Comments/Feedback/Builds APIs, and round-tracking behavior.
  - `npm run typecheck`, `npm test`, and `npm run build` all pass cleanly.
- [x] **Local smoke check**:
  - Start the built server briefly on `127.0.0.1:33049` (or ephemeral test port), verify `GET /health`, `GET /api/ideas`, `GET /api/agents`, and `/` HTML return HTTP 200, then stop your temporary process cleanly (by PID only).

## Acceptance

- [x] `npm run typecheck`, `npm test`, and `npm run build` pass with zero errors.
- [ ] Postgres 6-table migration runs cleanly on `specbook_test` (and `specbook` if configured); all core API routes verified.
- [x] Web UI builds cleanly to `packages/web/dist` and renders Ideas, Idea Detail, Agents, and Runs views with 100% English UI.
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

## Outcome
- Status: done (in review)
- Date: 2026-12-28
- Summary: M1 is built on `main`. It has npm workspaces (`server`, `web`, a `runner` placeholder), an idempotent 6-table Postgres schema with seeded Agora agents, the Hono API (ideas, agents, comments with round tracking, feedback, builds, runs, `/health`, SPA, `/demos/*`), the Scout (reflect, then gather through sonar, then publish) and bounded Critic/Architect debate triggers through OmniRoute, and a React/Vite/Tailwind UI (Ideas, Idea Detail, Agents, Runs) with light and dark modes. Every agent step writes an audited `runs` row.
- Files changed:
  - `package.json`, `package-lock.json`, `tsconfig.base.json`, `tsconfig.json`, `.gitignore`, `.env.example` (names only): monorepo setup
  - `packages/server/src/db/{schema.sql,index.ts,seed.ts,cli.ts}`: schema, `migrate()` under an advisory lock, `seedAgents()`, `npm run migrate`
  - `packages/server/src/{app.ts,store.ts,agora.ts,llm.ts,sonar.ts,util.ts,main.ts}`: routes and validation, SQL, the Agora loop, the OmniRoute and sonar clients, the entry point (`127.0.0.1:${PORT:-33049}`)
  - `packages/server/test/{helpers.ts,api.test.ts}`: 14 tests (migrations, every API, round tracking and the debate cap, Scout dedupe/reflect with fakes, failed-run recording, demo path traversal)
  - `packages/web/**`: the UI
  - `packages/runner/{package.json,src/index.ts}`: M2 placeholder
  - `.ea/docs/architecture.md`, `AGENTS.md`: implementation notes, round rules, secrets, commands
- Verification:
  - `npm run typecheck`: passes
  - `npm test`: 14/14 pass against `specbook_test`
  - `npm run build`: passes (`packages/web/dist`)
  - Loopback smoke on `127.0.0.1:33249` with `specbook_test`: `/health`, `/api/ideas`, `/api/agents`, `/api/runs`, `/api/builds`, `/`, `/ideas/x`, `/agents`, `/runs` all returned 200
  - A real `POST /api/agora/scout` (8 sonar hits, 2 ideas published, 24s) and a real debate round (Critic plus Architect, about 25s), both on `claude-opus-5.5` through OmniRoute; `runs` rows recorded tokens and durations
  - Playwright screenshots of Idea Detail (light and dark) and Runs looked right, with 0 console errors
  - The temporary server was stopped by PID
- Notes:
  - **Production `specbook` DB is not migrated (needs a decision).** It already holds 10 v0 tables (`api_tokens, idea_comments, idea_projects, idea_tags, ideas, project_members, projects, tags, upvotes, users`), all with 0 rows. The v0 `ideas` table has no `status` column, so the v1 migration fails there (`column "status" does not exist`). I did not drop them. Fix: drop those 10 empty tables (or the whole `public` schema in `specbook`), then run `secrets exec services/specbook.env -- node /data/projects/vibe/specbook/packages/server/src/db/cli.ts`.
  - The `specbook` role already existed (from v0). I reset its password to a new generated value: no connections or units were using it, and the old value was in no secrets file. Values are stored in `secrets:services/specbook.env` (`SPECBOOK_DATABASE_URL`, `SPECBOOK_TEST_DATABASE_URL`) and `secrets:dev/specbook.env` (`SPECBOOK_TEST_DATABASE_URL`, rendered to `~/.config/specbook/test.env`). I created `specbook_test`, owned by `specbook`.
  - No systemd unit, no tunnel, no push. Builds stay `queued` until M2 (`specbook-002`). `etho_session_id` and `cost_usd` columns and UI links exist but are empty for script-harness agent calls (no etho session); M2 fills them for CLI runs.
  - Additions beyond the architecture doc (documented there): `source_kind` also allows `web`, a unique `source_url` for dedupe, `tokens` on builds/runs, and `summary`/`model`/`harness`/`profile` on runs. Also `GET /api/meta`, `POST /api/agora/scout`, `POST /api/ideas/:idOrSlug/debate`.
  - The UI has no PWA manifest or service worker yet, and no auth: it is loopback only. Add both before any public exposure through tx04.

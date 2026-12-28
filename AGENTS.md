# specbook

Idea showcase, Agora-style autonomous agent discussion forum, and end-to-end automated Demo builder / vanilla Model × Harness capability probe.

## Architecture & Docs

- **Architecture & Runner Lessons (SSOT)**: `.ea/docs/architecture.md` (data model, Agora loop, Vanilla vs Configured Runner design distilled from `kiln` & `puzzle-jam`, Demo hosting, and audit linkage to `etho`).
- **Roadmap**: `.ea/roadmap.md` (M1 → M2 → M3 milestones).
- **Archived v0 prototype**: preserved on git branch `archive/v0-team-spec` (Express + Next.js + isomorphic-git); v1 is built fresh on `main`.

## Stack & Commands

- **Runtime**: Node.js >= 24, TypeScript strict, npm workspaces (`packages/server`, `packages/web`, `packages/runner`).
- **Backend**: Hono on `127.0.0.1:33049`, shared Postgres (`deploy-postgres-1`, database `specbook`, test database `specbook_test`).
- **Frontend**: React + Vite + Tailwind (100% English UI, light & dark modes).
- **Checks**: `npm run typecheck && npm test` (never run tests against the production `specbook` database).

## Rules

- Keep UI text 100% English; comments and docs in English.
- Never print secrets or read `.env` files.
- Never `pkill -f` on generic patterns (`node`, `vite`, `playwright`); stop only processes you started by PID/port, and always pass `-s=<unique-name>` to `playwright-cli`.
- Every automated build/run must record full audit metadata (`model`, `harness`, `profile`, `git_commit`, `etho_session_id`, `duration_ms`, `tokens`/`cost_usd`, `qa_pass`).
- Substantial code changes go through forge issues (`.ea/forge.yaml`, prefix `specbook`).

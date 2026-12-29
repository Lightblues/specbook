# Operations

- **Service**: `specbook` (`127.0.0.1:33049`), served by Hono (`packages/server`) hosting both `/api/*`, the SPA (`packages/web/dist`), and static Demo previews (`/demos/<slug>/<buildId>/*`).
- **Database**: `specbook` (prod) and `specbook_test` (tests) in `deploy-postgres-1`.
- **Workspace root**: `/data/specbook/runs/` (per-build isolated workspaces, logs, screenshots, and built `dist/` artifacts). `/demos/<slug>/<buildId>/*` serves `<SPECBOOK_RUNS_DIR>/<slug>/<buildId>/dist/`.
- **Public**: `https://specbook.easonsi.site` (app) and `https://specbook-demos.easonsi.site` (demos), both tx04 Caddy `gate_all` → 127.0.0.1:33049; see `platform.md` (Access).
- **Secrets**: `secrets:services/specbook.env` (`SPECBOOK_DATABASE_URL`, `SPECBOOK_TEST_DATABASE_URL`, `GATE_ASSERTION_PUBKEY`); `secrets:dev/specbook.env` (`SPECBOOK_TEST_DATABASE_URL`), rendered to `~/.config/specbook/test.env`, which the tests read when the env var is unset. Tests refuse any URL that does not end in `/specbook_test` and drop and recreate every table there.

## Tests

- `npm run typecheck && npm test && npm run build`. Tests use `SPECBOOK_TEST_DATABASE_URL` or
  `~/.config/specbook/test.env` and refuse any database not named `specbook_test`; `freshDb` drops every table.
- **One test database means one test run at a time.** On 2026-12-29 specbook-008 and specbook-009 ran tests in
  parallel (main checkout and a worktree) and wiped each other's tables, producing random server-test failures.
  Until there is one test database per worktree, do not run `npm test` in two checkouts at once.

## Environment

The server's variables are listed in `AGENTS.md`; runner variables in [`runner.md`](runner.md#implementation),
resident variables in [`residents.md`](residents.md) and the `/api/residents` section of [`platform.md`](platform.md).

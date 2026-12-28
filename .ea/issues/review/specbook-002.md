---
schema_version: 1
id: specbook-002
title: "M2: Local Vanilla/Configured Runner, static Demo preview, deterministic
  QA smoke, and etho linkage"
status: review
priority: high
delivery: commit
review: true
host: devcloud_cpu
cwd: /data/projects/vibe/specbook
workspace_id: wks_da07ed9e6cdd109a
agent_id: 6ee11e9e-830a-4bdf-bc25-2a8a3c715489
dispatched_at: 2026-12-28T12:01:19.360Z
---

## Objective

Implement Milestone 2 (`packages/runner` + server/web wiring): a pluggable, cleanly isolated local Runner (`LocalRunner` behind a `RunnerBackend` interface) that turns any Specbook Idea into a live static Web Demo using `vanilla` or `configured` harness profiles (`claude` and `codex` CLIs over CBI/OmniRoute, extensible to `antigravity`/`grok`), runs a deterministic zero-LLM Playwright QA smoke check on `dist/`, links full audit metadata (`turns`, `duration_ms`, `cost_usd`, `git_commit`, `etho_session_id`, `qa_pass`, `qa_report_json`) into Postgres, and exposes live preview links in the UI.

## Context

- Read `.ea/docs/architecture.md` (§3 Runner Lessons Distilled from `kiln` & `puzzle-jam`) and `AGENTS.md` carefully before writing code.
- Key invariants from `kiln` and `puzzle-jam`:
  1. **Clean isolated env (`vanilla` vs `configured`)**: construct child env from an explicit allowlist (no blind `...process.env` leak of unrelated host keys/configs). Give each build an isolated `HOME` under `/data/specbook/runs/<slug>/<buildId>/home`:
     - `vanilla`: empty `HOME` (zero `CLAUDE.md`, zero custom compaction window, zero Paseo plugins, zero extra skills/MCP) — pure upstream CLI given only `SPEC.md` and workspace dir.
     - `configured`: mounts configured user rules/skills/compaction into the isolated `HOME`.
  2. **Model alias pinning**: when running `claude`, pin `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL` together, plus `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and `DISABLE_AUTOUPDATER=1`. Use OmniRoute CBI loopback (`http://127.0.0.1:33036` / `etho-tap` `http://127.0.0.1:33034` if configured via env) with the scoped CBI key from `secrets:services/specbook.env` (never print secret values).
  3. **Process & shared-machine hygiene**: spawn child in its own process group (`detached: true`); on timeout or cancel kill strictly by `-pgid` (`process.kill(-pid, ...)`), never `pkill`. Set `PLAYWRIGHT_CLI_SESSION=sb-<buildId>` (unique per build).
  4. **Falsifiable deterministic QA smoke**: serve the built `dist/` directory on an ephemeral loopback port (`0`), open it in headless Playwright/Chromium (or `playwright-cli -s=sb-qa-<buildId>`), assert HTTP 200, zero `console.error` / `pageerror`, non-empty DOM text/elements, **non-blank rendered screenshot** (pixel variance check — never let a blank canvas pass!), and both desktop (`1280x800`) and mobile (`390x844`) viewports. Save screenshots under `/data/specbook/runs/<slug>/<buildId>/qa/`.

## Tasks

- [x] **Pluggable Runner Core (`packages/runner/src/`)**:
  - `types.ts`: `RunnerBackend`, `BuildJob`, `BuildResult`, `QaReport`, `HarnessAdapter`.
  - `env.ts`: `buildCleanEnv({ profile, isolatedHome, harness, model, routerBaseUrl, routerApiKey, buildId })` with unit tests verifying zero host-secret leakage and full model-alias pinning.
  - `adapters/`: harness command builders + JSONL stream parsers for `claude` (`claude -p ... --dangerously-skip-permissions --max-turns N --output-format stream-json --verbose`) and `codex` (`codex exec ...`), extensible via a clean registry map. Extract `session_id` (for `etho_session_id`), `turns`, `tokens`, `cost_usd` from CLI output where available.
  - `qa.ts`: deterministic static `dist/` smoke checker (ephemeral HTTP server + headless browser check + non-blank pixel variance check + desktop/mobile screenshots + `qa_report_json`). Must fail loudly on a blank HTML page or console error (tested explicitly!).
  - `local.ts`: `LocalRunner` implementing `RunnerBackend`:
    - Prepares `/data/specbook/runs/<slug>/<buildId>/` (`workspace/`, `home/`, `qa/`, `run.jsonl`, `SPEC.md`), initializes a git repo in `workspace/`, runs the adapter in its own process group with hard timeout (default 15 min) & `max_turns` (default 40).
    - Commits resulting workspace (`git_commit`), verifies `dist/index.html` exists (copies/builds if needed), runs `qa.ts`, returns structured `BuildResult` with `preview_url: /demos/<slug>/<buildId>/`.
- [x] **Server & Executor Wiring (`packages/server`)**:
  - Wire `LocalRunner` into `packages/server` with a lightweight in-process build queue (bounded concurrency, default 2) so `POST /api/ideas/:idOrSlug/builds` can immediately start executing (default `run: true`, or `run: false` for unit tests / queue-only).
  - Add `POST /api/builds/:id/cancel` (kills `-pgid` cleanly and marks build/run `stopped`/`failed`).
  - Update `builds` + `runs` + `ideas.status` (`building → live` on QA pass, or `failed` with full `qa_report_json` & log path) atomically in Postgres.
  - Serve QA screenshots & static Demo files cleanly under `/demos/<slug>/<buildId>/*` (with path-traversal protection).
- [x] **Web UI Updates (`packages/web`)**:
  - On Idea Detail `/ideas/:slug`: show live build status (`queued | running | qa | live | failed`), `Open Demo ↗` button (when `preview_url` is ready), `QA Pass / Fail` badge with expandable QA report & screenshots, `Cancel` button while running, and `etho` session link when `etho_session_id` is recorded.
  - On `/runs`: show `model × harness × profile`, QA badge, turns, duration, cost, and `etho` link.
- [x] **Tests & Real End-to-End Verification**:
  - Unit tests (`packages/runner/test/` + `packages/server/test/`): clean env allowlist, `vanilla` vs `configured` home isolation, process-group timeout/cancel, QA smoke **negative test** (fails on blank page and on `console.error`) + **positive test** (passes on valid interactive HTML), server build-lifecycle transition tests (with fake runner) on `specbook_test`.
  - **One real end-to-end local build smoke** on `specbook_test` (using a tiny sample Idea, e.g., "Pomodoro Timer with keyboard shortcuts", running `claude` + `claude-opus-5.5` in `vanilla` profile via CBI): verify real `dist/index.html` generated, deterministic QA smoke PASS, non-blank screenshot saved, `builds` + `runs` audit row populated, and temporary server stopped cleanly by PID.
- [x] Update `.ea/docs/architecture.md` with any refined M2 details (env vars, `LocalRunner` layout, QA checks).

## Acceptance

- [x] `npm run typecheck`, `npm test`, and `npm run build` pass cleanly (all tests run only on `specbook_test`).
- [x] QA smoke unit tests prove both rejection of blank/errored pages and acceptance of a valid page.
- [x] One real `vanilla` CLI build end-to-end smoke verified (Demo HTML produced, QA report + screenshot generated, audit fields recorded).
- [ ] Committed cleanly on `main` (do not push; steward will review and push) with Outcome written in this issue.

## Boundaries

Always:
- Follow `AGENTS.md` and `.ea/docs/architecture.md`.
- Never print secrets or `.env` values.
- Kill only child process groups you spawned (`-pgid`) and stop any temporary server by PID; never `pkill -f`.

Never:
- Touch `archive/v0-team-spec` branch or production `specbook` DB during tests.
- Modify Paseo's host configuration (`/root/.paseo/config.json`) or global `~/.claude` files.
- Push to remote (steward reviews and pushes).

Ask:
- Only if a required CLI (`claude` / `codex`) or Playwright browser binary is missing or unreachable on `devcloud_cpu`.

## Outcome
- Status: done
- Date: 2026-12-28
- Summary: `@specbook/runner` adds `LocalRunner`, which runs `claude`/`codex` with a clean allowlisted env and an isolated HOME, all five model aliases pinned, a process-group kill on timeout or cancel, and a git commit of the workspace. It also runs a deterministic Playwright QA smoke over `dist/` (pixel-variance blank check, console/page errors, failed/external requests, desktop + mobile screenshots). The server gets an in-process `BuildExecutor` (concurrency 2, cancel, recovery on start, transactional builds/runs/ideas updates) and serves the demo plus its QA artifacts under `/demos/`. The UI shows live build status, Open Demo, the QA badge with an expandable report and screenshots, Cancel, and the etho link. A real vanilla `claude` + `claude-opus-5.5` build of a Pomodoro idea went live with QA passing.
- Files changed:
  - `packages/runner/src/{types,env,proc,qa,png,static,local,index}.ts`, `packages/runner/src/adapters/{claude,codex,index}.ts`: runner core
  - `packages/runner/test/runner.test.ts`: env allowlist, alias pinning, vanilla/configured HOME, adapter parsing, pgid timeout/cancel (grandchild killed), traversal, QA negative cases (blank page, blank canvas, console.error, pageerror, 404 asset, external CDN, missing dist) and positive case, LocalRunner with a fake harness (env dump shows no host key)
  - `packages/server/src/executor.ts` (new), `app.ts` (`run` flag, `GET /api/builds/:id`, `POST /api/builds/:id/cancel`, `/demos/<slug>/<id>/*` + `__qa/` allowlist, `meta.runner`), `main.ts` (runner wiring, recover, shutdown), `package.json`
  - `packages/server/test/builds.test.ts`: lifecycle with a fake runner on `specbook_test` (live, QA fail, cancel running/queued/409, recovery)
  - `packages/web/src/{components.tsx,lib/api.ts,pages/idea.tsx,pages/runs.tsx}`: build UI
  - `.ea/docs/architecture.md` §3E, `AGENTS.md` Run line, `.env.example`, `tsconfig.json`, `package-lock.json`
- Verification:
  - `npm run typecheck && npm test && npm run build`: all pass, 37/37 tests (DB tests on `specbook_test` only).
  - Real E2E: a temporary server ran on `127.0.0.1:33249` (PID 750052) against `specbook_test` with `SPECBOOK_RUNS_DIR=/data/specbook/e2e-runs` and router `http://127.0.0.1:33034/omni` (etho-tap → OmniRoute → CBI). Idea `pomodoro-timer-with-keyboard-shortcuts`, build `14d485c8-25a1-469e-aebd-6a26ed7cfd97` went `queued → running → qa → live` in 203 s: `qa_pass=true`, 9 turns, 204,865 tokens, $0.3135, `git_commit 030c5cd`, `etho_session_id 0c8d0b1f-e010-4a90-8da8-1e08ec4fa52e` (`etho wire 0c8d0b1f…` lists its tap exchanges #187697…). Pixel σ was 26.6 on desktop and 38.0 on mobile, with 0 console errors. The idea's status became `live`. The `runs` row has status `succeeded`, exit code 0 and `log_path`. The demo and both screenshots served 200. A Playwright run of the idea page (QA report expanded) and of `/runs` showed 0 console errors. The server was stopped by PID; no build processes were left.
- Notes:
  - Claude Code refuses `--dangerously-skip-permissions` as root unless `IS_SANDBOX=1`, so the clean env sets it for `claude` (documented in §3E).
  - The isolated HOME keeps the transcript away from `etho-collect`, so etho has only the wire records (via etho-tap), not a parsed session page. The UI's `etho/s/<id>` link may 404 until etho indexes tap-only sessions or the runner uploads `run.jsonl`. Possible follow-up.
  - `codex` adapter is unit-tested only (no real codex build was run). `antigravity`/`grok` have no adapter and fail the build with a clear error.
  - Cross-model LLM QA (layer 2 of §3C) is not part of this issue.
  - The E2E artifacts stay in `/data/specbook/e2e-runs/` and the rows in `specbook_test`. The next `npm test` drops those rows.
  - `packages/web/public/` and `paseo.json` were untracked before I started; they are not mine and are not committed.

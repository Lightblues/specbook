---
schema_version: 1
id: specbook-003
title: "M2b: independent cross-model QA gate and comment-triggered incremental
  rebuilds"
status: review
priority: high
delivery: commit
review: true
---

## Objective

Add layer 2 of the QA gate from `.ea/docs/architecture.md` §3C: after the deterministic smoke passes, a QA agent on a **different model than the builder** reviews `SPEC.md`, the desktop and mobile screenshots and the live DOM, and writes a structured verdict (`pass`, `blockers`, `majors`, `scores`) that decides whether the build goes `live`. Also close the loop from a reviewer comment to a new build: a human or agent comment on an Idea that asks for a change can start an **incremental rebuild** that continues from the previous build's workspace commit instead of starting from scratch. Every step is audited like the existing ones.

## Context

- Read `AGENTS.md` and `.ea/docs/architecture.md` (§3C, §3E) first. The M2 runner is `packages/runner` (`LocalRunner`, `qa.ts` smoke, `adapters/claude.ts`, `adapters/codex.ts`); the build queue is `packages/server/src/executor.ts`. Builds are stored under `<runsDir>/<slug>/<buildId>/{workspace,home,qa,run.jsonl,SPEC.md}`.
- The `qa-cross-model` seed agent (`packages/server/src/db/seed.ts`) is `gpt-6-astra` on `codex`. You decide how it runs: as a plain LLM call through OmniRoute (`packages/server/src/llm.ts`) with the screenshots as images and a trimmed DOM/text dump as context, or as a harness run in its own isolated HOME. The plain LLM call is the default suggestion (cheaper, deterministic inputs); pick the harness only if it gives a clearly better verdict, and say why in the Outcome. Check that `gpt-6-astra` accepts image input through OmniRoute; if it does not, use another model that is never the builder's model and record which one.
- Lessons that must hold (from `puzzle-jam`):
  1. **QA never uses the builder's model.** If the configured QA model equals the build's model, choose a fallback from a different family and record it.
  2. **QA cannot weaken the spec.** It reads `SPEC.md` read-only. An incremental rebuild must not edit or drop an acceptance check of `SPEC.md` silently: the rebuild prompt says so, and after the rebuild the runner diffs `SPEC.md` and fails the build when an acceptance item was removed.
  3. **Checks must be able to fail.** Unit tests prove the gate rejects a build when the QA verdict has a blocker, when the QA reply is unparseable (fail closed), and when the QA model call fails.
- OmniRoute key: `OMNIROUTER_API_KEY` in `secrets:services/specbook.env` (key `specbook-server`), allowed models `claude-opus-5.5`, `claude-sonnet-5.5`, `gpt-6-astra`, `deepseek-v4.1-flash`. Never print it. The runner goes through etho-tap (`SPECBOOK_RUNNER_BASE_URL=http://127.0.0.1:33034/omni`).
- The live service is the systemd unit `specbook` on `127.0.0.1:33049` against the **production** database. Do not restart it or write to its database; run your E2E on a temporary server on another port against `specbook_test`, and stop it by PID.
- Open follow-up from specbook-002: builds run with an isolated HOME, so etho has only the tap wire records and the UI's `etho/s/<id>` link may 404. Not in scope unless it falls out naturally; mention it in the Outcome if you learn how etho could index such sessions.

## Tasks

- [x] **Cross-model QA (layer 2)**: a `crossModelQa` step that runs after a passing smoke, picks the QA agent (role `qa`, enabled) and its model with the different-model rule, sends spec + screenshots + DOM summary, parses a strict JSON verdict, and merges it into `qa_report_json` (`smoke` + `review` sections). The build is `live` only when both pass; otherwise `failed` with the report. It is a `runs` row of kind `qa` with model, tokens, cost, duration. Without a router key the step is skipped and recorded as skipped (the build still needs an explicit `qa_pass` meaning: document it).
- [x] **Incremental rebuild**: `POST /api/builds/:id/rebuild {comment_id?, instructions?}` creates a new build whose workspace starts from the parent build's `git_commit` (new `builds.parent_build_id`, idempotent schema change in `schema.sql`), whose prompt carries the parent's QA failures and the triggering comment, and which runs the full QA gate again. Record `parent_build_id` and the triggering `comment_id`.
- [x] **Comment trigger**: a human comment that starts with `/rebuild` (and, optionally, an agent comment from the QA or critic agent marked as a change request) queues a rebuild of the idea's latest build. Bound it: at most one active build per idea and a per-idea cap on automatic rebuilds (default 3) so agents cannot loop.
- [x] **SPEC.md guard**: after a rebuild, compare acceptance items of the workspace `SPEC.md` against the parent's; a removed or weakened item fails the build with a clear reason.
- [x] **UI**: show the QA review (verdict, blockers, majors, scores, QA model) next to the smoke report; a `Rebuild` button on a build with an optional instruction box; the build lineage (parent → child) on the Idea page.
- [x] **Tests**: unit tests on `specbook_test` for the different-model rule, verdict parsing and fail-closed cases, rebuild lineage, the `/rebuild` comment trigger and its cap, and the SPEC.md guard.
- [x] **Real E2E** on `specbook_test` with a temporary server: one vanilla `claude` + `claude-opus-5.5` build that passes both QA layers (or fails layer 2 with a sensible verdict), then one `/rebuild` from a comment that produces a child build with `parent_build_id` set and runs the gate again. Record ids, turns, cost, duration and QA model.
- [x] Update `.ea/docs/architecture.md` (§3C/§3E) with what you built.

## Acceptance

- [x] `npm run typecheck && npm test && npm run build` pass; DB tests only on `specbook_test`.
- [x] Tests prove the gate fails on a blocker verdict, on an unparseable verdict and on a failed QA call, and that QA never uses the builder's model.
- [x] One real build ran both QA layers and one real comment-triggered rebuild produced a child build with lineage and a fresh QA report.
- [x] Committed on `main` (do not push) with the Outcome written in this issue.

## Boundaries

Always:
- Follow `AGENTS.md` and `.ea/docs/architecture.md`; record full audit metadata on every run.
- Kill only process groups you spawned and stop temporary servers by PID; never `pkill -f`.

Never:
- Print secrets or read `.env` files.
- Restart the `specbook` unit, write to the production `specbook` database, or change OmniRoute or sonar configuration.
- Touch the `archive/v0-team-spec` branch or push to the remote.

Ask:
- Only if no model other than the builder's accepts image input through the `specbook-server` key.

## Outcome

**Status: done.** The two-layer QA gate, incremental rebuilds, the `/rebuild` comment trigger with its bounds, the SPEC.md guard, the UI and the tests are in place, and a real build plus a real comment-triggered rebuild both passed the full gate on `specbook_test`.

### What was built
- **Layer 2 ran as a plain OmniRoute call, not a harness run** (`packages/server/src/review.ts`). The inputs are fixed: the run-dir `SPEC.md`, the desktop and mobile PNGs as `image_url` parts, and a new `qa/dom.txt` that `qa.ts` writes (title, an outline of headings and controls with their labels and state, then the visible text). It is one call, about 3k tokens and 20 s. A harness reviewer could click through the page and would have verified the "unverifiable" interaction checks, but it would cost an agent loop and could change the workspace. A probe on 2026-12-28 showed that both `gpt-6-astra` and `claude-sonnet-5.5` accept image input through the `specbook-server` key.
- **Different-model rule**: the reviewer is never the builder's model and never from the builder's family. It uses the QA agent's model when that qualifies; otherwise it uses `SPECBOOK_QA_FALLBACK_MODELS` (default `gpt-6-astra,claude-sonnet-5.5`), and `review.model_choice` records why. If no model qualifies, the gate fails closed.
- **Verdict**: strict JSON. The gate passes only when `pass` is true **and** `blockers` is empty. An unparseable reply, a failed call or a missing artifact gives `status: error`, which fails the build.
- **`qa_report_json`** = `{pass, gate, failures, smoke, review}`, and `qa_pass` = `pass`. **Meaning of `qa_pass`**: every layer that ran passed. With no router key or no enabled QA agent, `gate = smoke_only` and the review is `skipped`; such a build can go live on layer 1 alone, and the UI marks it "Review Skipped".
- The review is a `runs` row with `kind=qa`: model actually used, tokens, cost (from `x-omniroute-response-cost`), duration, `log_path=qa/review.json`, and `etho_session_id` set to the OmniRoute request id.
- **Rebuilds**: new columns `builds.parent_build_id`, `trigger_comment_id`, `rebuild_instructions` and `trigger` (idempotent `ALTER ... IF NOT EXISTS`). `POST /api/builds/:id/rebuild {instructions?, comment_id?, run?}` queues a rebuild. The runner clones the parent workspace at its `git_commit`. The rebuild prompt carries the parent's gate failures, the reviewer's majors and the change request, and states that SPEC.md is read-only. The full gate runs again, and the reviewer also scores `change_request`.
- **`/rebuild` comment**: a comment from a human, or from an agent with role `qa` or `critic`, rebuilds the idea's latest build. Bounds are checked under an idea row lock: at most one active build per idea, and at most `SPECBOOK_AUTO_REBUILD_CAP` (default 3) comment- or agent-triggered rebuilds per idea. The Rebuild button is not capped.
- **SPEC.md guard** (`packages/runner/src/specguard.ts`): fails the build when an acceptance item is removed, reworded or deleted; added items are allowed. Items a human removed from the idea spec since the parent build are reported, not failed.
- **UI**: badges for the review result, a review panel (QA model and builder model, fallback reason, summary, scores, blockers / majors / minors, per-check status), the smoke section, a Rebuild button with an instruction box, and the lineage (an indented child build, "↳ rebuild of X via /rebuild comment", "→ rebuilt as Y"). Builds from before this change, which store only the flat smoke report, still render.
- **Fix found by the E2E**: Claude Code wrote a second `result` line after a background task woke the session, and the adapter overwrote `turns` (14 → 1) and tokens with that line's values. It now adds turns and tokens across results and keeps the cumulative cost. A test covers this.

### Files
`packages/runner/src/{specguard.ts (new), local.ts, qa.ts, types.ts, index.ts, adapters/claude.ts}`, `packages/runner/test/runner.test.ts`, `packages/server/src/{review.ts (new), executor.ts, store.ts, app.ts, llm.ts, main.ts, db/schema.sql}`, `packages/server/test/{gate.test.ts (new), builds.test.ts}`, `packages/web/src/{lib/api.ts, pages/idea.tsx}`, `.ea/docs/architecture.md` (§3C "As built", §3D rebuilds, §3E env and artifacts), `AGENTS.md` (new env names).

### Verification
- `npm run typecheck && npm test && npm run build`: all pass on `specbook_test`.
- The tests show the gate fails on a blocker verdict, on `pass:true` with a blocker, on an unparseable verdict and on a failed QA call (each with a `qa` run row). The review is skipped after a failed smoke, and `smoke_only` is used when no QA agent is enabled. The different-model rule is checked across a builder × QA model matrix, and a gpt builder is reviewed by the claude fallback. The tests also cover rebuild lineage, parent feedback and instructions passed into the job; 404, 400 and 409 cases; the `/rebuild` trigger, the role filter, one active build per idea and the cap of 2 in tests; and the SPEC.md guard (removed, reworded, deleted, extended, human edit). On the runner side: a real git clone of the parent workspace that leaves the parent untouched, the rebuild prompt, the guard failing a rebuild that rewrote SPEC.md, and a missing parent workspace.
- **Real E2E** (temporary server on `127.0.0.1:33349`, PID stopped afterwards, DB `specbook_test`, runs dir `/data/specbook/e2e-runs-003`, runner through etho-tap). Idea `pomodoro-focus-timer` (`51464e7b`):
  - Build `a771df4d-60d3-4ec7-b69a-ce2edf33dd5a`: vanilla `claude` + `claude-opus-5.5` → **live**, gate `smoke+review`. Harness: 14 + 1 turns, $0.4821, 780 s wall clock (about 13 min: 421 s for the first answer, then it waited on a hung Chrome search in a background task). Commit `d004d69`. Review by `gpt-6-astra` (the QA agent's own model, no fallback): pass, 0 blockers, 0 majors, scores 8/6/9/9 (spec coverage / functionality / visual / mobile), 3211 tokens, 19.1 s. The DB row says `turns=1` because the adapter fix came after this run.
  - Comment `27f841e2` "/rebuild Add a 5-minute break mode..." → child build `c863494c-88e9-423c-99dd-b0b71fbf9f15` with `parent_build_id=a771df4d`, `trigger=comment`, `trigger_comment_id=27f841e2`. Its workspace history is `spec → build a771df4d → spec for rebuild`, so it continued from the parent. Result **live**: 9 turns, $0.2474, 281 s, commit `961de8c`. The SPEC.md guard passed (6/6 items). The new review by `gpt-6-astra` passed with 0 blockers and `change_request: partial` (it could not see the break switch in a static screenshot), 3475 tokens, 24.8 s.
  - Total model cost about $0.73. OmniRoute reports a cost of 0 for the CBI `gpt-6-astra` calls.

### Notes for the lead
- **Live checks after merge**: restart `specbook` (the migration adds 4 columns and 1 constraint to `builds`). Then open an idea page and confirm old builds still show their smoke report. One real build should show "Review Pass/Fail" with a `qa` run in Runs.
- Static screenshots leave the interaction checks "unverifiable", so the reviewer is right not to block on them, but it cannot catch a Start button that does nothing. Next step if wanted: a small scripted interaction pass in `qa.ts` (click the primary buttons, take a third screenshot), or a harness-based reviewer for ideas tagged interactive.
- etho: the `qa` run's `etho_session_id` holds the OmniRoute request id, not an etho session, so the UI's `etho/s/<id>` link for it will 404 like the builder links (specbook-002 follow-up, not addressed here).

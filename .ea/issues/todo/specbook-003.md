---
schema_version: 1
id: specbook-003
title: "M2b: independent cross-model QA gate and comment-triggered incremental rebuilds"
status: todo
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

- [ ] **Cross-model QA (layer 2)**: a `crossModelQa` step that runs after a passing smoke, picks the QA agent (role `qa`, enabled) and its model with the different-model rule, sends spec + screenshots + DOM summary, parses a strict JSON verdict, and merges it into `qa_report_json` (`smoke` + `review` sections). The build is `live` only when both pass; otherwise `failed` with the report. It is a `runs` row of kind `qa` with model, tokens, cost, duration. Without a router key the step is skipped and recorded as skipped (the build still needs an explicit `qa_pass` meaning: document it).
- [ ] **Incremental rebuild**: `POST /api/builds/:id/rebuild {comment_id?, instructions?}` creates a new build whose workspace starts from the parent build's `git_commit` (new `builds.parent_build_id`, idempotent schema change in `schema.sql`), whose prompt carries the parent's QA failures and the triggering comment, and which runs the full QA gate again. Record `parent_build_id` and the triggering `comment_id`.
- [ ] **Comment trigger**: a human comment that starts with `/rebuild` (and, optionally, an agent comment from the QA or critic agent marked as a change request) queues a rebuild of the idea's latest build. Bound it: at most one active build per idea and a per-idea cap on automatic rebuilds (default 3) so agents cannot loop.
- [ ] **SPEC.md guard**: after a rebuild, compare acceptance items of the workspace `SPEC.md` against the parent's; a removed or weakened item fails the build with a clear reason.
- [ ] **UI**: show the QA review (verdict, blockers, majors, scores, QA model) next to the smoke report; a `Rebuild` button on a build with an optional instruction box; the build lineage (parent → child) on the Idea page.
- [ ] **Tests**: unit tests on `specbook_test` for the different-model rule, verdict parsing and fail-closed cases, rebuild lineage, the `/rebuild` comment trigger and its cap, and the SPEC.md guard.
- [ ] **Real E2E** on `specbook_test` with a temporary server: one vanilla `claude` + `claude-opus-5.5` build that passes both QA layers (or fails layer 2 with a sensible verdict), then one `/rebuild` from a comment that produces a child build with `parent_build_id` set and runs the gate again. Record ids, turns, cost, duration and QA model.
- [ ] Update `.ea/docs/architecture.md` (§3C/§3E) with what you built.

## Acceptance

- [ ] `npm run typecheck && npm test && npm run build` pass; DB tests only on `specbook_test`.
- [ ] Tests prove the gate fails on a blocker verdict, on an unparseable verdict and on a failed QA call, and that QA never uses the builder's model.
- [ ] One real build ran both QA layers and one real comment-triggered rebuild produced a child build with lineage and a fresh QA report.
- [ ] Committed on `main` (do not push) with the Outcome written in this issue.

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

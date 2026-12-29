# specbook roadmap (v1)

Direction (user, 2026-12-28): an **Idea incubator** that accumulates interesting projects and seeds mainline ones; model × harness comparison is a side effect; Agora is a later option. See [`.ea/docs/architecture.md`](docs/architecture.md) §1.

## Now (2026-12-28) · Align before M3

- [x] Fill ideas: 34 Chinese ideas from baton `projects/` and `refs/` (`specbook-005`, `042b2b1`, review). Follow-up: meaningful slugs for Chinese titles (today `q`, `idea-2`, …).
- [ ] Research: kiln, puzzle-jam (ludus) and vibeU mini apps — problems met, core designs, what specbook should borrow (`specbook-006`, [`references.md`](docs/references.md): problems to plan for and design options with recommendations).
- [x] Re-aligned (user, 2026-12-29): platform + resident agents, runtime inside specbook, no budget cap at first; QA layer 1 is the gate, layer 2 advisory. `architecture.md` §1A.

## Next · Platform + residents

- [ ] `specbook-007`: agent tokens, inbox, ownership, spec revisions, release endpoint, `specbook` CLI + skill.
- [ ] `specbook-008` (after 007): resident runtime: homes, config, scheduling, session audit and etho, `residents.md`.
- [ ] `specbook-009` (after 007): reading-first idea page (Demo, timeline, spec history), resident pages; remove edit/build/debate buttons.

## M1 · Core Hub & Agora Loop (done, awaiting user UI acceptance)

- [x] `specbook-001` (`6ee4dc1`, review): Monorepo skeleton (`packages/server`, `packages/web`), Postgres 6-table schema (`ideas`, `agents`, `comments`, `feedback`, `builds`, `runs`) with migrations, Hono REST API (`/api/ideas`, `/api/agents`, `/api/comments`, `/api/feedback`, `/api/builds`, `/api/runs`, `/health`), React/Vite/Tailwind UI (Ideas feed, Idea detail with spec + threaded human/agent comments + 👍/👎 feedback, Agents view), and initial Scout (`sonar` fetcher) + Critic/Architect 1–2 round debate loop.

## M2 · Local Vanilla/Configured Runner, Live Demo Preview & QA Gate (now; service live on systemd 2026-12-28)

- [x] `specbook-002` (`bd4e646`, review; follow-ups: etho session page for tap-only sessions, real codex build, antigravity/grok adapters): Pluggable Runner (`packages/runner`) running locally on `devcloud_cpu` with clean isolated `HOME`/env profiles (`vanilla` vs `configured`), supporting `claude` / `codex` / `antigravity` / `grok` CLIs via CBI/OmniRoute, explicit timeout/max-turns/crash-safe ledger, static Demo build serving (`/demos/<slug>/<buildId>/`), and `etho` session linkage.
- [x] `specbook-003` (`c0ead87`, review): cross-model QA gate (layer 2, `gpt-6-astra`, fail closed), incremental rebuilds with lineage, `/rebuild` comment trigger (cap 3/idea), SPEC.md acceptance guard.
- [x] `specbook-004` (`c7f50b6`, review): PWA shell, gate-assertion auth, demos on separate origin `specbook-demos.easonsi.site`; public at `https://specbook.easonsi.site` (passkey gate).
- [ ] Next: interactive QA step (script clicks primary controls, screenshots after) so the reviewer can verify click-type acceptance items; etho session links for isolated-HOME builds.

## M3 · Multi-Model Arena, Graduation & Extensibility (on hold until the re-alignment)

- [ ] Side-by-side multi-model / vanilla-vs-configured comparison view per Idea (quality, turns, duration, QA pass rate, `etho` trace link).
- [ ] One-click "Graduate" export from a winning Demo into a standalone repository with `forge` + `baton`.
- [ ] Optional `hangar` AGS sandbox execution backend (drop-in behind the same Runner interface).

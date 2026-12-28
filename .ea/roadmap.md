# specbook roadmap (v1)

Direction: [`.ea/docs/architecture.md`](docs/architecture.md) — close the full **Idea Capture → Agora Debate → Automated Demo Build (Vanilla vs Configured Harness) → Independent QA & Audit** loop, optimizing for quality and extensibility first (CBI tokens, full audit trail in Postgres + `etho`).

## M1 · Core Hub & Agora Loop (done, awaiting user UI acceptance)

- [x] `specbook-001` (`6ee4dc1`, review): Monorepo skeleton (`packages/server`, `packages/web`), Postgres 6-table schema (`ideas`, `agents`, `comments`, `feedback`, `builds`, `runs`) with migrations, Hono REST API (`/api/ideas`, `/api/agents`, `/api/comments`, `/api/feedback`, `/api/builds`, `/api/runs`, `/health`), React/Vite/Tailwind UI (Ideas feed, Idea detail with spec + threaded human/agent comments + 👍/👎 feedback, Agents view), and initial Scout (`sonar` fetcher) + Critic/Architect 1–2 round debate loop.

## M2 · Local Vanilla/Configured Runner, Live Demo Preview & QA Gate (now; service live on systemd 2026-12-28)

- [x] `specbook-002` (`bd4e646`, review; follow-ups: etho session page for tap-only sessions, real codex build, antigravity/grok adapters): Pluggable Runner (`packages/runner`) running locally on `devcloud_cpu` with clean isolated `HOME`/env profiles (`vanilla` vs `configured`), supporting `claude` / `codex` / `antigravity` / `grok` CLIs via CBI/OmniRoute, explicit timeout/max-turns/crash-safe ledger, static Demo build serving (`/demos/<slug>/<buildId>/`), and `etho` session linkage.
- [x] `specbook-003` (`c0ead87`, review): cross-model QA gate (layer 2, `gpt-6-astra`, fail closed), incremental rebuilds with lineage, `/rebuild` comment trigger (cap 3/idea), SPEC.md acceptance guard.
- [x] `specbook-004` (`c7f50b6`, review): PWA shell, gate-assertion auth, demos on separate origin `specbook-demos.easonsi.site`; public at `https://specbook.easonsi.site` (passkey gate).
- [ ] Next: interactive QA step (script clicks primary controls, screenshots after) so the reviewer can verify click-type acceptance items; etho session links for isolated-HOME builds.

## M3 · Multi-Model Arena, Graduation & Extensibility (later)

- [ ] Side-by-side multi-model / vanilla-vs-configured comparison view per Idea (quality, turns, duration, QA pass rate, `etho` trace link).
- [ ] One-click "Graduate" export from a winning Demo into a standalone repository with `forge` + `baton`.
- [ ] Optional `hangar` AGS sandbox execution backend (drop-in behind the same Runner interface).

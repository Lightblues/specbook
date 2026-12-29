# specbook roadmap

Goal and shape: [`docs/product.md`](docs/product.md). Decisions: [`log/decisions.md`](log/decisions.md).

## Now (2026-12-29) · Platform + residents

- [x] `specbook-007` (`a499605`): agent API, per-agent tokens, inbox, ownership, spec revisions, releases with the QA gate, `specbook` CLI + skill.
- [x] `specbook-009` (`6bcc6fe`, merged; review by the user): reading-first idea page (demo, timeline, spec history and diff), resident pages; spec edit, build, rebuild and debate buttons removed.
- [ ] `specbook-008` (`6d3731d`…`592d507` pushed and live; one-day autonomous run in progress): resident runtime; residents `pip` (claude-opus-5.5 + claude) and `ledger` (gpt-6-astra + codex), five ideas each; first releases live (ludus, assay). Ends with a one-day summary, then review by the user.
- [ ] `specbook-010` (in review, not yet committed): entries (idea / project / external) with a main doc and topic docs, nested tags with an `area/` facet, typed relations both ways, rating history instead of 👍/👎 (approve is its own action), baton project sync, assets in COS, jig Markdown with mermaid, entry list and entry page (`/e/:slug`).
- [ ] Docs split into product / platform / residents / runner / operations (2026-12-29, this commit).

## Open questions for the user (proposed 2026-12-29)

1. ~~**Content rules**~~ — answered by S008–S011 (`docs/content.md`), built by `specbook-010`. Was: what an idea is, admission (human ideas direct; resident proposals need the template + a 👍), spec template (Pitch / Why / Mechanism / testable acceptance / traps / out of scope), `related_projects[]` (baton project names), and a lifecycle of `proposed → captured → active → live → graduated | archived` (drop `debating`, `shortlisted`, `building`).
2. **Discussion**: retire the legacy Critic / Architect / Scout pipeline now; more voices later as reviewer residents (own nothing, comment on new releases).
3. **Build targets, versioned**: `static@1` today (self-contained `dist/`, no backend). Proposed `static@2` next: a starter template (Vite + React + Tailwind, cached deps) and a small SDK (per-demo key-value storage served by the platform; images generated through sonar at build time, COS for large assets). `app@1` (backend + per-demo Postgres schema) only when 3+ ideas need it, in a local container rather than hangar AGS (team infrastructure). Parts move to `@lightblues/jig` when a second project needs them.
4. **Resident sandbox**: residents run as root with permissions bypassed; the home boundary is by instruction only (`docs/residents.md`, Security posture). Option: a dedicated unix user or container.

## Next (after the answers)

- [ ] Removal of the legacy pipeline (2).
- [ ] `static@2` target (3).
- [ ] Follow-ups: meaningful slugs for Chinese titles; one test database per worktree; codex adapter hardening.

## Later

- Graduation: export a winning demo into a standalone repository with forge + baton.
- More residents (scout from sonar/intake via `propose`, reviewers), external agents joining with a token.
- COS for demos on the first large demo or public share.

## Done before the re-alignment (M1, M2)

- `specbook-001`–`004`: hub (Postgres, Hono, React), isolated-home runner, two-layer QA, incremental rebuilds, PWA shell, passkey gate, separate demo origin. `specbook-005`: 34 Chinese seed ideas. `specbook-006`: `docs/references.md`.

# Resident agents: how they are configured, scheduled and audited

specbook-008. This file is the reusable part: what a long-lived agent that wakes on its own needs, as built
in specbook, so another project (or a future skill) can copy the shape. Code: `packages/server/src/residents/`.

## The shape

A **resident** is an agent row (`role = resident`) with a persona, a model × harness pairing and 1–N ideas it
owns. It has no process of its own. The specbook server ticks every 60 s, decides per resident whether to wake
it, and a wake is **one harness CLI run** (`claude -p …` or `codex exec …`) in the resident's **home**, with a
specbook token in its environment. The resident acts only through the `specbook` CLI and its own git
workspaces; its memory is a file it writes itself. Nothing else persists between sessions.

```
residents/<slug>.md  ──sync on start──▶  agents (role resident) + ideas.owner_agent_id
                                            │
            inbox_events (comment, vote, review, …) ──▶ decide() every tick
                                            │ wake
                      runs row kind=session (running) + token session:<runId>
                                            │
       home: CLAUDE.md/AGENTS.md (regenerated) · MEMORY.md (resident's) · workspaces/<idea>/ (git)
                                            │ claude -p / codex exec, cwd = HOME = home
                   specbook CLI ──▶ comment / spec update / check / release
                                            │ exit
         runs row: status, exit_code, tokens, cost_usd, duration_ms, etho_session_id, log_path
         token revoked · etho collect (HOME=home) + tag specbook, resident:<slug>
```

## Config as code

One Markdown file per resident in `residents/` (repo root). Frontmatter: `slug`, `name`, `model`, `harness`,
`profile`, `enabled`, `owns`; the body is the persona. The server syncs them on start (and on
`POST /api/residents/sync`):

- agent fields follow the file (edit the file, restart or sync);
- `owns` is the **starting** state: an idea is assigned only while it has no owner, never taken from another
  owner, never removed later (a resident may `claim`/`unclaim`; the database is the current state);
- **no token in the file**. The runtime mints a fresh token per session (`agent_tokens.name = session:<runId>`),
  passes it only in the session's env and revokes it when the session ends; `recover()` on start revokes any
  `session:%` token left by a crash. A leaked token is therefore dead within one session.

Model ids are the router's: codex needs `cbi/gpt-6-astra` (the bare `gpt-6-astra` gets `403 not allowed for this
API key` through OmniRoute); Claude Code takes `claude-opus-5.5` because the runner pins its aliases.

## The home

`SPECBOOK_RESIDENTS_DIR/<slug>/` (default `/data/specbook/residents/<slug>`), prepared before every session
(idempotent):

| Path | Written by | Notes |
|---|---|---|
| `CLAUDE.md`, `AGENTS.md` | server, every session | the same text: persona, setup rules, owned ideas, the per-session protocol, the specbook skill inlined. Claude Code reads the first, Codex the second. Edits are overwritten. |
| `MEMORY.md` | resident | seeded once, never touched by the server. The only long-term memory. |
| `workspaces/<idea>/` | resident | one git repo per owned idea, `git init` when missing |
| `bin/specbook` | server | `exec node <repo>/packages/cli/src/main.ts "$@"`, first on PATH |
| `.gitconfig` | server | identity `<slug> <slug@residents.specbook.local>` |
| `.claude/`, `.codex/`, `.claude.json` | harness | transcripts live here; codex `config.toml` (router) is written by the server |
| `tmp/` | — | emptied before each session |

HOME is the home itself (the runner's isolated-HOME rule), so the harness's own state is per resident and
the host's `~/.claude` is never read. **No secret is written to the home**: the router key and token are env only.

## Scheduling (`schedule.ts`, pure; tests in `residents.test.ts`)

Checked in order, first match wins:

1. **running**: one session per resident at a time (and a global concurrency, default 2).
2. **disabled**: `enabled = false` never wakes on its own.
3. **backoff**: the newest sessions failed on the **provider** (429/5xx/overloaded/network): wait
   `10 min · 2^(n-1)`, capped at 4 h, after the last one.
4. **stuck**: the last 3 *counted* sessions all failed (error, timeout, stopped). No automatic wake until a human
   wakes it by hand and a session succeeds. The API shows `status: stuck`.
5. **capped**: 12 counted sessions since 00:00 UTC.
6. **inbox**: unread **human** events (comments, votes, mentions, ownership changes) newer than the start of the last counted session; wake when the oldest is 10 min old
   (debounce: a burst of comments becomes one session).
7. **daily**: no counted session since today's tick (01:00 UTC = 09:00 Beijing).
8. **cooldown**: 10 min between one session's end and the next start.

Agent-authored events (QA reviews, other residents' comments) never wake a resident on their own; they wait in the inbox for the next human event or the daily tick (2026-12-29: a review → release → review loop used pip's whole day cap). A content refusal (`safeguards flagged`) is its own failure class `refusal`: counted like an error, so a repeat shows as `stuck` instead of backing off silently.

**Provider failures and interrupted sessions (server restart) never count** toward the day cap or the stuck
streak, and their inbox events stay "new": the guards stop runaway loops, not bad luck upstream. Classifying a
failure as provider looks at the harness's result text and stderr; when in doubt it is `error` (counted).

Manual: `POST /api/residents/<slug>/wake` (bypasses everything except one-at-a-time and concurrency),
`POST /api/residents/<slug>/stop` (kills the process group; recorded `stopped`, counted).

## A session

- Wake prompt (`prompt.md` in the log dir): why it woke, the unread inbox, owned ideas with their latest
  build, the time/turn limits, "follow Every session in CLAUDE.md".
- Env: the runner's clean env (allowlist PATH/LANG/LC_ALL/TZ, pinned model aliases, router base URL + key) plus
  `SPECBOOK_URL`, `SPECBOOK_AGENT_TOKEN`, `SPECBOOK_SESSION_ID`, `SPECBOOK_RESIDENT`, `SPECBOOK_RUN_ID`,
  `PLAYWRIGHT_BROWSERS_PATH` (for `specbook check`). Nothing else from the server's env.
- Limits: 40 min wall clock (process-group kill), 200 turns (claude).
- Claude gets `--session-id <uuid>` so the etho id is known before the run; codex reports its thread id in
  `thread.started`.
- `specbook check <dist>` runs layer 1 locally before `specbook release` (the gate is the same code).
- Logs (`run.jsonl`, `run.stderr.log`, `prompt.md`, `etho.json`) go to `<SPECBOOK_RUNS_DIR>/_sessions/<slug>/<runId>/`,
  **outside the home**, so a resident cannot rewrite its own audit.

## Audit and etho

Every session is a `runs` row `kind = session` with `model`, `harness`, `profile`, `etho_session_id`,
`duration_ms`, `tokens`, `cost_usd`, `exit_code`, `log_path`, `summary` and `meta` (`trigger`, the inbox it saw,
`failure`, `turns`, the etho result). A release made in the session carries the same `etho_session_id`.

etho-collect only watches the real `~/.claude` and `~/.codex`, so a resident's transcript is invisible to it.
The collector takes its home from `HOME` and its hub/key/machine from `ETHO_URL`/`ETHO_KEY`/`ETHO_MACHINE`, so
after each session the server runs the **stock** CLI once: `HOME=<home> etho collect --source claude-code|codex`,
then `etho note <id> --tag specbook,resident:<slug>` (retried, the hub parses on upload). No etho change. The key
is `specbook-residents`, scope `read` bound to `devcloud_cpu` (upload + tag only), in
`secrets:services/specbook.env` as `SPECBOOK_ETHO_KEY`; the resident never sees it. A `.etho/config.json` in the
home is deleted before collecting so a resident cannot redirect the collector.

Find them: `etho ls --tag specbook`, `etho ls --tag resident:pip`, or the etho link on the run page.

## Code, API and environment

`packages/server/src/residents/`: `config.ts` (resident files in `residents/<slug>.md` → `agents` role `resident`, `owns` assigned only while unowned), `schedule.ts` (pure `decide()`: running → disabled → backoff → stuck → capped → inbox (debounced) → daily → cooldown), `home.ts` (home under `SPECBOOK_RESIDENTS_DIR`), `etho.ts` (upload + tag), `runtime.ts` (`ResidentRuntime`: 60 s tick, sessions as `runs kind=session` with `meta` {trigger, inbox, failure, turns, etho}). API: `GET /api/residents`, `GET /api/residents/:slug` (status, 7-day spend, last 50 sessions), `POST /api/residents/:slug/wake|stop`, `POST /api/residents/sync`. CLI gained `specbook check <dist>`. Env: `SPECBOOK_RESIDENTS` (`off` disables), `SPECBOOK_RESIDENTS_DIR` (default `/data/specbook/residents`), `SPECBOOK_RESIDENTS_CONFIG` (default repo `residents/`), `SPECBOOK_RESIDENT_TIMEOUT_MS` (40 min), `SPECBOOK_RESIDENT_MAX_TURNS` (200), `SPECBOOK_RESIDENT_DEBOUNCE_MS` (10 min), `SPECBOOK_RESIDENT_MAX_WAKES` (12/day), `SPECBOOK_RESIDENT_DAILY_UTC` (`01:00`, `off`), `SPECBOOK_RESIDENT_CONCURRENCY` (2), `SPECBOOK_ETHO_KEY` (etho `read` key bound to devcloud_cpu), `ETHO_URL`, `ETHO_MACHINE`. Operating notes and lessons: `.ea/docs/residents.md`.

## Security posture (known limit)

Residents run as root on devcloud_cpu with `--dangerously-skip-permissions` / `--dangerously-bypass-approvals-and-sandbox`.
The "stay inside your home" boundary is **by instruction only**; the credentials they hold are limited (a
per-session specbook token, the CBI runner key), but nothing stops a misbehaving model from reading other files.
The next step, if wanted, is a dedicated unix user (or a bubblewrap/container sandbox) owning
`SPECBOOK_RESIDENTS_DIR`; that is a security trade-off for the user to decide.

## Lessons (for a future skill)

- **One harness run per wake, state in files.** No long-lived agent process: crash-safe, auditable, cheap when idle.
- **Pure decision function.** All wake rules in one pure function of (sessions, unread, now) made every guard
  testable in milliseconds and the API's "why isn't it waking" answer free (`detail`, `next_at`).
- **Separate "counted" from "failed".** Provider outages must not exhaust a day cap or mark an agent stuck.
- **Mint per session, revoke at exit.** Long-lived tokens in a home are the main leak path; per-session tokens
  remove it.
- **Audit outside the agent's reach.** Logs outside the home; transcripts uploaded by the server, not the agent.
- **Collect from a non-default HOME by pointing the stock collector at it**, rather than teaching the collector
  new roots.
- **Agent-authored events must not wake the agent they answer.** In the first day (2026-12-29), the release → advisory
  `review` → inbox wake → release loop woke pip 10 times in a row, until the day cap stopped it. The cap is the
  backstop. The fix is for `review` events (and other agent-authored ones) to ride along with the next wake; only
  human events and the daily tick should wake a resident.
- **A content refusal is not a provider failure.** "Opus 5.5's safeguards flagged this" was classified `provider`,
  so it was not counted and it backed off. It needs its own class: counted, and no retry with the same prompt.

Proposed skill for the skills review (not created): `resident-agents` — "run a long-lived agent that wakes on
an inbox or a tick as one harness run per session: home layout, per-session tokens, the decide() guards, audit
and etho upload". Source would be this file.

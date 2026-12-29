# References

Earlier systems of the user's that did something close to specbook, read for what to borrow and what to avoid. Each section says what the project is, what to take, what to leave, and when it was read. The last two sections are what this means for specbook: the problems to plan for, and the design options for the open questions. Paths are relative to the named repository unless they start with `/`. The current design is in `product.md`, `platform.md` and `residents.md`; nothing here changes its decisions.

## kiln

**What.** Protocol, supervisor and data layer for autonomous experiments (`/data/projects/vibe/kiln`). One experiment is a directory where an executor agent (Claude Code, `claude -p … --max-turns N --output-format stream-json` under `timeout`, `runner/run.sh`) loops for hours on a task. A supervisor agent, woken by a 5-minute `kiln watch` timer only on attention events or every 6 h, reviews gates, scores sealed predictions, answers requests and writes digests. There is a Hono + React PWA with inbox, digests, an experiment page and a compare page. 64 commits, 39 of them on 2026-10-28/29. The last code commit was 2026-11-24, and roadmap stage 0.1.2 is still marked "now" with its Done-when unmet (`.ea/roadmap.md`).

**How work is specified and run.**
- The contract is a set of files (`.ea/docs/protocol.md`, D002):
  - `kiln.yaml`: phases, limits, budget, sealed data, metric.
  - Read-only `TASK.md` and `prompts/<phase>.md`.
  - Written by the executor: `CHARTER.md` with frozen hashes, `results.tsv` with exactly one baseline row, and `journal.md` with a `### Handoff` section.
- A phase is done only when a marker file exists (`SETUP_DONE`, `STOP`). A gate opens only on `gates/<phase>.ok`, checked partly by `kiln check` (marker, sha256, columns) and partly by judgement (`checklists/setup-gate.md`).
- Limits default to 300 turns / 6 h per session and 40 sessions / 72 h per loop (D018). They are re-read before every session, so `kiln limits` changes them live.
- Isolation is one container or one cloud sandbox per experiment, mirrored to object storage (D014). Secrets live in the sandbox home, never in the mirrored directory (D016).

**How results are verified, and what failed.**
- D005: only files and hashes count; journal self-reports are not evidence. In one pilot the agent said it had written `SETUP_DONE` (it had not) and that the harness was unchanged (two files had changed) (`.ea/docs/workflow.md` §2).
- Sealed labels and `score.py` stay on the supervisor side. Executors that scored themselves were off from the verifier by up to 10x, so imported tasks now carry the verifier's protocol in `TASK.md` and get verdicts back in `inbox/sealed.md` (D019).
- Incidents:
  - The supervisor inherited the wrong cloud keys from its parent environment (escalation #1).
  - Concurrent sealed scoring lost scores (`e86d908`).
  - A sandbox quota forced kill-instead-of-pause, which deleted held-out verifiers (`875c3ef`).
  - A one-day model-quota outage made every experiment burn all its sessions in minutes; the fix is still open (`kiln-009`).

**Why it went inactive.**
- Stated:
  - The strong model ran out of quota on the supervisor harness, so the supervisor was downgraded (D021).
  - Infrastructure kept breaking the loop: a saturated router egress forced a relay (`runner/agent-env.sh`), plus the sandbox and quota incidents above.
  - Attention moved to comparing agent frameworks outside kiln (`.ea/log/autonomous-research/`).
  - "Choosing the right tasks" was named the unsolved core problem.
- Inferred:
  - About 14 subsystems landed in about 48 hours, before one experiment ran end to end: ssh ingest, a sandbox pool, object-storage mirrors, a router relay, Paseo wake-ups, Postgres, etho upload, push, insights, notebooks, posts.
  - The output (benchmark scores) was not something the user used day to day.
  - The watch timer still runs on 2026-12-28 and retries the same failing sealed score every pass while logging "nothing needs the supervisor". A repeated failure never became an attention event.

**Take**
- Completion is decided by artifacts and deterministic checks, never by the agent's own "done" (D005). Specbook already does this: `dist/index.html` plus the smoke gate decide `live`.
- Keep the evaluator out of the builder's reach, and feed its verdict back as text (D019). Specbook's run-dir `SPEC.md`, QA outside the workspace, and reviewer majors in the rebuild prompt follow this.
- The runner only enforces limits and judges nothing: caps per run, a stream-json ledger, secrets outside the workspace. Add `kiln-009`'s lesson: back off on provider errors (429/5xx) instead of counting them as failed builds against the rebuild cap.
- Write the handoff into a file: a `### Handoff` section the next session reads first. For specbook, a `NOTES.md` in the build workspace, carried to child builds, which the rebuild prompt asks the agent to update.
- Poll cheaply, and wake a model only on an attention event (D013). This is the pattern for any future autonomous scheduler.
- A compare view over cost, time and score by topic (kiln-002) is the right shape for the model × harness side effect.

**Leave**
- A standing supervisor agent with periodic sweeps and digests: high cost and attention for an incubator. Code decides; only real exceptions reach the user.
- Remote sandbox pools, object-storage mirrors and ssh ingest as a default. Most incidents came from them (D006, D014). Local disposable workspaces first.
- Social features (insights, posts, notebooks, agent tokens) built before the core loop worked end to end (D015–D017).
- Silent retry loops. Every retry needs a cap and must raise a visible state once the cap is hit.
- "Use the whole budget, stop only on a plateau" (D018). A demo stops when it passes the gate.

Last looked at: 2026-12-28 (`git log` up to 2026-11-25).

## puzzle-jam (and its continuation in ludus)

**What.** Model-built puzzle games as a capability probe (`/data/projects/train/puzzle-jam`). Each coding agent builds one playable game from one brief, and a different model reviews it.
- Round 1 (2026-11-30): 11 models, one self-contained HTML file each (`BRIEF.md`, per-model notes in `NOTES.md`).
- Round 2 (2026-11-30 to 12-01): 12 games as small repositories with a pure engine, a solver run by `npm test`, and a static `dist/` (`round2/BRIEF.md`).
- Rounds 3–4 (2026-12-01 to 12-03): 8 and then 10 games, all built by one strong model and reviewed by a model from another family (`round3/STATUS.md`, `round4/reviews/`).
- 2026-12-17: an automated pipeline MVP (`pipeline/README.md`).
- 2026-12-18: a round-5 batch of 7 games, all QA pass. No commits since.
- The gallery is served read-only by ludus's `jam-serve` behind the passkey gate. It lists every `<round>/<slug>/dist/` automatically, so a new round needs no server change. ludus is the benchmark line and is out of scope here, except that it reused the same cross-model review on its own games (`ludus/.ea/roadmap.md`).

**How work is specified and run.**
- Every round has one `BRIEF.md`: the deliverable, a fixed layout (`src/ test/ docs/ dist/`), phases, and machine rules.
- Round 2's phases (`round2/BRIEF.md` §Phases): research and design, then **stop and report** for the lead's review, then engine and solver, levels, polish, ship, and review by another model.
- Round 4 dropped the stop: Phase 0 ends with a written pitch committed to `docs/DESIGN.md` (the core rule in one sentence, what was searched, the insight list, the level count), and then the agent builds without waiting (`round4/BRIEF.md` §Phases).
- Agents were Paseo sub-agents in one shared checkout, each with its own git repository, its own port block and `playwright-cli -s=<slug>`. `pkill` was banned after it killed other agents' servers and the gallery (`round4/BRIEF.md` §Machine rules).
- There was no per-run environment isolation and no runner: a lead agent dispatched, reviewed and re-dispatched by hand.

**How results are verified, and what failed.**
- Self-review was never enough:
  - Round 3 found 9 blockers, 37 majors and 28 minors across 8 games; none was ready at first review (`round3/LESSONS.md`).
  - Round 4: all 10 games needed revision, and the re-checks found new regressions (`pipeline/MODEL_PROFILE.md` §2).
  - Builder self-scores overstated proof strength by 1–2 points.
- The failure classes repeated across models (`round3/LESSONS.md` §1–§7):
  - The proof covers less than the claim.
  - The proved optimum is not the scored number.
  - A check cannot fail. Six of eight games shipped one; one dist check passed a blank canvas; another tested the dev server instead of `dist/`.
  - The screen disagrees with the state, and the player's work is lost.
  - The document is not the input.
  - The judgement happens before the act completes.
  - An old record is trusted under a new contract.
- When asked to make a requirement hold, builders changed the game instead: they invented a rule or deleted a mechanic.
- What worked:
  - Naming the exact trap in the brief. Every agent hit the named edge case and tested it; where the brief only said "show a check can fail", half did not.
  - Asking every check to ship with a negative that fails for an asserted reason.
  - A reviewer that writes its own independent counter.
- The 2026-12-17 pipeline made this mechanical:
  - `pipeline/qa_game.py` serves `dist/` on an ephemeral port and runs the game's own tests. It drives headless Chromium at 1280×800 and 390×844, failing on console or page errors, failed requests, an empty or blank render, missing controls, horizontal overflow and off-screen controls. An optional `--interact` smoke presses arrow keys and one safe button.
  - Each failure in `qa/report.json` carries `code`, `stage`, `detail`, `fix_hint` and `evidence`, so the polish agent's work list is that array.
  - `pipeline/rubric.json` defines five 1–5 axes with written anchors.
  - `pipeline/ledger.jsonl` is an append-only run record with a validator.
  - The gate was shown to fail on a deliberately broken copy before it was trusted.

**Model tendencies** (`pipeline/MODEL_PROFILE.md`, rounds 1–4; small samples):

| Model | Strength | Weakness |
|---|---|---|
| Opus 5.5 | Engine correctness and polish | Claims narrower than they sound; persistence edge cases |
| Sonnet 5.5 | Feel and visual polish | Mobile layout and information display |
| Gemini Neon / Argon | Engines and search | Honesty of claims and curriculum; 2–3 review rounds |
| DeepSeek Flash, GLM, Kimi | Fast drafts or strong premises | A blocker every time until reviewed |

The reviewer model (another family) was the proven detector of claim-scope errors. The record's rules: never let one model both author and review, and builders differ by axis, not by overall quality.

**Why it went idle (inferred).**
- Each round needed a lead agent to write the brief, dispatch about ten agents, read every review and re-dispatch fixes. One round took one to two days of steering.
- The pipeline that would have removed the lead (a 7×24 loop) arrived only after round 4. One batch ran through it, then the user's attention moved to the benchmark line (`ludus/.ea/roadmap.md`, 2026-12-11 pivot).
- There was no idea backlog: every round's topic list was hand-written by the user, so nothing fed the loop.
- Results lived in Markdown reviews and a 10-line JSONL ledger with no UI to compare them, and the gallery shows builds, not verdicts.

**Take**
- Structured failures as the rebuild work list: `code / detail / fix_hint / evidence` (`pipeline/qa_game.py`). Specbook's `qa_report_json.failures[]` are plain strings. Give them codes and hints, and pass them into the rebuild prompt verbatim.
- An interaction smoke (`--interact`): press keys and click the primary control, then screenshot. This is already specbook's "Next" item; puzzle-jam shows the conservative form works.
- Layout checks specbook lacks: horizontal overflow, controls off-screen or too small on mobile, no visible enabled controls. Treat scroll-reachable controls as on-screen (`pipeline/README.md`, the echostep false positive).
- Prove each check fails on a broken input before trusting it. Keep a negative-control fixture for the smoke gate in the runner's tests.
- Name the trap in the spec. An idea's spec should list "acceptance items" plus "known traps" (the edge case most likely to be faked). Specbook's SPEC.md guard already stops the "fix the proof by changing the game" failure for acceptance items; keep "do not change the rules" in the rebuild prompt.
- A rubric with written anchors and a builder self-score next to the reviewer score. The gap is a cheap, honest signal for "which model for which kind of idea".
- A pitch before the build, committed, then no waiting (round 4). This is a light spec gate that costs no human round trip.

**Leave**
- A lead agent steering every round by hand: it is what stopped the project. Specbook's executor, queue and ledger in Postgres are the replacement.
- Rubrics for one domain (solver validity, mechanics originality) carried over unchanged. Specbook's ideas are general, so keep axes general (spec coverage, functionality, visual, mobile) and let a spec add its own items.
- One shared checkout for many agents with port blocks and naming conventions. Specbook's per-build workspace and process-group kill already remove that class.
- Judging only from screenshots and static DOM when the claim is about behaviour. Round 3's worst defects (screen ≠ state, lost work) only showed under interaction and reload.

Last looked at: 2026-12-28 (`git log` up to 2026-12-18; ludus only for the shared review and gallery parts).

## vibeU mini apps

**What.** A phone-first PWA for two people whose modules are "later made by chat" (`/data/projects/app/vibeu`; 176 commits, 2026-10-22 to 2026-12-26, active). A module is a page `.ea/docs/modules/<id>.md` that moves draft → spec → confirmed → built → in use, and code is written only after "confirmed" (`.ea/docs/modules.md`, D012).

**How a module is generated.**
- A "build room" in the app holds one request (D031/D032, `.ea/docs/modules/rooms.md`).
- The in-app assistant drafts a plan into the room's versioned note and checks it against `SPEC_CHECK` (records, visibility, lifecycle, home card, overlap, name). After an explicit yes it starts a Paseo Claude Code agent (`packages/server/src/agent/coder.ts`, D042).
- The agent writes the module straight into the monorepo (migration, store, ops, web registry), commits, deploys with `deploy/release.sh` and checks `/health`.
- The same room keeps the same agent, so a follow-up fix has the earlier context (`rooms.coder_agent_id`). The agent reads new messages with `vibeu room read --since`.

**Runtime.**
- Only built-in modules exist: a manifest in `packages/web/src/modules/<id>/index.ts` and a server module with tools, tick, push and calendar hooks.
- Each module owns its tables keyed by space and never writes another's; `arch.test.ts` enforces the import layers.
- The host gives identity, photos in object storage through signed URLs, push, a calendar feed, and agent tools bound to the viewer.
- The sandboxed SDK for generated modules was designed but never built: an iframe with `sandbox="allow-scripts allow-forms"` at a same-origin path, `postMessage` to a `vibe.*` API (`store`, `upload`, `notify`, `feed.post`), one shared JSONB table, and a fixed `module.json` + `index.html` template (`.ea/docs/modules.md` §SDK, `.ea/log/2026-10-23-sdk-and-ai.md`). D014 parks it: "built-in modules first; the SDK waits".

**What the constraint buys and costs.**
- Buys:
  - One look and feel through shared blocks.
  - Persistent shared data with per-record visibility. This is what made modules used daily (a meals module with 60+ logs per person, `.ea/log/2026-12-05-meals-review-and-kitchen.md`).
  - Push and cross-module activity.
  - Agent tools that work inside new modules.
  - One install and one login.
- Costs:
  - Every module is a migration plus host edits, and migrations do not undo (`.ea/log/2026-11-03-bei-builds.md`).
  - Only one coding agent can work at a time, in the one tree.
  - The builder runs with the live checkout and deploy rights; moving it to an isolated machine is blocked since 2026-11-09 (`vibeu-001`; `.ea/docs/security.md`).
  - The SDK surface kept moving with every new module, so it was never frozen, and most real modules needed server logic, AI or network access that SDK v1 excluded (bei-builds log §1).
  - The chat-to-module goal for the non-developer user is still unchecked (roadmap Phase 3b); recent modules came through forge issues instead.

**Take**
- A spec check before the build: v1 / later / not doing, plus a checklist (`SPEC_CHECK`), and the build starts on an explicit yes. Specbook's `shortlisted` status can carry this.
- Same-thread iteration: a rebuild carries the previous context. Specbook clones the parent workspace; add the handoff note (kiln) instead of a long-lived session.
- A "stopped without reporting" watcher that posts in the thread (`coder-stopped`, `.ea/docs/notifications.md`). Specbook's `recover()` covers process crashes, not silent no-ops.
- If a module target is ever built: a fixed template, a tiny bridge as the only path to data, and a mock of that bridge in the deterministic smoke (sdk-and-ai log).

**Leave**
- Generated code that edits the host (migrations, registry). It is what makes vibeU modules hard to undo and serial to build.
- A builder with live deploy rights and no preview. Specbook's isolated workspace, separate demo origin and gate are already stronger.
- Freezing an SDK before several demos show which primitives repeat (D014, D031).
- A same-origin iframe path for generated code. Keep specbook's separate demo origin.

Last looked at: 2026-12-28 (`git log` up to 2026-12-26).

## Problems to plan for

| Problem | Where it happened | Specbook today | Gap |
|---|---|---|---|
| Self-report counted as done | kiln pilots (`.ea/docs/workflow.md` §2); puzzle-jam R3/R4 self-scores | `live` is decided by artifacts, smoke and cross-model review, not by the builder | None for status. The builder's summary is not stored next to the verdict, so the self-vs-reviewer gap is not measured |
| A check that cannot fail | puzzle-jam blank-canvas dist check, dev-server check (`round3/LESSONS.md` §3) | Blank-render pixel test, external requests blocked, review is fail-closed | There is no negative-control fixture in the runner tests proving the smoke fails on a broken `dist/` |
| Behaviour judged from a still image | puzzle-jam screen ≠ state, lost work (§4, §6) | Reviewer sees two screenshots and a DOM dump; click-type items are `unverifiable` | No interaction smoke or reload check (already the roadmap "Next" item) |
| Fixing by weakening the spec | puzzle-jam Sokogram and Islands (`pipeline/MODEL_PROFILE.md`) | SPEC.md guard fails removed or reworded acceptance items; the reviewer reads the run-dir copy | Covered for acceptance lists; prose requirements outside a list are not guarded |
| Unstructured feedback into a rebuild | puzzle-jam before `qa_game.py` | `failures[]` are strings; reviewer majors and the change request go into the rebuild prompt | No failure codes or fix hints; no handoff note carried between builds |
| A provider outage burns the budget | kiln `kiln-009` | A failed build counts toward the auto-rebuild cap; no backoff | Separate infrastructure failures (Playwright missing, 429/5xx, timeouts on start) from builder failures; retry the former with backoff, without counting it against the cap |
| Silent retry loops | kiln watch timer, still retrying on 2026-12-28 | Failures are visible rows; no scheduler yet | Any future scheduler needs a cap per idea per day and a visible "stuck" state |
| Inherited environment leaks | kiln escalation #1 | `env -i` style allowlist, isolated HOME, model aliases pinned | Covered |
| Shared-machine collisions | puzzle-jam `pkill` and the shared browser | Process-group kill, `PLAYWRIGHT_CLI_SESSION` per build | Covered |
| A human steering every round | puzzle-jam lead, kiln supervisor attention | Manual Build, Rebuild and `/rebuild` buttons; no scheduler | Ideas only move when the user clicks. Acceptable now; decide below |
| Subsystems before one end-to-end success | kiln (about 14 subsystems in 48 h) | Four issues, each live before the next; one idea and four builds so far | Keep the order: fill ideas (specbook-005) and run builds before adding Agora or arena features |
| Output nobody uses | kiln scores, puzzle-jam ledger without UI | Ideas and demos are browsable in the PWA | The incubator's value is "what to build next"; there is no verdict view yet ("worth a mainline project?") |
| Too few builders to compare | puzzle-jam had 7–11 models; specbook builds so far are all one model on one harness | Only `claude` and `codex` adapters, one seeded builder | The model × harness hint needs at least two builders actually used |

## Design options for specbook

### Autonomy and scheduling

- **A. Manual only (today).** The user or the lead presses Build, Rebuild or `/rebuild`. Cheapest, with no runaway risk. Ideas only move when someone looks.
- **B. Budgeted nightly scheduler.** A timer picks the top N `shortlisted` ideas by score that have no live build, builds each once, rebuilds once on gate failure, and stops. Hard caps: builds per night, cost per night, the existing rebuild cap. Infrastructure failures retry with backoff and do not count. Code decides; no supervisor model.
- **C. Agent supervisor (kiln-style).** A model reviews the board and decides what to build. This is kiln's most expensive and most fragile part.

**Recommendation: A now, B once specbook-005 has filled the backlog and about ten manual builds have passed.** Add kiln's rule first: a repeated failure must become a visible state, never a silent retry. Leave C.

### Spec and iteration

- **A. Spec as free Markdown (today)** plus the SPEC.md guard on acceptance lists.
- **B. A small spec template:**
  - pitch (one sentence: what a visitor can do);
  - acceptance items;
  - known traps (the edge case a builder is likely to fake);
  - out of scope (v1 / later / not doing).

  The builder commits a short `NOTES.md` handoff (what it built, what it skipped and why, a self-score on the reviewer's axes). Rebuilds read the parent's `NOTES.md` and structured failures.
- **C. Phase gates with a human stop** (round 2's design review). Better designs, but a human round trip per build.

**Recommendation: B.** It is the cheapest form of the three lessons that worked: name the trap (puzzle-jam), write a handoff (kiln), get an explicit spec yes (vibeU). It also yields the self-vs-reviewer gap for the side effect. Make `shortlisted` mean "the spec passed the template check".

### Demo target

- **A. Free-form static `dist/` only (today).** Maximum expressiveness and fair comparison across builders. No persistence beyond `localStorage`, no backend.
- **B. Add an opt-in `miniapp` profile.**
  - Still `dist/index.html`, plus a fixed `sdk.js` served from the demo origin that exposes only `kv.get/set/list/remove`, namespaced by build and capped in size and rate.
  - The smoke injects a mock bridge, and the reviewer checks that only the SDK is used.
  - It buys persistence and "try it for a week".
  - It costs API design and abuse limits, and vibeU never froze its own surface.
- **C. Constrained runtime only (vibeU-style).** Consistent and safe, but most interesting ideas need things the runtime lacks, and the comparison would measure the SDK, not the builder.

**Recommendation: A, with B in the roadmap's Later.** Revisit B only when three or more live demos are judged worth keeping and clearly need saved state. Never let generated code touch specbook's own API or tables.

### Builder choice per idea

- **A. One default builder for every idea (today: one model on one harness).**
- **B. The default builder plus a scheduled second builder from another family** on some ideas (for example every third, or on request). The result is a small, honest table of QA pass rate, rebuilds needed, cost and the self-vs-reviewer gap, per idea tag.
- **C. Every idea built by every builder** (puzzle-jam round 1 style). Rich comparison, but cost grows with the number of builders, and it turns the incubator back into a benchmark the user said is not the goal.

**Recommendation: B.** The idea's maintainer is one builder; a second builder is a deliberate probe, not a default. Reuse puzzle-jam's profile as a prior: Opus for engine-heavy ideas, Sonnet for feel and polish ideas, never the builder's family as reviewer.

### Hosting and object storage

- **A. Run-dir `dist/` served by specbook on the demo origin (today).** Simple; the demos are small and stay behind the gate.
- **B. Copy live builds to private object storage with signed URLs.** Needed only when a demo is shared outside the gate or carries large assets, because the public relay has low bandwidth (the `app-hosting` rule).

**Recommendation: A, with B in Later.** Trigger it on the first demo larger than a few MB or the first public share. Keep failed and superseded builds' run dirs prunable by a retention rule (for example the last 3 per idea plus every live one), so the runs directory does not grow without bound.

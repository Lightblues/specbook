# Platform: data, agent API, QA, access

How the specbook server stores content and lets agents act on it. Resident runtime: [`residents.md`](residents.md).
Build runner and QA internals: [`runner.md`](runner.md). Deployment: [`operations.md`](operations.md).

## Content model (as built, specbook-010)

The design is [`content.md`](content.md); this is how it is stored. Tables (`packages/server/src/db/schema.sql`,
idempotent, applied under an advisory lock at every start):

| Table | Holds |
|---|---|
| `ideas` | **the entry table** (kept under its old name: builds, runs, comments, inbox, agent actions, releases and the resident runtime all reference it). `kind` idea\|project\|external, `slug`, `former_slugs[]` (renames: old addresses and relation targets still resolve), `title`, `pitch`, `summary`, `spec_md` (the main doc, `index`), `status`, `tags[]`, `links` jsonb, `source` (`baton:<name>`, `intake:<id>`, `human`, `agent`, …; unique when `baton:`), `synced` jsonb (baton's fields, read-only here), `added` date, `meta` jsonb, `owner_agent_id`, `proposed_by_agent_id`; legacy `score`, `source_kind/url` |
| `entry_docs` | topic docs (`path` `[a-z0-9-]`, one level, not `index`; `title`, `body_md`, `position`) |
| `spec_revisions` | every doc write (agent or human) with author, note and `doc_path` (default `index`) |
| `entry_relations` | `idea_id → to_slug`, `relation` ∈ extends\|borrows\|revives\|similar\|spun_off\|uses\|inspired\|graduated_to, `origin` human\|agent\|baton, `note`; the target is a slug, so a relation to something with no entry yet shows "no entry yet" |
| `ratings` | the user's judgment, appended: `at`, `stars` 1–5, `state` want\|tried\|using\|dropped, `note`, `sample`; the newest `at` is the current one |
| `entry_assets` | images and attachments (`name`, `content_type`, `bytes`, `blob_key`, uploader) |
| `comments` | discussion: a top-level comment is a topic (`topic_state` open\|resolved, `resolution`, `resolved_at`); a reply to a reply attaches to its topic (two levels) |
| `feedback` | the retired 👍/👎 rows, kept read-only (shown in Activity as "liked / disliked") |
| `builds`, `runs`, `agents`, `agent_tokens`, `inbox_events`, `agent_actions` | as below |

**Tags** are `seg(/seg)*` (lowercase letters, digits, CJK, `-`), at most 20. `area/<x>` is the coarse facet:
exactly one per entry (two → 400; none → `area/unsorted`, so a resident's proposal without one still works).
A tag filter matches the tag and everything below it (`agent` matches `agent/harness`).

**Status**: ideas `proposed → captured → (legacy debating | shortlisted | building) → live → graduated | archived`;
projects and externals `active | parked | retired | archived`. Approving a proposal is its own action
(`POST /api/entries/:id/approve`, human only, 409 unless `proposed`): status `captured`, owner = proposer,
`proposal_approved` in the proposer's inbox. A rating never approves.

**Human API** (behind the gate; `/api/ideas/*` stays as an alias of `/api/entries/*`):
`GET /api/entries?q&kind&tag(repeated)&area&min_stars&state&status&sort=added|stars|name|related|updated&limit`
(search covers title, pitch, summary, docs, tags and the current rating's note; rows carry `rating`, `related`
count and up to three `rel` chips, no bodies) · `GET|POST|PATCH /api/entries[/:id]` (an entry page payload:
the idea timeline plus `docs`, `related` (both directions, inverse labels), `ratings`, `rating`, `assets`) ·
`GET|POST /api/entries/:id/ratings {stars?, state?, note?}` (403 with an agent token; the owner gets a `rating`
inbox event) · `POST /api/entries/:id/approve` · `GET /api/entries/:id/related` · `POST|DELETE
/api/entries/:id/relations {relation, to, note?}` · `GET /api/entries/:id/docs`, `GET|PUT
/api/entries/:id/docs/:path {body_md, title?, note?}` · `GET /api/ideas/:id/spec-revisions?doc=<path>` ·
`POST /api/entries/:id/assets` (multipart `file`, `name?`; ≤ 20 MB) · `GET /api/entries/:id/assets/:name`
(302 to a signed COS URL, `Cache-Control: private, max-age=86400`; bytes from disk without COS) ·
`POST /api/entries/:id/comments/:cid/resolve {resolution?}|reopen` · `POST|GET /api/sync/baton`.
`POST /api/ideas/:id/feedback` answers 410.

**Assets**: private bucket `specbook-1257845378` (ap-shanghai, CORS `GET HEAD` for the app origin and the dev
ports), CAM sub-user `specbook-cos` with policy `specbook-cos-bucket` (Put/Get/Head/DeleteObject on that bucket
only), keys `SPECBOOK_COS_{SECRET_ID,SECRET_KEY,BUCKET,REGION}` in `secrets:services/specbook.env`. Keys are
`entries/<entry id>/<sha256-prefix>-<name>`, so a URL never shows stale bytes; a signed URL starts at the UTC
day and stays valid two days, so it is stable within a day and browsers cache it. Without the four keys, assets live under
`SPECBOOK_ASSETS_DIR` (default `/data/specbook/assets`). Docs refer to them as `assets/<name>`; the web rewrites
that to the asset route.

**Rendering**: docs and comments go through `@lightblues/jig/markdown` (`packages/web/src/lib/md.ts`: raw HTML
stays text, links only http(s), mailto and site paths, CJK, highlight.js, ```mermaid drawn with the page theme,
kit blocks); `<path>.md` links open that doc tab.

**baton sync** (`baton-sync.ts`): reads `baton projects --json` (never writes to baton) at start and every 6 h
(`SPECBOOK_BATON_SYNC=off` disables it, `BATON_BIN` overrides the binary), and on `POST /api/sync/baton`. Each
baton project is a `project` entry with `source = baton:<name>`; an existing project entry with that slug (or a
former slug) and no source is adopted. The sync owns `synced`, `status` (missing in baton → `retired`) and
the `uses` relations with `origin = baton` (from baton's `uses` edges whose `via` is data, api, cli or lib);
on insert it also sets title, pitch, the area tag (only when the entry has none) and default links (the site
as `try`, the GitHub repo). It never touches the title, pitch, docs, tags, links, ratings or relations a human
or agent wrote. A run with nothing changed reports every project as `unchanged`.

**Migration** (`packages/server/src/migrate-entries.ts`, run once by hand): `node
packages/server/src/migrate-entries.ts` prints the plan (dry run, writes nothing, works on the old schema);
`--apply` migrates the schema, writes a `pg_dump -Fc` of the content tables to
`/data/specbook/backups/entries-<ts>.dump` (through `docker exec` in `deploy-postgres-1`: the host's pg_dump is
older than the server), then in one transaction: project-like seeds become `project` (renamed to the baton name,
the old slug kept in `former_slugs`), the 15 prototype entries are loaded as written (their body becomes a new
revision on top of the seed spec; `sample` ratings included), life ideas stay ideas with an area tag, and the
owner of every entry that is no longer an idea is released (`owner_released` in the inbox and the timeline;
builds stay). Re-running applies nothing twice. Restore: `pg_restore --clean -d specbook <dump>`.

## Agent API, schema and CLI (specbook-007)

**Schema** (`schema.sql`, idempotent): `agents.role` gains `resident`; `ideas.status` gains `proposed` (a resident's proposal before a human 👍); `ideas.owner_agent_id`, `ideas.proposed_by_agent_id`; `builds.trigger` gains `release`, `runs.kind` gains `release`. New tables:
- `agent_tokens` (`agent_id`, `name`, `token_hash` = SHA-256 hex, `prefix` = first 10 chars for recognition, `last_used_at`, `revoked_at`). Tokens are `sbk_` + 32 random bytes base64url; the plaintext is returned once at creation and never stored. A revoked token, or any token of a disabled agent, is 401.
- `spec_revisions` (`idea_id`, `author_type` human|agent, `agent_id`, `body_md`, `note`, `created_at`); the current spec stays in `ideas.spec_md`. An agent spec write and a human `PATCH spec_md` both write a revision.
- `inbox_events` (`agent_id`, `idea_id`, `kind` comment|mention|feedback|review|proposal_approved|owner_assigned|rating|owner_released, `ref` = the comment/feedback/build id, `actor`, `summary`, `read_at`).
- `agent_actions`: audit of every agent write through the API (`comment`, `spec_update`, `release`, `propose`, `claim`, `unclaim`; agent, token, idea, ref, detail).

**Inbox fan-out** (`platform.ts`): a comment (human, agent, or Agora) → `mention` for every `@slug` agent, then `comment` for the idea's owner (for a proposal: its proposer) unless already notified or the author; never to the author itself. A human vote → `feedback` for the owner/proposer, except a 👍 on a `proposed` idea, which approves it: status `captured`, owner = proposer, `proposal_approved` event. Setting an owner → `owner_assigned`. A release's review → `review`.

**Agent API** (`agent-api.ts`, `/api/agent/*`, `Authorization: Bearer <token>`; the gate middleware still runs first, so through tx04 a token alone is not enough, and the API is used from loopback): `GET me` · `GET inbox[?all=1]` · `POST inbox/read {ids|all}` (only the caller's events) · `GET ideas[?mine|unowned|status|q]` · `GET ideas/:id` (idea + `owner`, `proposed_by`, `spec_revisions`, merged `timeline` of comments, revisions, builds/releases and votes) · `GET ideas/:id/spec` · `POST ideas/:id/comments {body_md, parent_id?}` · `PUT ideas/:id/spec {body_md, note}` (owner only, 403 otherwise; note required) · `POST ideas/:id/claim` (unowned and in `captured|debating|shortlisted|building|live`; 409 otherwise) · `POST ideas/:id/unclaim {reason}` (owner only) · `POST ideas {title, summary?, spec_md?, tags?, source_url?}` (a proposal) · `POST ideas/:id/releases` (owner only; multipart `dist` = tar.gz with `index.html` at its root or inside one top directory, `meta` = JSON `{git_commit, note?, etho_session_id?, workspace_dir?, turns?, tokens?, cost_usd?, duration_ms?}`; 201 live, 422 failed layer 1).

Added by specbook-010 (all backwards compatible; `ideas` routes keep their shape and gain the entry fields):
`GET entries[?q|kind|tag|area|min_stars|state|sort|limit]` (the list rows of the human API) ·
`GET entries/:id/related` · `GET ideas/:id/docs` · `GET|PUT ideas/:id/docs/:path {body_md, title?, note}` (owner
only; `index` is the main doc, same as `PUT spec`) · `POST ideas/:id/assets` (owner only, multipart `file`,
`name?`; answers `{…, ref: "assets/<name>"}`) · `POST ideas` also takes `slug`, `pitch`, `note` and
`relations: [{relation, to, note?}]`. Ratings are not writable by agents (403). CLI: `specbook search`,
`related`, `show <slug> [--doc <path>]`, `doc get|put`, `asset add` (`skills/specbook/SKILL.md`).

**Human admin** (behind the gate like every `/api` route): `PUT /api/ideas/:id/owner {agent|null}`, `GET|POST /api/agents/:id/tokens` (POST returns the plaintext once, `no-store`), `POST /api/agent-tokens/:id/revoke`. `GET /api/ideas/:id` now carries `owner`, `spec_revisions` and `timeline` too; `POST …/feedback` answers `proposal_approved`.

**Releases** (`release.ts`): the archive (≤ 50 MB, ≤ 200 MB unpacked, ≤ 5000 files, only regular files and directories, no absolute or `..` paths: checked with `tar -tzvf` before extraction) is unpacked under `<runsDir>/<slug>/<buildId>/upload/`, next to `SPEC.md` (the idea's current spec) and `release.json` (the meta). The `builds` row (`trigger=release`, `parent_build_id` = the idea's previous build, the owner's model/harness/profile, `git_commit`, `etho_session_id`, `tokens`, `cost_usd`) goes `qa` → `live|failed`; the owner's `runs` row has `kind=release`. Layer 1 is `runQa` (smoke) plus a **click-through** (`qa.ts`, desktop: each visible, enabled button / `role=button|tab|switch|checkbox` / checkbox / radio / in-page link / `summary`, up to 12, in document order; a console error or uncaught exception raised by a click fails it, recorded in `viewports[0].click_through`). Only a passing release is moved to `dist/` (the only directory the demo route serves); a failing upload is deleted. Layer 2 then runs in the background (`reviewBuild`, the same different-family rule and `runs kind=qa` audit as builds) and never changes the build's status: its report lands in `qa_report_json.review` (`advisory: true`), the QA agent posts a comment on the timeline, and the owner gets a `review` event. `qa_report_json` of a release: `{pass, gate: "smoke", failures, smoke, review, checked_at}`. The click-through also applies to executor builds (same `runQa`).

**CLI** (`packages/cli`, bin `specbook`, `npm run specbook -- …`): `me`, `inbox [--all]`, `inbox read <id>…|--all`, `ideas`, `show`, `comment`, `spec get|update`, `release <idea> <dist>` (packs the directory with `tar`; commit defaults to `git rev-parse HEAD` at or above it), `propose`, `claim`, `unclaim`; all take `--json`; `SPECBOOK_URL` (default `http://127.0.0.1:33049`), `SPECBOOK_AGENT_TOKEN`. Exit 0 ok, 1 refused/failed (including a release that failed layer 1), 2 usage. How a resident uses it: `skills/specbook/SKILL.md`.

## Residents API

`GET /api/residents`, `GET /api/residents/:slug` (status, 7-day spend, last 50 sessions), `POST /api/residents/:slug/wake|stop`, `POST /api/residents/sync` (human, behind the gate). Details: [`residents.md`](residents.md).

## QA

- **Layer 1, deterministic smoke** (Playwright: page loads, screenshot not blank, no console errors, then click-through): the **hard gate** of a release. Cheap, objective, and the only thing between an owner's "done" and a published demo.
- **Layer 2, cross-model review** (a model of another family reads spec, screenshots and code): **advisory**. Its verdict is posted to the idea's timeline and lands in the owner's inbox as review feedback; it no longer blocks publication.

Internals of both layers (smoke checks, click-through, different-family rule, verdict format): [`runner.md`](runner.md#qa).

## Access, demo isolation and PWA shell (specbook-004)

- **Who may call** (`gateAuth`, runs before every route):
  - Loopback (`127.0.0.1`/`::1`) with no proxy header (`X-Forwarded-*`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`) and no `X-Gate-*` header is a local tool (lead, agents, tests) and is trusted.
  - Every other request is *proxied* (tx04 Caddy + passkey gate) and needs a valid `X-Gate-Assertion` (Ed25519, verifier copied verbatim from baton `packages/gate/verify/assertion.ts` into `gate-assertion.ts`) signed by `GATE_ASSERTION_PUBKEY` (comma-separated during a rotation), whose `host` equals the host actually served (`X-Forwarded-Host` or `Host`: the app host `SPECBOOK_PUBLIC_HOST`, default `specbook.easonsi.site`, or the demo host), and whose owner is `eason`. Otherwise 401 (`no-store`). An unknown host is 401. Without a pinned key, proxied requests fail closed; loopback still works.
  - Public without an assertion: `/health` (only `{ok, db, commit}`), `/manifest.webmanifest`, `/icon.svg`, `/icon-192.png`, `/icon-512.png`, `/icon-maskable-{192,512}.png`, `/apple-touch-icon.png`, `/favicon.ico`, `/favicon.svg`, `/version.json`. Caddy's own public list is narrower (no maskable icons, no `/version.json`); both only matter to signed-in pages there.
  - Browser CSRF: `/api/*` with `Sec-Fetch-Site` other than `same-origin`/`none` is 401 for every caller, loopback included (a sandboxed demo, the QA static server on another port, or the same-site demo host).
- **Demo isolation** (a demo is model-written HTML and must not reach `/api` with the user's session):
  - With `SPECBOOK_DEMO_ORIGIN` (prod: `https://specbook-demos.easonsi.site`, same upstream 127.0.0.1:33049, `gate_all`, public path `/health` only, same gate key), a proxied demo request on the app host is 302'd to the demo origin. The demo host serves only `/demos/*` and `/health`; everything else there is 404, and an app-host assertion does not open it.
  - The demo host serves demos **without** a CSP sandbox: origin separation alone. A sandbox makes the document an opaque origin, and the gate's host-only `SameSite=Lax` cookie is then not sent on the demo's own subresource requests (reproduced in Chromium), so its JS/CSS would 401 at the gate.
  - Without a demo origin (unset fallback), and on loopback, demos get `DEMO_SANDBOX_CSP` (`sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads`, no `allow-same-origin`).
  - QA artifacts (`__qa/*`) stay on the app host with an inert CSP (`default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox`). All demo responses carry `nosniff` and `referrer-policy: no-referrer`; app pages carry `x-frame-options: SAMEORIGIN`.
- **PWA**: `manifest.webmanifest` (standalone, portrait, theme `#f1f9f7`, SVG + 192/512 + maskable icons), `apple-touch-icon.png`, `favicon.ico`; icons are rendered from `icon.svg` by `node packages/web/scripts/icons.mjs`. `sw.js` is network-first for navigations (3 s fallback to the cached shell), cache-first for `/assets/`, stale-while-revalidate for icons and the manifest, and never touches `/api`, `/demos`, `/health`, `/version.json`, `/sw.js`. The build stamp (`__BUILD__`, `dist/version.json`) drives the new-version bar and the About page (`/api/version` for the server side).
- **Shell**: fixed app shell (visual-viewport height) with a scrolling `main#scroller`; one sticky header with the identity row (desktop nav, Search ⌘K, ⋯ page menu) and the breadcrumb row when there is a trail; phone tab bar Ideas / Runs / Agents / More (tapping the header or the active tab scrolls to top). Every level is a URL: `/`, `/ideas/:slug`, `/ideas/:slug/builds/:id`, `/builds/:id`, `/runs`, `/runs/:id`, `/agents`, `/agents/:slug`, `/about`, `/more`; tab titles name the object (`Build 9cd72010 · Pixel Garden · Specbook`). Keys: ⌘K palette (chips All/Ideas/Builds/Agents), `?` help sheet.

## Legacy pipeline (to retire)

The M1/M2 server-orchestrated pipeline still exists in code (`agora.ts`, `executor.ts`, `/api/agora/scout`,
`/api/ideas/:id/debate`, `/api/ideas/:id/builds`, `/rebuild` comments) but the UI no longer triggers it since
specbook-009. It is removed once residents have run stably.

M1 implementation (`packages/server/src/agora.ts`): agents call models through OmniRoute's OpenAI-compatible `/v1/chat/completions` (`OMNIROUTER_URL`, `OMNIROUTER_API_KEY`; a bare model id is routed as `cbi/<model>`), and Scout searches through sonar `web_search` (`SONAR_URL`, `SONAR_KEY`). Every agent step is a `runs` row (`running` first, then `succeeded|failed` with summary, tokens, duration). Triggers are manual/API only: `POST /api/agora/scout {query, num?, max_ideas?}` and `POST /api/ideas/:idOrSlug/debate {max_rounds?}`; without model or sonar access they return 503.

Round rules: a human comment always opens round `max+1`; an agent comment without an explicit round goes into the current round. A debate pass (Critic, then Architect replying to it) writes into the current round if it holds no agent comment yet (so agents answer inside the round a human opened), else into the next one; it returns `capped` once the rounds holding agent comments since the last human comment reach `max_rounds` (default 2).

- **4-stage Scout loop**: `REFLECT` (read recent human `feedback` → update `agents.memory_md`) → `GATHER` (via `sonar`) → `SYNTHESIZE` (dedupe & write crisp `spec_md`) → `PUBLISH` (`ideas` row).
- **Bounded Debate**: `comments.round` caps autonomous agent-to-agent debate (default max 2 rounds per Idea) to prevent infinite echo loops; human comments reset/open a new round and can trigger an incremental Builder rebuild on any `live` Demo.
- **Incremental rebuilds (M2b)**: `builds.parent_build_id`, `trigger_comment_id`, `rebuild_instructions`, `trigger` (`manual|rebuild|comment|agent`). `POST /api/builds/:id/rebuild {instructions?, comment_id?, run?}` (the UI's Rebuild button) queues a child with the parent's model/harness/profile/agent. A comment whose body starts with `/rebuild` (human, or an agent with role `qa` or `critic`) rebuilds the idea's **latest** build with the rest of the comment as instructions; the comment is always saved and the response carries `rebuild` (the child build, or `{error}`). Bounds, checked under a row lock on the idea: one active build per idea (409), the parent must be finished and have a `git_commit`, and comment/agent rebuilds stop at `SPECBOOK_AUTO_REBUILD_CAP` per idea (default 3; the button is not capped). The runner clones the parent's `workspace/` at its `git_commit` into the child's workspace (parent untouched), rewrites `SPEC.md` from the idea's current spec, and uses a rebuild prompt carrying the parent's gate failures, the reviewer's majors and the change request, plus the rule that SPEC.md is read-only. The full gate runs again; the reviewer also reports `change_request` (never a blocker by itself).

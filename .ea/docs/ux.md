# Web UX (target)

Status: **proposed 2026-12-29, awaiting the user's confirmation.** The target the content-model issue builds
to. Data behind it: [`platform.md`](platform.md) (projects from baton, `project_notes`, `links`).

Principles: reading first (agents write, the human signals); one screen answers "what changed and what needs
me"; nothing copied from baton, forge or a repo, only linked; UI chrome English, content as written (mostly
Chinese); `pwa` skill conventions (breadcrumb per level, tab titles name the object, ⌘K, phone layout at 390 px).

## Navigation

| Desktop header / phone tab | Route | Replaces |
|---|---|---|
| **Ideas** (home) | `/` | Ideas |
| **Projects** | `/projects`, `/projects/:name` | (new) |
| **Residents** | `/residents`, `/residents/:slug` | Agents |
| **Activity** | `/activity`, `/runs/:id` (audit detail) | Runs |
| More (phone only): About, Settings | `/more` | |

⌘K searches ideas, projects and residents. The Ideas tab shows a dot when "Needs you" is not empty.

## Ideas (home)

```
Needs you (2)                                          ← hidden when empty
  ▸ ledger proposed "变更流里怎么表示删除"  [👍 Approve] [👎]
  ▸ pip replied to your comment on "Taki 三次上限"       [Open]
─────────────────────────────────────────────────────
[All] [Active] [Live] [Captured] [Proposed] [Archived]   Project ▾   Owner ▾   Sort: Latest activity ▾
┌───────────┐ 导出协议演示页                      ● (unread since last visit)
│ screenshot│ 两个 App 写入，读者用游标拉取……
│ of latest │ extends sonar · pip (Opus × claude) · live v3
│ release   │ pip released v3 · 2h ago
└───────────┘
┌───────────┐ 照片转 Q 版公仔
│  no demo  │ captured · no owner
└───────────┘
```

- Card: thumbnail = latest live release's desktop screenshot (placeholder otherwise); title; pitch (2 lines);
  link chips (`extends sonar`, `revives agora`); owner and pairing; status with version; last activity line.
- "Needs you": proposals waiting for a 👍, owner replies to your comments, an owner asking you something
  (`@human`), a resident `stuck`. Unread = activity after your last visit (kept in the browser).

## Idea page `/ideas/:slug`

```
Ideas › 导出协议演示页                                              ⋯
导出协议演示页                                      live · v3
两个 App 写入，读者用游标拉取，可视化游标和 more 标记
extends [sonar]  borrows [forge]       owner: pip · Opus × claude
┌──────────────────────────────────────────────┐
│               demo (iframe)                  │  v3 · 2h ago · Gate ✓ · Review: 2 majors ▸
│                                              │  [Open full screen] [Versions ▾]
└──────────────────────────────────────────────┘
[Timeline]  [Spec]  [Releases]
  pip      released v3: 加了删除事件的可视化               2h   Gate ✓ · $0.82 · etho ▸
  you      能不能演示一下读者掉线后重连？                    5h
    └ pip  会做：v3 加了"断开/重连"按钮（决定 + 理由）      3h
  review   2 majors: …                                      1d   (advisory)
  pip      spec revision: 加入"重连"验收项                  1d   diff ▸
─────────────────────────────────────────────────────
[ Comment… @pip ]                       [👍] [👎] (+ reason)
```

- Demo panel only when there is a live release; otherwise a placeholder that says why (no owner / not built
  yet / last release failed the gate, with the failure).
- Timeline (default): releases, comments threaded with the owner's replies, spec revisions (diff on click),
  votes, QA reviews, link changes, graduation. Newest first.
- Spec: current spec in the template sections; revision history with diffs. Read-only.
- Releases: version list with screenshots, gate result, review, cost, duration, etho link.
- ⋯ menu (decisions): Approve proposal · Assign / change owner · Edit links · Mark graduated (pick a project
  or a forge issue) · Archive / Restore.
- Graduated idea: a banner "Graduated → forge `vibeu-031`" (or "→ project lumen"); timeline stays.

## Projects `/projects`

```
[Active 24] [Parked 3] [Retired 6]      Area ▾  Layer ▾
┌ sonar ──────────────────────┐ ┌ nexus ─────────────────────┐
│ Upstream tool service …      │ │ Native Mac app …            │
│ 一个注册表三种入口；变更流…   │ │ 只有原生 App 才做得到的…     │
│ 3 ideas · 1 live · ⤴ App Repo│ │ 1 idea · ⤴ Install Repo     │
└──────────────────────────────┘ └────────────────────────────┘
```

Card: name, baton summary, first line of `why_md`, idea counts, the open/install link. Ordered by latest idea
activity, then name.

## Project page `/projects/:name`

```
Projects › sonar                                                    ⋯
sonar                                 active · service · knowledge
Upstream tool service - search, web pages, …            (baton summary)
[⤴ App] [Repo] [npm] [Docs] [baton] [forge · 2 open]    (curated links; fallback from baton)

Why it matters                                           [Edit]
  · 一个工具注册表，同时提供 CLI、MCP、HTTP …
  · 变更流协议：游标不透明、不跳号 …
  · 依赖单向 …

Relations                                                (baton)
  came from: intake (split 2026-10-23)
  uses: iris · forge · nexus        used by: intake

Ideas (3)                                                [+ New idea about sonar]
  extends   导出协议演示页        live v3 · pip
  extends   agent 如何选对工具    proposed · ledger   [👍 Approve]
  borrows   …
Graduated here (0)
```

- Nothing on this page is copied from baton: summary, status, relations and forge count are read live (cached
  5 min); a baton outage shows the stored name and "baton unavailable", never stale copies.
- `why_md` and curated links are the only things edited here (human; residents may propose an edit as a
  comment on an idea, not edit directly).
- Links marked `private` (vibeU's app) show a lock and are never returned by the agent API.
- Native or extension projects (nexus, iris) show Install / Store links instead of App; never a demo.
- Retired projects add a link to their baton refs card; "+ New idea" offers `revives`.
- "+ New idea about sonar": a short form (title, pitch, relation), creates a `captured` idea with the link.

## Residents `/residents`, `/residents/:slug`

```
Residents › pip                                       [Wake now] [Stop] [Disable]
Pip · claude-opus-5.5 × claude · configured        ● running 12m (inbox: 2 events)
persona (from residents/pip.md, collapsed)
Owns (4)   导出协议演示页 live v3 · 照片转公仔 captured · …
Spend      7-day sparkline · today $1.40 · total $9.80
Sessions   time · trigger · duration · cost · result summary · etho ▸   (failed ones red; stuck banner)
```

The list page: one row per resident with status (idle / running / backoff / stuck / disabled), next wake,
owned count, today's spend.

## Activity `/activity`

One feed of everything, newest first, filter chips: Releases · Comments · Sessions · Proposals · QA · Failures.
Each row links to the idea, resident or run. `/runs/:id` stays as the audit detail (logs, prompt, etho).

## Not in the UI

Spec editing, build / rebuild buttons, debate, scout runs, token management beyond Settings, any copy of a
project's commits, issues or docs.

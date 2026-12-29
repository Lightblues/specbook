# Content model

Agreed with the user on 2026-12-29 (decisions S008–S011). **Built** by `specbook-010` (as built: [`platform.md`](platform.md), Content model). Deviations: the table keeps its name `ideas` (everything references it; `/api/ideas/*` stays as an alias of `/api/entries/*`); the main doc stays in `ideas.spec_md`, topic docs are `entry_docs`; an entry without an area gets `area/unsorted`; rating state labels in the UI are English (Want, Tried, Using, Dropped). The worked example is the
prototype: [`prototype/`](prototype/README.md) (15 entries, `preview.html`), which is also the seed data and the
acceptance sample. Current as-built tables: [`platform.md`](platform.md).

## One entity: the entry

Everything in specbook is an **entry**. `kind` says what it is; adding a kind adds a value, not a table.

| kind | What | Body written by | Can have |
|---|---|---|---|
| `idea` | something not built yet | its owner resident (every write a revision) | owner, releases, demo |
| `project` | one of the user's own projects, active or retired | the user, or an agent's draft the user accepts | fields synced from baton |
| `external` | an outside project, product or paper worth keeping as a reference | whoever adds it | GitHub metadata through sonar |

Fields:

```
slug · kind · title · pitch (one line) · status · tags[] · added
links[{label, url, kind: try|install|repo|docs|board, private}]
source            baton:<name> | intake:<item id> | quill:<path> | human | agent
synced            fields copied from the source (baton summary/status/layer/area/edges, forge counts); read-only here
owner_agent_id    idea only
meta jsonb        small per-kind extras until they earn a column
```

- **Body**: a main doc (`index`) plus optional topic docs (one level, `entry_docs(entry, path, title, body_md)`,
  each with revisions). Images and attachments: `entry_assets` in a private COS bucket served by signed URL,
  referenced as `assets/<name>` in the Markdown. Rendering: `@lightblues/jig` markdown (CJK, KaTeX, mermaid).
  Templates: idea = 为什么 / 核心机制 / 验收项 / 陷阱 / 不做; project and external = 有意思在哪 / 可以借用的点 /
  对照自己的项目 / 开放问题. A project's design stays in its own repo's `.ea/docs/`; the entry links to it.
- **Tags**: one namespace, Obsidian-style nesting (`agent/harness`); filtering on `agent` matches every
  `agent/…`. Reserved prefixes are facets: `area/<x>` (exactly one per entry, checked on write) is the coarse
  group. A new facet is a new reserved prefix, never a column. Tag management (usage, merge, rename) comes when
  the tag list gets messy.
- **Relations**: `entry_relations(from, to, relation)`, relation ∈ `extends | borrows | revives | similar |
  spun_off | uses | inspired | graduated_to`; shown from both ends with the inverse label. A forge issue or a
  URL as a target is a link on the entry, not a relation.
- **My judgment**: `ratings(entry, at, stars 1–5, state: want|tried|using|dropped, note)`, appended, never
  overwritten; the newest is the current rating used by cards, filters and sorting. It replaces 👍/👎. Only the
  human writes ratings. Approving a resident's proposal is its own action.
- **Visuals are derived, not stored**: icon = GitHub owner avatar when there is a GitHub link, else a letter on
  a gradient; cover = the GitHub social card for `external` entries, else a gradient seeded by the slug
  (later: a screenshot of the site or of the latest live release).
- **Discussion**: two-level threads; a top-level comment is a topic with `open | resolved` and a resolution
  note; replies are one level. An owner answers each topic with a decision and a reason and resolves it.

## Sources and boundaries

- **baton**: every project in baton `projects/` (and retired ones with a refs card) is a `project` entry,
  synced on a schedule and on demand; synced fields are read-only in specbook. baton stays the source.
- **intake**: captures everything the user reads. specbook holds only what is worth keeping as a reference;
  an item is promoted (by the user, or proposed by a scout resident and approved) into an `external` entry with
  `source: intake:<id>`. specbook never crawls GitHub, Product Hunt or Reddit itself.
- **forge**: an idea that matures usually graduates into a forge issue of a project (`graduated_to` link) or
  into a new project.

## Lifecycle (idea)

`proposed → captured → active (has an owner) → live (has a passing release) → graduated | archived`. Projects
and externals use `status` as given by their source (`active | parked | retired`, or `active | archived`).

# Entry prototype (2026-12-29)

A hand-written trial of the entry format agreed on 2026-12-29 (one entity, `kind`, a main doc plus optional
topic docs, typed relations, links up front), before any schema or UI is built. Content is Chinese, field
names English. `preview.html` renders the same entries as the target pages.

| Entry | kind | Shows |
|---|---|---|
| [sonar](entries/sonar/index.md) (+ topic doc [export-protocol](entries/sonar/export-protocol.md)) | project | a service with a web console; a topic doc |
| [nexus](entries/nexus/index.md) | project | a native Mac app: install links, no demo |
| [vibeu](entries/vibeu/index.md) | project | a private app: link marked private |
| [iris](entries/iris/index.md) | project | a browser extension; relations both ways with sonar |
| [forge](entries/forge/index.md) | project | a platform other entries graduate into (issues) |
| [export-feed-demo](entries/export-feed-demo/index.md) | idea | an idea extending a project, with acceptance items |
| [vibeu-modules-as-target](entries/vibeu-modules-as-target/index.md) | idea | an idea that borrows from one project for specbook itself |
| [moltbook](entries/moltbook/index.md) | external | an outside reference |

Frontmatter fields: `kind`, `slug`, `title`, `pitch`, `status`, `tags`, `links` (`label`, `url`, `kind`:
try / install / repo / docs / board, `private`), `relations` (`relation`, `to`), and for `project` the
`source: baton:<name>` whose summary, status and edges are synced, not written here.

## External entries from the user's input log (2026-12-29)

Seven `external` entries drawn from `quill:notes/inputs/input.md` (read-only source): multica, task-master,
deepseek-harness, openai-agents-sdk, claude-science, understand-anything, folo. Picked to show the range of the
user's own scores (`#s1`…`#s5`, now `rating.stars`), including a negative example. New fields: `score` (the user's own rating) and
`source` (where the entry came from). The body adds "对照自己的项目" / "我的评价" where the log has a remark.

Proposed boundary with intake (not decided): intake captures everything the user reads (raw, high volume,
enriched); specbook holds only what is worth keeping as an idea reference (curated, with relations to the
user's projects and a verdict). Flow: intake exports items through the export protocol; a scout resident (or
the user, with `specbook promote <intake item>`) turns the few worth keeping into `external` entries that keep
`source: intake:<item id>`. specbook never crawls GitHub / Product Hunt / Reddit itself.

## Presentation and filtering (2026-12-29)

Fields added to every entry: `area` (one coarse group: agent-infra, apps, research, reading, dev-tools),
`added` (date it entered specbook), `rating` `{stars 1-5, state: want | tried | using | dropped, note}` (the
user's own Douban-style mark; `#s1`…`#s5` map to stars). Visuals are derived, not stored: icon = GitHub owner
avatar when a repo link exists, else a letter on a gradient; cover = the GitHub social card for `external`
entries (own repos are private and give a generic logo), else a gradient seeded by the slug. A real site
screenshot (through sonar's browser or the QA screenshot of a live release) can replace the cover later.
The list: search, kind chips, area, minimum stars, state, sort (newest, my rating, name, most related),
cards or a compact list, and tag chips with counts for the current result.

## Tags replace area; judgments are a history (2026-12-29, user)

- `area` is gone: one tag namespace with Obsidian-style nesting (`agent/harness`). A filter on `agent` matches
  `agent/harness`. Reserved prefixes act as facets: `area/<x>` (exactly one per entry, the coarse group, shown
  as its own dropdown and hidden from the tag chips). More facets later only by adding a reserved prefix.
- 👍/👎 is gone: the user's judgment is `ratings: [{at, stars, state, note}]`, appended over time, never
  overwritten; the latest is the current rating, the page shows the history. Proposal approval becomes its own
  action. The "我的评价" body section is dropped (the rating note holds it). Two history rows (multica,
  task-master) are marked `sample: true`.

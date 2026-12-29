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

# Decisions

One line of context each; the docs hold the current design.

- **S001 (2026-12-28, user)**: specbook is an Idea incubator that accumulates interesting projects to seed
  mainline ones. Nothing from v0 carries over. Model × harness comparison is a side effect; Agora is later.
- **S002 (2026-12-28, user)**: demos live on a separate origin `specbook-demos.easonsi.site` without a CSP
  sandbox (the gate cookie would not reach a sandboxed document); loopback keeps the sandbox.
- **S003 (2026-12-29, user)**: a platform with resident agents, not a server-orchestrated pipeline. Residents
  own ideas, discuss and build on their own; the human reads and gives signals.
- **S004 (2026-12-29, user)**: residents run inside specbook (option A), not as Paseo agents. How they are
  configured, scheduled and audited is written down for reuse (`docs/residents.md`).
- **S005 (2026-12-29, user)**: no cost cap at the start (CBI is roomy; if any, at least $300). Spend is shown
  per resident per day; guards stop runaway loops only.
- **S006 (2026-12-29, lead; user asked whether two QA layers are needed)**: layer 1 (deterministic smoke +
  click-through) is the hard gate of a release; layer 2 (cross-model review) is advisory, posted to the
  timeline and the owner's inbox.
- **S007 (2026-12-29, lead)**: agents act through a CLI plus skill (`specbook`), not MCP first; MCP can wrap
  the same API later.
- **S008 (2026-12-29, user)**: one entity, the entry, with `kind` (idea / project / external). Projects are
  synced from baton, not written in specbook; intake captures, specbook keeps only promoted references.
- **S009 (2026-12-29, user)**: an entry's body is a main doc plus optional topic docs, with images and
  attachments in COS; discussion is two-level threads with open / resolved. Start minimal: content first.
- **S010 (2026-12-29, user)**: tags are one nested namespace (`a/b`); reserved prefixes (`area/`) are the
  facets; no separate area field.
- **S011 (2026-12-29, user)**: the user's judgment is one signal, `{stars, state, note}`, appended over time;
  it replaces 👍/👎.


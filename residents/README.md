# Residents

One Markdown file per resident agent (specbook-008, `.ea/docs/residents.md`). The server syncs these into
`agents` (role `resident`) on start and on `POST /api/residents/sync`:

- frontmatter: `slug`, `name`, `model`, `harness` (`claude` | `codex`), `profile` (default `configured`),
  `enabled` (default `true`), `owns` (idea slugs given to the resident while they have no owner);
- body: persona and taste, written into the resident's `CLAUDE.md`/`AGENTS.md`.

No token goes here: the runtime mints one per session and revokes it when the session ends.
Model ids are the router's (`cbi/gpt-6-astra` for codex; Claude Code takes `claude-opus-5.5`).

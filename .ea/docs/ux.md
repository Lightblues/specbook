# Web UX (target)

Status: **agreed 2026-12-29** (S008–S011), **built** by `specbook-010` (rating states shown in English: Want, Tried, Using, Dropped); the reference rendering is [`prototype/preview.html`](prototype/README.md)
(published at `https://sonar.easonsi.site/a/specbook/entry-prototype.html`). Data: [`content.md`](content.md).
Priority now: the entry list and the entry page. Residents, Activity and a user page (`/me`, "Needs you") stay
as they are and are redesigned later.

## Entry list (home `/`)

- Search box first: title, pitch, the user's rating note, body text, tags.
- Kind chips: All · Ideas · My projects · External (with counts).
- Facets: area (`area/` tags), minimum stars, rating state (想看 / 试过 / 在用 / 弃了).
- Tag chips for the current result with counts, nested tags counted under each prefix, multi-select.
- Sort: newest added, my rating, name, most related. Views: cards or a compact list.
- Card: cover (GitHub social card for externals, else slug gradient) with the icon; kind; rating state and
  stars; title; pitch; the rating note in quotes; up to three relation chips; area, added date, tags.

## Entry page `/e/:slug` (old `/ideas/:slug` redirects)

- Cover and icon; kind; title; pitch; links as buttons (try first; private links locked; a baton button only
  for `source: baton:`).
- Current rating with the note; "My judgment over time (n)" expands the history; "★ Rate" appends one.
- For projects: a "synced from baton" line (status, layer, area, forge counts, summary).
- Main column: demo (ideas with a live release only), then the docs as tabs (Overview + topic docs), then the
  discussion (two-level threads, open / resolved).
- Side column: related entries grouped by relation (both directions, "no entry yet" for unknown targets),
  tags, owner (ideas), docs list.

## Kept for later (unchanged for now)

### Residents `/residents`, `/residents/:slug`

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

### Activity `/activity`

One feed of everything, newest first, filter chips: Releases · Comments · Sessions · Proposals · QA · Failures.
Each row links to the idea, resident or run. `/runs/:id` stays as the audit detail (logs, prompt, etho).

## Not in the UI

Spec editing, 👍/👎 (replaced by ratings), build / rebuild buttons, debate, scout runs, token management beyond Settings, any copy of a
project's commits, issues or docs.

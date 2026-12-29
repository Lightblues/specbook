// Entries (specbook-010, content.md): kinds, nested tags with the `area/` facet, typed relations shown from
// both ends, the user's rating history, topic docs and discussion topics. The entry table is `ideas`; this
// module owns the SQL of everything specbook-010 added around it.
import type { Db } from "./db/index.ts";
import { addInboxEvent } from "./platform.ts";
import { findIdea, type Idea } from "./store.ts";
import { HttpError, SLUG_RE, UUID_RE } from "./util.ts";

type Q = Pick<Db, "query">;

export const KINDS = ["idea", "project", "external"] as const;
export type Kind = (typeof KINDS)[number];

export const RELATIONS = ["extends", "borrows", "revives", "similar", "spun_off", "uses", "inspired", "graduated_to"] as const;
export type Relation = (typeof RELATIONS)[number];

/** How a relation reads from its own end, and from the other end. */
export const RELATION_LABEL: Record<Relation, string> = {
  extends: "extends",
  borrows: "borrows",
  revives: "revives",
  similar: "similar to",
  spun_off: "spun off from",
  uses: "uses",
  inspired: "inspired",
  graduated_to: "graduated to",
};
export const RELATION_INVERSE: Record<Relation, string> = {
  extends: "extended by",
  borrows: "borrowed by",
  revives: "revived by",
  similar: "similar to",
  spun_off: "spun off",
  uses: "used by",
  inspired: "inspired by",
  graduated_to: "graduated from",
};

export const RATING_STATES = ["want", "tried", "using", "dropped"] as const;
export type RatingState = (typeof RATING_STATES)[number];

export const LINK_KINDS = ["try", "install", "repo", "docs", "board"] as const;

// ---------- tags ----------

/** One tag segment: lowercase letters (any script), digits, `.`, `_`, `-`; starts with a letter or digit. */
const SEG = "[\\p{Ll}\\p{Lo}\\p{N}][\\p{Ll}\\p{Lo}\\p{N}._-]*";
export const TAG_RE = new RegExp(`^${SEG}(?:/${SEG})*$`, "u");
export const AREA_PREFIX = "area/";

/** Trims and lowercases, drops duplicates, validates `seg(/seg)*`. Throws 400 on a malformed tag. */
export function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.every((t) => typeof t === "string")) throw new HttpError(400, "tags must be an array of strings");
  const out: string[] = [];
  for (const t of raw as string[]) {
    const tag = t.trim().toLowerCase().replace(/\s+/g, "-");
    if (!tag) continue;
    if (tag.length > 80 || !TAG_RE.test(tag)) throw new HttpError(400, `bad tag "${t}": use segments of lowercase letters, digits, . _ - joined by / (e.g. agent/harness)`);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > 30) throw new HttpError(400, "at most 30 tags");
  return out;
}

export const DEFAULT_AREA = "area/unsorted";

/**
 * Exactly one `area/<x>` tag per entry: two are refused (400), none gets `area/unsorted` so older clients
 * (running residents, the scout) keep working and the entry shows up under "unsorted" to be sorted later.
 */
export function withArea(tags: string[]): string[] {
  const areas = tags.filter((t) => t === "area" || t.startsWith(AREA_PREFIX));
  if (areas.length > 1) throw new HttpError(400, `an entry has exactly one area tag (area/<x>); got ${areas.join(", ")}`);
  if (areas.length === 1 && areas[0].split("/").length !== 2) throw new HttpError(400, `the area tag is one level: area/<x> (got ${areas[0]})`);
  return areas.length ? tags : [DEFAULT_AREA, ...tags];
}

export function areaOf(tags: string[]): string | null {
  const a = tags.find((t) => t.startsWith(AREA_PREFIX));
  return a ? a.slice(AREA_PREFIX.length) : null;
}

/** Nested matching: the filter `agent` matches `agent` and every `agent/…`. */
export function tagMatches(tags: string[], filter: string): boolean {
  const f = filter.toLowerCase();
  return tags.some((t) => t === f || t.startsWith(`${f}/`));
}

/** Counts per tag and per prefix (`a/b/c` counts for `a`, `a/b`, `a/b/c`), each entry once per key. */
export function tagCounts(entries: { tags: string[] }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entries) {
    const keys = new Set<string>();
    for (const t of e.tags) {
      const parts = t.split("/");
      for (let i = 1; i <= parts.length; i++) keys.add(parts.slice(0, i).join("/"));
    }
    for (const k of keys) out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/** SQL for "has a tag matching $n" (nested). */
export function tagSql(n: number): string {
  return `EXISTS (SELECT 1 FROM unnest(i.tags) t WHERE t = $${n} OR left(t, length($${n}) + 1) = $${n} || '/')`;
}

// ---------- links ----------

export interface Link {
  label: string;
  url: string;
  kind: (typeof LINK_KINDS)[number];
  private?: boolean;
}

export function normalizeLinks(raw: unknown): Link[] {
  if (!Array.isArray(raw)) throw new HttpError(400, "links must be an array of {label, url, kind, private?}");
  if (raw.length > 20) throw new HttpError(400, "at most 20 links");
  return raw.map((l, i) => {
    if (!l || typeof l !== "object") throw new HttpError(400, `links[${i}] must be an object`);
    const { label, url, kind, private: priv } = l as Record<string, unknown>;
    if (typeof label !== "string" || !label.trim() || label.length > 60) throw new HttpError(400, `links[${i}].label must be a short string`);
    if (typeof url !== "string" || !/^https?:\/\//i.test(url) || url.length > 2000) throw new HttpError(400, `links[${i}].url must be an http(s) URL`);
    if (!LINK_KINDS.includes(kind as never)) throw new HttpError(400, `links[${i}].kind must be one of ${LINK_KINDS.join(", ")}`);
    if (priv !== undefined && typeof priv !== "boolean") throw new HttpError(400, `links[${i}].private must be a boolean`);
    return { label: label.trim(), url, kind: kind as Link["kind"], ...(priv ? { private: true } : {}) };
  });
}

// ---------- ratings ----------

export interface Rating {
  id: string;
  idea_id: string;
  at: string;
  stars: number | null;
  state: RatingState | null;
  note: string;
  sample: boolean;
  created_at: string;
}

/** Appends a rating (human only; the route enforces that). The newest `at` is the current one. */
export async function addRating(q: Q, idea: Pick<Idea, "id" | "title" | "owner_agent_id">, input: { stars?: number | null; state?: RatingState | null; note?: string; at?: string | null; sample?: boolean }) {
  const stars = input.stars ?? null;
  const state = input.state ?? null;
  if (stars !== null && (!Number.isInteger(stars) || stars < 1 || stars > 5)) throw new HttpError(400, "stars must be an integer 1-5");
  if (state !== null && !RATING_STATES.includes(state)) throw new HttpError(400, `state must be one of ${RATING_STATES.join(", ")}`);
  if (stars === null && state === null) throw new HttpError(400, "a rating needs stars or a state");
  const note = (input.note ?? "").trim();
  if (note.length > 1000) throw new HttpError(400, "note is longer than 1000 characters");
  const { rows } = await q.query<Rating>(
    `INSERT INTO ratings (idea_id, at, stars, state, note, sample) VALUES ($1, coalesce($2::timestamptz, now()), $3, $4, $5, $6) RETURNING *`,
    [idea.id, input.at ?? null, stars, state, note, input.sample ?? false],
  );
  await q.query(`UPDATE ideas SET updated_at = now() WHERE id = $1`, [idea.id]);
  if (idea.owner_agent_id && !input.sample)
    await addInboxEvent(q, {
      agent_id: idea.owner_agent_id,
      idea_id: idea.id,
      kind: "rating",
      ref: rows[0].id,
      actor: "human",
      summary: `Rated "${idea.title}": ${[stars ? `${stars}/5` : null, state, note || null].filter(Boolean).join(" · ")}`,
    });
  return rows[0];
}

export async function listRatings(q: Q, ideaId: string): Promise<Rating[]> {
  const { rows } = await q.query<Rating>(`SELECT * FROM ratings WHERE idea_id = $1 ORDER BY at DESC, created_at DESC, id DESC`, [ideaId]);
  return rows;
}

/** SQL for the current rating of `i` as a json object (or null). */
export const CURRENT_RATING_SQL = `(SELECT json_build_object('stars', r.stars, 'state', r.state, 'note', r.note, 'at', r.at, 'sample', r.sample)
  FROM ratings r WHERE r.idea_id = i.id ORDER BY r.at DESC, r.created_at DESC, r.id DESC LIMIT 1)`;

// ---------- relations ----------

export interface RelationInput {
  relation: Relation;
  to: string;
  note?: string;
}

export function normalizeRelations(raw: unknown): RelationInput[] {
  if (!Array.isArray(raw)) throw new HttpError(400, "relations must be an array of {relation, to}");
  return raw.map((r, i) => {
    const { relation, to, note } = (r ?? {}) as Record<string, unknown>;
    if (!RELATIONS.includes(relation as never)) throw new HttpError(400, `relations[${i}].relation must be one of ${RELATIONS.join(", ")}`);
    if (typeof to !== "string" || !SLUG_RE.test(to)) throw new HttpError(400, `relations[${i}].to must be an entry slug`);
    if (note !== undefined && typeof note !== "string") throw new HttpError(400, `relations[${i}].note must be a string`);
    return { relation: relation as Relation, to, note: (note as string | undefined) ?? "" };
  });
}

export async function addRelation(q: Q, idea: Pick<Idea, "id" | "slug">, r: RelationInput, origin: "human" | "agent" | "baton" = "human") {
  if (r.to === idea.slug) throw new HttpError(400, "an entry cannot relate to itself");
  const { rows } = await q.query(
    `INSERT INTO entry_relations (idea_id, relation, to_slug, origin, note) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (idea_id, relation, to_slug) DO UPDATE SET note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE entry_relations.note END
     RETURNING *`,
    [idea.id, r.relation, r.to, origin, r.note ?? ""],
  );
  return rows[0];
}

export async function removeRelation(q: Q, ideaId: string, relation: string, to: string): Promise<boolean> {
  const r = await q.query(`DELETE FROM entry_relations WHERE idea_id = $1 AND relation = $2 AND to_slug = $3`, [ideaId, relation, to]);
  return (r.rowCount ?? 0) > 0;
}

export interface RelatedEntry {
  relation: Relation;
  /** how it reads on this entry's page */
  label: string;
  direction: "out" | "in";
  slug: string;
  /** null when there is no entry with that slug yet */
  title: string | null;
  kind: Kind | null;
  pitch: string | null;
  origin: string;
  note: string;
}

/**
 * Both directions: this entry's own relations, and every other entry's relations to it (under the inverse
 * label). A target that is a former slug of an entry resolves to that entry. `similar` read from both ends
 * collapses to one row.
 */
export async function relatedOf(q: Q, idea: Pick<Idea, "id" | "slug"> & { former_slugs?: string[] }): Promise<RelatedEntry[]> {
  const names = [idea.slug, ...(idea.former_slugs ?? [])];
  const [out, inn] = await Promise.all([
    q.query<{ relation: Relation; to_slug: string; origin: string; note: string; slug: string | null; title: string | null; kind: Kind | null; pitch: string | null }>(
      `SELECT r.relation, r.to_slug, r.origin, r.note, t.slug, t.title, t.kind, t.pitch
       FROM entry_relations r
       LEFT JOIN LATERAL (SELECT slug, title, kind, pitch FROM ideas WHERE slug = r.to_slug OR r.to_slug = ANY(former_slugs)
                          ORDER BY (slug = r.to_slug) DESC LIMIT 1) t ON true
       WHERE r.idea_id = $1 ORDER BY r.created_at, r.id`,
      [idea.id],
    ),
    q.query<{ relation: Relation; origin: string; note: string; slug: string; title: string; kind: Kind; pitch: string }>(
      `SELECT r.relation, r.origin, r.note, i.slug, i.title, i.kind, i.pitch
       FROM entry_relations r JOIN ideas i ON i.id = r.idea_id
       WHERE r.to_slug = ANY($1) AND r.idea_id <> $2 AND NOT i.hidden ORDER BY r.created_at, r.id`,
      [names, idea.id],
    ),
  ]);
  const rows: RelatedEntry[] = out.rows.map((r) => ({
    relation: r.relation,
    label: RELATION_LABEL[r.relation],
    direction: "out",
    slug: r.slug ?? r.to_slug,
    title: r.title,
    kind: r.kind,
    pitch: r.pitch,
    origin: r.origin,
    note: r.note,
  }));
  for (const r of inn.rows) {
    if (r.relation === "similar" && rows.some((x) => x.relation === "similar" && x.slug === r.slug)) continue;
    if (rows.some((x) => x.direction === "in" && x.relation === r.relation && x.slug === r.slug)) continue;
    rows.push({ relation: r.relation, label: RELATION_INVERSE[r.relation], direction: "in", slug: r.slug, title: r.title, kind: r.kind, pitch: r.pitch, origin: r.origin, note: r.note });
  }
  return rows;
}

/** Relation counts (both directions) per entry id, for "most related" and the cards. */
export async function relationCounts(q: Q): Promise<Map<string, number>> {
  const { rows } = await q.query<{ id: string; n: number }>(
    `WITH edges AS (
       SELECT r.idea_id AS a, t.id AS b FROM entry_relations r
       LEFT JOIN LATERAL (SELECT id FROM ideas WHERE slug = r.to_slug OR r.to_slug = ANY(former_slugs) LIMIT 1) t ON true
     )
     SELECT id, count(*)::int AS n FROM (SELECT a AS id FROM edges UNION ALL SELECT b FROM edges WHERE b IS NOT NULL) x GROUP BY id`,
  );
  return new Map(rows.map((r) => [r.id, r.n]));
}

/** Every entry's relations as card chips (both directions), by entry id. One query: the table is small. */
export async function relationPreviews(q: Q): Promise<Map<string, { label: string; slug: string; title: string | null }[]>> {
  const { rows } = await q.query<{ a: string; a_slug: string; a_title: string; relation: Relation; to_slug: string; b: string | null; b_slug: string | null; b_title: string | null }>(
    `SELECT r.idea_id AS a, i.slug AS a_slug, i.title AS a_title, r.relation, r.to_slug, t.id AS b, t.slug AS b_slug, t.title AS b_title
     FROM entry_relations r JOIN ideas i ON i.id = r.idea_id
     LEFT JOIN LATERAL (SELECT id, slug, title FROM ideas WHERE slug = r.to_slug OR r.to_slug = ANY(former_slugs)
                        ORDER BY (slug = r.to_slug) DESC LIMIT 1) t ON true
     ORDER BY r.origin = 'baton', r.created_at, r.id`,
  );
  const out = new Map<string, { label: string; slug: string; title: string | null }[]>();
  const add = (id: string, v: { label: string; slug: string; title: string | null }) => {
    const list = out.get(id) ?? [];
    if (!list.some((x) => x.slug === v.slug)) list.push(v);
    out.set(id, list);
  };
  for (const r of rows) add(r.a, { label: RELATION_LABEL[r.relation], slug: r.b_slug ?? r.to_slug, title: r.b_title });
  for (const r of rows) if (r.b && r.b !== r.a) add(r.b, { label: RELATION_INVERSE[r.relation], slug: r.a_slug, title: r.a_title });
  return out;
}

// ---------- docs ----------

export const DOC_PATH_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;

export interface DocSummary {
  path: string;
  title: string;
  length: number;
  updated_at: string;
}

/** The docs of an entry: `index` (the main doc, ideas.spec_md) first, then the topic docs. */
export async function listDocs(q: Q, idea: Pick<Idea, "id" | "spec_md" | "updated_at">): Promise<DocSummary[]> {
  const { rows } = await q.query<DocSummary>(
    `SELECT path, title, length(body_md)::int AS length, updated_at FROM entry_docs WHERE idea_id = $1 ORDER BY position, path`,
    [idea.id],
  );
  return [{ path: "index", title: "Overview", length: idea.spec_md.length, updated_at: idea.updated_at }, ...rows];
}

export async function getDoc(q: Q, idea: Pick<Idea, "id" | "slug" | "spec_md" | "updated_at">, path: string) {
  if (path === "index") return { path, title: "Overview", body_md: idea.spec_md, updated_at: idea.updated_at };
  const { rows } = await q.query<{ path: string; title: string; body_md: string; updated_at: string }>(
    `SELECT path, title, body_md, updated_at FROM entry_docs WHERE idea_id = $1 AND path = $2`,
    [idea.id, path],
  );
  if (!rows[0]) throw new HttpError(404, `no doc ${path} on ${idea.slug}`);
  return rows[0];
}

/**
 * Writes one doc and records the revision. `index` is the main doc (ideas.spec_md, which builds and releases
 * read). Run inside the caller's transaction when it has one.
 */
export async function putDoc(
  q: Q,
  idea: Pick<Idea, "id">,
  path: string,
  input: { body_md: string; title?: string; note: string; author_type: "human" | "agent"; agent_id?: string | null },
) {
  if (path !== "index" && !DOC_PATH_RE.test(path)) throw new HttpError(400, "doc path must be lowercase letters, digits and '-' (or index)");
  if (path === "index") await q.query(`UPDATE ideas SET spec_md = $2, updated_at = now() WHERE id = $1`, [idea.id, input.body_md]);
  else {
    await q.query(
      `INSERT INTO entry_docs (idea_id, path, title, body_md, position)
       VALUES ($1, $2, $3, $4, (SELECT coalesce(max(position), 0) + 1 FROM entry_docs WHERE idea_id = $1))
       ON CONFLICT (idea_id, path) DO UPDATE SET body_md = EXCLUDED.body_md,
         title = CASE WHEN $5 THEN EXCLUDED.title ELSE entry_docs.title END, updated_at = now()`,
      [idea.id, path, input.title ?? path, input.body_md, input.title !== undefined],
    );
    await q.query(`UPDATE ideas SET updated_at = now() WHERE id = $1`, [idea.id]);
  }
  const { rows } = await q.query<{ id: string; created_at: string }>(
    `INSERT INTO spec_revisions (idea_id, author_type, agent_id, body_md, note, doc_path) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
    [idea.id, input.author_type, input.agent_id ?? null, input.body_md, input.note, path],
  );
  return { ...rows[0], path };
}

// ---------- discussion topics ----------

/** Resolves or reopens a topic (a top-level comment). */
export async function setTopicState(q: Q, ideaId: string, commentId: string, state: "open" | "resolved", resolution: string | null) {
  if (!UUID_RE.test(commentId)) throw new HttpError(404, `comment not found: ${commentId}`);
  const { rows } = await q.query(
    `UPDATE comments SET topic_state = $3, resolution = $4, resolved_at = CASE WHEN $3 = 'resolved' THEN now() ELSE NULL END
     WHERE id = $1 AND idea_id = $2 AND parent_id IS NULL RETURNING *`,
    [commentId, ideaId, state, state === "resolved" ? resolution?.trim() || null : null],
  );
  if (!rows[0]) throw new HttpError(404, "no such topic on this entry (replies cannot be resolved)");
  return rows[0];
}

// ---------- proposals ----------

/** Approving a resident's proposal (its own action since ratings replaced 👍): captured, owned by the proposer. */
export async function approveProposal(db: Db, idOrSlug: string, note = "") {
  const idea = await findIdea(db, idOrSlug);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<Idea>(`SELECT * FROM ideas WHERE id = $1 FOR UPDATE`, [idea.id]);
    const cur = rows[0];
    if (cur.status !== "proposed") throw new HttpError(409, `only a proposal can be approved (status ${cur.status})`);
    const up = await client.query<Idea>(
      `UPDATE ideas SET status = 'captured', owner_agent_id = coalesce(owner_agent_id, proposed_by_agent_id), updated_at = now() WHERE id = $1 RETURNING *`,
      [cur.id],
    );
    if (cur.proposed_by_agent_id)
      await addInboxEvent(client, {
        agent_id: cur.proposed_by_agent_id,
        idea_id: cur.id,
        kind: "proposal_approved",
        actor: "human",
        summary: `Your proposal "${cur.title}" was approved; you own it now.${note.trim() ? ` ${note.trim().slice(0, 300)}` : ""}`,
      });
    await client.query("COMMIT");
    return up.rows[0];
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// ---------- listing ----------

export const SORTS = ["added", "stars", "name", "related", "updated"] as const;

export interface EntryFilter {
  q?: string;
  kind?: Kind;
  /** every tag must match (nested) */
  tags?: string[];
  area?: string;
  minStars?: number;
  state?: RatingState;
  status?: string;
  /** include entries hidden from the list (out-of-scope baton projects) */
  hidden?: boolean;
  sort?: (typeof SORTS)[number];
  limit?: number;
}

export interface EntryRow extends Idea {
  rating: { stars: number | null; state: RatingState | null; note: string; at: string; sample: boolean } | null;
  related: number;
  comment_count: number;
  build_count: number;
  owner_slug: string | null;
  live_preview_url: string | null;
  /** up to three relations for the card (own first, then inverse) */
  rel: { label: string; slug: string; title: string | null }[];
}

/**
 * Entries with their current rating and counts. Search covers title, pitch, summary, the current rating's
 * note, the main doc, topic docs and tags.
 */
export async function listEntries(db: Db, f: EntryFilter): Promise<EntryRow[]> {
  const where: string[] = [];
  const args: unknown[] = [];
  const push = (v: unknown) => {
    args.push(v);
    return args.length;
  };
  if (!f.hidden) where.push("NOT i.hidden");
  if (f.kind) where.push(`i.kind = $${push(f.kind)}`);
  if (f.status) where.push(`i.status = $${push(f.status)}`);
  for (const t of f.tags ?? []) where.push(tagSql(push(t.toLowerCase())));
  if (f.area) where.push(`$${push(`${AREA_PREFIX}${f.area.toLowerCase()}`)} = ANY(i.tags)`);
  if (f.q) {
    const n = push(`%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where.push(`(i.title ILIKE $${n} OR i.pitch ILIKE $${n} OR i.summary ILIKE $${n} OR i.spec_md ILIKE $${n} OR i.slug ILIKE $${n}
      OR array_to_string(i.tags, ' ') ILIKE $${n}
      OR EXISTS (SELECT 1 FROM entry_docs d WHERE d.idea_id = i.id AND (d.body_md ILIKE $${n} OR d.title ILIKE $${n}))
      OR (${CURRENT_RATING_SQL})->>'note' ILIKE $${n})`);
  }
  if (f.minStars) where.push(`coalesce(((${CURRENT_RATING_SQL})->>'stars')::int, 0) >= $${push(f.minStars)}`);
  if (f.state) where.push(`(${CURRENT_RATING_SQL})->>'state' = $${push(f.state)}`);
  const limit = push(Math.min(Math.max(f.limit ?? 500, 1), 1000));
  const { rows } = await db.query<EntryRow>(
    `SELECT i.*, ${CURRENT_RATING_SQL} AS rating,
       (SELECT count(*)::int FROM comments c WHERE c.idea_id = i.id) AS comment_count,
       (SELECT count(*)::int FROM builds b WHERE b.idea_id = i.id) AS build_count,
       (SELECT a.slug FROM agents a WHERE a.id = i.owner_agent_id) AS owner_slug,
       (SELECT b.preview_url FROM builds b WHERE b.idea_id = i.id AND b.status = 'live' AND b.preview_url IS NOT NULL
        ORDER BY b.created_at DESC LIMIT 1) AS live_preview_url
     FROM ideas i
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY i.added DESC, i.created_at DESC
     LIMIT $${limit}`,
    args,
  );
  const counts = await relationCounts(db);
  const previews = await relationPreviews(db);
  for (const r of rows) {
    r.related = counts.get(r.id) ?? 0;
    r.rel = (previews.get(r.id) ?? []).slice(0, 3);
  }
  return sortEntries(rows, f.sort ?? "added");
}

export function sortEntries<T extends { title: string; slug: string; added: string | Date; updated_at: string | Date; related: number; rating: { stars: number | null } | null }>(
  rows: T[],
  sort: (typeof SORTS)[number],
): T[] {
  const time = (v: string | Date) => new Date(v).getTime();
  const by: Record<(typeof SORTS)[number], (a: T, b: T) => number> = {
    added: (a, b) => time(b.added) - time(a.added),
    stars: (a, b) => (b.rating?.stars ?? 0) - (a.rating?.stars ?? 0),
    name: (a, b) => a.title.localeCompare(b.title),
    related: (a, b) => b.related - a.related,
    updated: (a, b) => time(b.updated_at) - time(a.updated_at),
  };
  return [...rows].sort((a, b) => by[sort](a, b) || a.slug.localeCompare(b.slug));
}

/** Everything the entry page and `specbook show` need beyond the idea timeline. */
export async function entryExtras(db: Db, idea: Idea & { former_slugs?: string[] }) {
  const [docs, related, ratings, assets] = await Promise.all([
    listDocs(db, idea),
    relatedOf(db, idea),
    listRatings(db, idea.id),
    db.query(`SELECT id, name, content_type, bytes, uploaded_by, created_at FROM entry_assets WHERE idea_id = $1 ORDER BY created_at`, [idea.id]),
  ]);
  return { docs, related, ratings, rating: ratings[0] ?? null, assets: assets.rows };
}

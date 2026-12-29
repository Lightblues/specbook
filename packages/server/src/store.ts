// Data access for the six tables. Route handlers validate input; this module owns the SQL.
import type { Db } from "./db/index.ts";
import { HttpError, SLUG_RE, slugify, UUID_RE } from "./util.ts";

export const IDEA_STATUSES = ["proposed", "captured", "debating", "shortlisted", "building", "live", "graduated", "archived"] as const;
export const SOURCE_KINDS = ["human", "github", "ph", "yc", "reddit", "intake", "web"] as const;
export const ROLES = ["scout", "critic", "architect", "builder", "qa", "resident"] as const;
export const HARNESSES = ["claude", "codex", "antigravity", "grok", "script"] as const;
export const PROFILES = ["vanilla", "configured"] as const;

export type IdeaStatus = (typeof IDEA_STATUSES)[number];

export interface Idea {
  id: string;
  slug: string;
  title: string;
  summary: string;
  source_url: string | null;
  source_kind: string;
  spec_md: string;
  status: IdeaStatus;
  score: number;
  tags: string[];
  owner_agent_id: string | null;
  proposed_by_agent_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface Agent {
  id: string;
  slug: string;
  name: string;
  role: (typeof ROLES)[number];
  system_prompt: string;
  memory_md: string;
  model: string;
  harness: string;
  profile: string;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface Comment {
  id: string;
  idea_id: string;
  author_type: "human" | "agent";
  agent_id: string | null;
  parent_id: string | null;
  body_md: string;
  round: number;
  created_at: string;
}

// ---------- ideas ----------

export async function listIdeas(db: Db, f: { status?: string; source_kind?: string; q?: string; limit?: number }) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.status) {
    args.push(f.status);
    where.push(`i.status = $${args.length}`);
  }
  if (f.source_kind) {
    args.push(f.source_kind);
    where.push(`i.source_kind = $${args.length}`);
  }
  if (f.q) {
    args.push(`%${f.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    const n = args.length;
    where.push(`(i.title ILIKE $${n} OR i.summary ILIKE $${n} OR i.spec_md ILIKE $${n} OR array_to_string(i.tags, ' ') ILIKE $${n})`);
  }
  args.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const { rows } = await db.query(
    `SELECT i.*,
       (SELECT count(*)::int FROM comments c WHERE c.idea_id = i.id) AS comment_count,
       (SELECT count(*)::int FROM builds b WHERE b.idea_id = i.id) AS build_count
     FROM ideas i
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY i.updated_at DESC
     LIMIT $${args.length}`,
    args,
  );
  return rows as (Idea & { comment_count: number; build_count: number })[];
}

export async function findIdea(db: Db, idOrSlug: string): Promise<Idea> {
  const byId = UUID_RE.test(idOrSlug);
  const { rows } = await db.query<Idea>(`SELECT * FROM ideas WHERE ${byId ? "id = $1" : "slug = $1"}`, [idOrSlug]);
  if (!rows[0]) throw new HttpError(404, `idea not found: ${idOrSlug}`);
  return rows[0];
}

async function uniqueSlug(db: Db, title: string): Promise<string> {
  const base = slugify(title);
  const { rows } = await db.query<{ slug: string }>(`SELECT slug FROM ideas WHERE slug = $1 OR slug LIKE $2`, [base, `${base}-%`]);
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export interface NewIdea {
  title: string;
  /** Explicit slug (SLUG_RE); 409 when taken. Default: from the title. */
  slug?: string;
  summary?: string;
  source_url?: string | null;
  source_kind?: string;
  spec_md?: string;
  status?: IdeaStatus;
  tags?: string[];
}

export async function createIdea(db: Db, input: NewIdea): Promise<Idea> {
  if (input.source_url) {
    const dup = await db.query<{ slug: string }>(`SELECT slug FROM ideas WHERE source_url = $1`, [input.source_url]);
    if (dup.rows[0]) throw new HttpError(409, `an idea with this source_url already exists: ${dup.rows[0].slug}`);
  }
  let slug: string;
  if (input.slug) {
    if (!SLUG_RE.test(input.slug)) throw new HttpError(400, "slug must be lowercase letters, digits and '-', 2-60 chars");
    const taken = await db.query(`SELECT 1 FROM ideas WHERE slug = $1`, [input.slug]);
    if (taken.rows[0]) throw new HttpError(409, `slug already taken: ${input.slug}`);
    slug = input.slug;
  } else slug = await uniqueSlug(db, input.title);
  const { rows } = await db.query<Idea>(
    `INSERT INTO ideas (slug, title, summary, source_url, source_kind, spec_md, status, tags)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [
      slug,
      input.title,
      input.summary ?? "",
      input.source_url || null,
      input.source_kind ?? "human",
      input.spec_md ?? "",
      input.status ?? "captured",
      input.tags ?? [],
    ],
  );
  return rows[0];
}

export async function updateIdea(db: Db, idOrSlug: string, patch: Partial<NewIdea>): Promise<Idea> {
  const idea = await findIdea(db, idOrSlug);
  const sets: string[] = [];
  const args: unknown[] = [];
  if (patch.slug !== undefined && patch.slug !== idea.slug) {
    // Demo paths, run dirs and resident workspaces are keyed by slug: rename only an idea nothing points at yet.
    if (!SLUG_RE.test(patch.slug)) throw new HttpError(400, "slug must be lowercase letters, digits and '-', 2-60 chars");
    const refs = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM builds WHERE idea_id = $1`, [idea.id]);
    if (idea.owner_agent_id || refs.rows[0].n > 0) throw new HttpError(409, "slug can only change while the idea has no owner and no builds");
    const taken = await db.query(`SELECT 1 FROM ideas WHERE slug = $1`, [patch.slug]);
    if (taken.rows[0]) throw new HttpError(409, `slug already taken: ${patch.slug}`);
    args.push(patch.slug);
    sets.push(`slug = $${args.length}`);
  }
  for (const key of ["title", "summary", "source_url", "source_kind", "spec_md", "status", "tags"] as const) {
    if (patch[key] === undefined) continue;
    args.push(key === "source_url" ? patch[key] || null : patch[key]);
    sets.push(`${key} = $${args.length}`);
  }
  if (!sets.length) return idea;
  args.push(idea.id);
  const { rows } = await db.query<Idea>(
    `UPDATE ideas SET ${sets.join(", ")}, updated_at = now() WHERE id = $${args.length} RETURNING *`,
    args,
  );
  return rows[0];
}

async function touchIdea(db: Db, ideaId: string) {
  await db.query(`UPDATE ideas SET updated_at = now() WHERE id = $1`, [ideaId]);
}

export async function ideaDetail(db: Db, idOrSlug: string) {
  const idea = await findIdea(db, idOrSlug);
  const [comments, feedback, builds, runs] = await Promise.all([
    db.query(
      `SELECT c.*, a.slug AS agent_slug, a.name AS agent_name, a.role AS agent_role
       FROM comments c LEFT JOIN agents a ON a.id = c.agent_id
       WHERE c.idea_id = $1 ORDER BY c.created_at, c.id`,
      [idea.id],
    ),
    db.query(
      `SELECT count(*) FILTER (WHERE vote = 1)::int AS up,
              count(*) FILTER (WHERE vote = -1)::int AS down,
              coalesce(json_agg(json_build_object('id', id, 'vote', vote, 'reason', reason, 'build_id', build_id, 'created_at', created_at)
                ORDER BY created_at DESC) FILTER (WHERE reason <> ''), '[]') AS recent
       FROM feedback WHERE idea_id = $1`,
      [idea.id],
    ),
    db.query(`SELECT * FROM builds WHERE idea_id = $1 ORDER BY created_at DESC`, [idea.id]),
    db.query(`SELECT * FROM runs WHERE idea_id = $1 ORDER BY started_at DESC LIMIT 50`, [idea.id]),
  ]);
  const fb = feedback.rows[0] as { up: number; down: number; recent: unknown[] };
  return {
    ...idea,
    comments: comments.rows,
    feedback: { up: fb.up, down: fb.down, recent: fb.recent.slice(0, 20) },
    builds: builds.rows,
    runs: runs.rows,
    round: await roundState(db, idea.id),
  };
}

// ---------- agents ----------

export async function listAgents(db: Db): Promise<Agent[]> {
  const { rows } = await db.query<Agent>(
    `SELECT * FROM agents ORDER BY array_position(ARRAY['scout','critic','architect','builder','qa','resident'], role), slug`,
  );
  return rows;
}

export async function findAgent(db: Db, idOrSlug: string): Promise<Agent> {
  const byId = UUID_RE.test(idOrSlug);
  const { rows } = await db.query<Agent>(`SELECT * FROM agents WHERE ${byId ? "id = $1" : "slug = $1"}`, [idOrSlug]);
  if (!rows[0]) throw new HttpError(404, `agent not found: ${idOrSlug}`);
  return rows[0];
}

export type AgentInput = Partial<Omit<Agent, "id" | "created_at" | "updated_at">>;

export async function createAgent(db: Db, input: AgentInput & { name: string; role: Agent["role"] }): Promise<Agent> {
  const slug = input.slug ? slugify(input.slug) : slugify(input.name);
  const dup = await db.query(`SELECT 1 FROM agents WHERE slug = $1`, [slug]);
  if (dup.rows[0]) throw new HttpError(409, `agent slug already exists: ${slug}`);
  const { rows } = await db.query<Agent>(
    `INSERT INTO agents (slug, name, role, system_prompt, memory_md, model, harness, profile, enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [
      slug,
      input.name,
      input.role,
      input.system_prompt ?? "",
      input.memory_md ?? "",
      input.model ?? "",
      input.harness ?? "script",
      input.profile ?? "vanilla",
      input.enabled ?? true,
    ],
  );
  return rows[0];
}

export async function updateAgent(db: Db, idOrSlug: string, patch: AgentInput): Promise<Agent> {
  const agent = await findAgent(db, idOrSlug);
  const sets: string[] = [];
  const args: unknown[] = [];
  for (const key of ["name", "role", "system_prompt", "memory_md", "model", "harness", "profile", "enabled"] as const) {
    if (patch[key] === undefined) continue;
    args.push(patch[key]);
    sets.push(`${key} = $${args.length}`);
  }
  if (!sets.length) return agent;
  args.push(agent.id);
  const { rows } = await db.query<Agent>(
    `UPDATE agents SET ${sets.join(", ")}, updated_at = now() WHERE id = $${args.length} RETURNING *`,
    args,
  );
  return rows[0];
}

// ---------- comments & rounds ----------

/**
 * Round tracking. A human comment opens a new round. Agents reply inside the current round while
 * it has no agent comment yet; each further autonomous debate pass opens the next round. The number
 * of rounds holding agent comments since the last human comment is capped (default 2).
 */
export interface RoundState {
  current: number;
  last_human_round: number;
  current_has_agent: boolean;
  agent_rounds_since_human: number;
}

export async function roundState(db: Db, ideaId: string): Promise<RoundState> {
  const { rows } = await db.query<{ current: number; last_human: number; agent_rounds: number[] }>(
    `SELECT coalesce(max(round), 0)::int AS current,
            coalesce(max(round) FILTER (WHERE author_type = 'human'), 0)::int AS last_human,
            coalesce(array_agg(DISTINCT round) FILTER (WHERE author_type = 'agent'), '{}') AS agent_rounds
     FROM comments WHERE idea_id = $1`,
    [ideaId],
  );
  const r = rows[0];
  const agentRounds = r.agent_rounds.map(Number);
  return {
    current: r.current,
    last_human_round: r.last_human,
    current_has_agent: agentRounds.includes(r.current),
    agent_rounds_since_human: agentRounds.filter((n) => n >= Math.max(r.last_human, 1)).length,
  };
}

/** The round an autonomous debate pass would write into, or null when the cap is reached. */
export function nextDebateRound(state: RoundState, maxRounds: number): number | null {
  if (state.agent_rounds_since_human >= maxRounds) return null;
  if (state.current === 0) return 1;
  return state.current_has_agent ? state.current + 1 : state.current;
}

export async function addComment(
  db: Db,
  idea: Idea,
  input: { author_type: "human" | "agent"; agent_id?: string | null; parent_id?: string | null; body_md: string; round?: number },
): Promise<Comment> {
  if (input.parent_id) {
    const p = await db.query(`SELECT 1 FROM comments WHERE id = $1 AND idea_id = $2`, [input.parent_id, idea.id]);
    if (!p.rows[0]) throw new HttpError(400, "parent_id does not belong to this idea");
  }
  let agentId: string | null = null;
  if (input.author_type === "agent") {
    if (!input.agent_id) throw new HttpError(400, "agent comments need agent_id");
    agentId = (await findAgent(db, input.agent_id)).id;
  }
  const state = await roundState(db, idea.id);
  const round = input.round ?? (input.author_type === "human" ? state.current + 1 : Math.max(state.current, 1));
  const { rows } = await db.query<Comment>(
    `INSERT INTO comments (idea_id, author_type, agent_id, parent_id, body_md, round)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [idea.id, input.author_type, agentId, input.parent_id ?? null, input.body_md, round],
  );
  await touchIdea(db, idea.id);
  return rows[0];
}

// ---------- feedback ----------

export async function addFeedback(db: Db, idea: Idea, input: { vote: 1 | -1; reason?: string; build_id?: string | null }) {
  if (input.build_id) {
    const b = await db.query(`SELECT 1 FROM builds WHERE id = $1 AND idea_id = $2`, [input.build_id, idea.id]);
    if (!b.rows[0]) throw new HttpError(400, "build_id does not belong to this idea");
  }
  const { rows } = await db.query(
    `INSERT INTO feedback (idea_id, build_id, vote, reason) VALUES ($1,$2,$3,$4) RETURNING *`,
    [idea.id, input.build_id ?? null, input.vote, input.reason ?? ""],
  );
  const score = await db.query<{ score: number }>(
    `UPDATE ideas SET score = (SELECT coalesce(sum(vote), 0) FROM feedback WHERE idea_id = $1), updated_at = now()
     WHERE id = $1 RETURNING score`,
    [idea.id],
  );
  return { ...rows[0], idea_score: score.rows[0].score };
}

export async function recentFeedback(db: Db, limit = 30) {
  const { rows } = await db.query<{ vote: number; reason: string; title: string; slug: string }>(
    `SELECT f.vote, f.reason, i.title, i.slug FROM feedback f JOIN ideas i ON i.id = f.idea_id
     ORDER BY f.created_at DESC LIMIT $1`,
    [limit],
  );
  return rows;
}

// ---------- builds & runs ----------

export async function listBuilds(db: Db, f: { idea?: string; status?: string; limit?: number }) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.idea) {
    const idea = await findIdea(db, f.idea);
    args.push(idea.id);
    where.push(`b.idea_id = $${args.length}`);
  }
  if (f.status) {
    args.push(f.status);
    where.push(`b.status = $${args.length}`);
  }
  args.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const { rows } = await db.query(
    `SELECT b.*, i.slug AS idea_slug, i.title AS idea_title, a.slug AS agent_slug
     FROM builds b JOIN ideas i ON i.id = b.idea_id LEFT JOIN agents a ON a.id = b.agent_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY b.created_at DESC LIMIT $${args.length}`,
    args,
  );
  return rows;
}

export async function queueBuild(
  db: Db,
  idea: Idea,
  input: { agent_id?: string | null; model?: string; harness?: string; profile?: string },
) {
  let agent: Agent | null = null;
  if (input.agent_id) agent = await findAgent(db, input.agent_id);
  else {
    const { rows } = await db.query<Agent>(
      `SELECT * FROM agents WHERE role = 'builder' AND enabled ORDER BY created_at LIMIT 1`,
    );
    agent = rows[0] ?? null;
  }
  const model = input.model || agent?.model;
  const harness = input.harness || agent?.harness;
  const profile = input.profile || agent?.profile || "vanilla";
  if (!model || !harness) throw new HttpError(400, "model and harness are required (no default builder agent)");
  const { rows } = await db.query(
    `INSERT INTO builds (idea_id, agent_id, model, harness, profile, status) VALUES ($1,$2,$3,$4,$5,'queued') RETURNING *`,
    [idea.id, agent?.id ?? null, model, harness, profile],
  );
  await touchIdea(db, idea.id);
  return rows[0];
}

export async function listRuns(db: Db, f: { kind?: string; idea?: string; agent?: string; limit?: number }) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (f.agent) {
    const agent = await findAgent(db, f.agent);
    args.push(agent.id);
    where.push(`r.agent_id = $${args.length}`);
  }
  if (f.kind) {
    args.push(f.kind);
    where.push(`r.kind = $${args.length}`);
  }
  if (f.idea) {
    const idea = await findIdea(db, f.idea);
    args.push(idea.id);
    where.push(`r.idea_id = $${args.length}`);
  }
  args.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const { rows } = await db.query(
    `SELECT r.*, a.slug AS agent_slug, a.role AS agent_role, i.slug AS idea_slug, i.title AS idea_title
     FROM runs r LEFT JOIN agents a ON a.id = r.agent_id LEFT JOIN ideas i ON i.id = r.idea_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY r.started_at DESC LIMIT $${args.length}`,
    args,
  );
  return rows;
}

export async function startRun(
  db: Db,
  input: { agent: Agent; kind: "reflect" | "gather" | "debate" | "build" | "qa"; idea_id?: string | null; build_id?: string | null },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO runs (agent_id, idea_id, build_id, kind, status, model, harness, profile)
     VALUES ($1,$2,$3,$4,'running',$5,$6,$7) RETURNING id`,
    [input.agent.id, input.idea_id ?? null, input.build_id ?? null, input.kind, input.agent.model, input.agent.harness, input.agent.profile],
  );
  return rows[0].id;
}

export async function finishRun(
  db: Db,
  id: string,
  input: { status: "succeeded" | "failed" | "timeout" | "stopped"; summary?: string; tokens?: number | null; model?: string; started: number },
) {
  await db.query(
    `UPDATE runs SET status = $2, summary = $3, tokens = $4, model = coalesce($5, model),
       duration_ms = $6, finished_at = now() WHERE id = $1`,
    [id, input.status, input.summary ?? null, input.tokens ?? null, input.model ?? null, Date.now() - input.started],
  );
}

// ---------- rebuilds ----------

export const REBUILD_TRIGGERS = ["rebuild", "comment", "agent"] as const;
export type RebuildTrigger = (typeof REBUILD_TRIGGERS)[number];
/** Roles whose `/rebuild` comment counts as a change request. */
export const REBUILD_AGENT_ROLES = ["qa", "critic"];
export const DEFAULT_AUTO_REBUILD_CAP = 3;

/** `/rebuild` at the very start of a comment, then optional instructions. Returns null when it is not a trigger. */
export function parseRebuildCommand(body: string): { instructions: string } | null {
  const m = /^\s*\/rebuild(?=\s|$)([\s\S]*)$/i.exec(body);
  return m ? { instructions: m[1].trim() } : null;
}

/**
 * Queues a rebuild of `parentId`: same model, harness, profile and builder agent, workspace cloned
 * from the parent's git_commit. Bounded per idea: never while another build of the idea is active,
 * and comment/agent-triggered rebuilds stop at `autoCap`. The checks and the insert run under a
 * row lock on the idea, so two triggers cannot both pass them.
 */
export async function queueRebuild(
  db: Db,
  parentId: string,
  input: { trigger: RebuildTrigger; comment_id?: string | null; instructions?: string | null; autoCap?: number },
) {
  if (!UUID_RE.test(parentId)) throw new HttpError(404, `build not found: ${parentId}`);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const p = await client.query<{ id: string; idea_id: string; agent_id: string | null; model: string; harness: string; profile: string; status: string; git_commit: string | null }>(
      `SELECT id, idea_id, agent_id, model, harness, profile, status, git_commit FROM builds WHERE id = $1`,
      [parentId],
    );
    const parent = p.rows[0];
    if (!parent) throw new HttpError(404, `build not found: ${parentId}`);
    await client.query(`SELECT 1 FROM ideas WHERE id = $1 FOR UPDATE`, [parent.idea_id]);
    const active = await client.query<{ id: string }>(
      `SELECT id FROM builds WHERE idea_id = $1 AND status IN ('queued','running','qa') LIMIT 1`,
      [parent.idea_id],
    );
    if (active.rows[0]) throw new HttpError(409, `another build of this idea is active (${active.rows[0].id})`);
    if (!["live", "failed"].includes(parent.status)) throw new HttpError(409, `build ${parentId} is still ${parent.status}`);
    if (!parent.git_commit) throw new HttpError(409, `build ${parentId} has no workspace commit to continue from; start a new build instead`);
    if (input.trigger !== "rebuild") {
      const cap = input.autoCap ?? DEFAULT_AUTO_REBUILD_CAP;
      const n = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM builds WHERE idea_id = $1 AND trigger IN ('comment','agent')`,
        [parent.idea_id],
      );
      if (n.rows[0].n >= cap) throw new HttpError(409, `automatic rebuild cap reached for this idea (${n.rows[0].n}/${cap}); use the Rebuild button`);
    }
    let instructions = input.instructions?.trim() || null;
    if (input.comment_id) {
      if (!UUID_RE.test(input.comment_id)) throw new HttpError(400, "comment_id does not belong to this idea");
      const c = await client.query<{ body_md: string }>(`SELECT body_md FROM comments WHERE id = $1 AND idea_id = $2`, [input.comment_id, parent.idea_id]);
      if (!c.rows[0]) throw new HttpError(400, "comment_id does not belong to this idea");
      if (!instructions) {
        const body = c.rows[0].body_md;
        instructions = (parseRebuildCommand(body)?.instructions ?? body).trim() || null;
      }
    }
    const { rows } = await client.query(
      `INSERT INTO builds (idea_id, agent_id, model, harness, profile, status, parent_build_id, trigger_comment_id, rebuild_instructions, trigger)
       VALUES ($1,$2,$3,$4,$5,'queued',$6,$7,$8,$9) RETURNING *`,
      [parent.idea_id, parent.agent_id, parent.model, parent.harness, parent.profile, parent.id, input.comment_id ?? null, instructions, input.trigger],
    );
    await client.query(`UPDATE ideas SET updated_at = now() WHERE id = $1`, [parent.idea_id]);
    await client.query("COMMIT");
    return rows[0] as { id: string; idea_id: string; status: string; parent_build_id: string; [k: string]: unknown };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** The build a `/rebuild` comment continues from: the idea's most recent build. */
export async function latestBuild(db: Db, ideaId: string) {
  const { rows } = await db.query<{ id: string; status: string }>(
    `SELECT id, status FROM builds WHERE idea_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
    [ideaId],
  );
  return rows[0] ?? null;
}

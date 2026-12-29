// The platform side of §1A (specbook-007): agent tokens, per-agent inbox, idea ownership, spec revisions,
// proposals and the audit of agent writes. Route handlers validate input; this module owns the SQL.
import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db/index.ts";
import { createIdea, findAgent, findIdea, ideaDetail, type Agent, type Comment, type Idea } from "./store.ts";
import { HttpError, UUID_RE } from "./util.ts";

type Q = Pick<Db, "query">;

export const INBOX_KINDS = ["comment", "mention", "feedback", "review", "proposal_approved", "owner_assigned"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

/** Ideas an owner may hold and an agent may claim: everything except a proposal and the closed states. */
export const CLAIMABLE_STATUSES = ["captured", "debating", "shortlisted", "building", "live"];

// ---------- tokens ----------

export const TOKEN_PREFIX = "sbk_";

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export interface TokenRow {
  id: string;
  agent_id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

const TOKEN_COLS = "id, agent_id, name, prefix, created_at, last_used_at, revoked_at";

/** Creates a token for an agent. The plaintext is returned once and never stored. */
export async function createAgentToken(db: Db, agentIdOrSlug: string, name = ""): Promise<{ token: string; row: TokenRow }> {
  const agent = await findAgent(db, agentIdOrSlug);
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const { rows } = await db.query<TokenRow>(
    `INSERT INTO agent_tokens (agent_id, name, token_hash, prefix) VALUES ($1,$2,$3,$4) RETURNING ${TOKEN_COLS}`,
    [agent.id, name, hashToken(token), token.slice(0, TOKEN_PREFIX.length + 6)],
  );
  return { token, row: rows[0] };
}

export async function listAgentTokens(db: Db, agentIdOrSlug: string): Promise<TokenRow[]> {
  const agent = await findAgent(db, agentIdOrSlug);
  const { rows } = await db.query<TokenRow>(`SELECT ${TOKEN_COLS} FROM agent_tokens WHERE agent_id = $1 ORDER BY created_at DESC`, [agent.id]);
  return rows;
}

export async function revokeAgentToken(db: Db, tokenId: string): Promise<TokenRow> {
  if (!UUID_RE.test(tokenId)) throw new HttpError(404, `token not found: ${tokenId}`);
  const { rows } = await db.query<TokenRow>(
    `UPDATE agent_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1 RETURNING ${TOKEN_COLS}`,
    [tokenId],
  );
  if (!rows[0]) throw new HttpError(404, `token not found: ${tokenId}`);
  return rows[0];
}

export interface AgentPrincipal {
  agent: Agent;
  tokenId: string;
}

/** Resolves a bearer token to its agent, or null (unknown, revoked, or the agent is disabled). */
export async function authenticateToken(db: Db, token: string | null | undefined): Promise<AgentPrincipal | null> {
  if (!token || !token.startsWith(TOKEN_PREFIX) || token.length > 200) return null;
  const { rows } = await db.query<Agent & { token_id: string }>(
    `UPDATE agent_tokens t SET last_used_at = now()
     FROM agents a
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND a.id = t.agent_id AND a.enabled
     RETURNING a.*, t.id AS token_id`,
    [hashToken(token)],
  );
  const r = rows[0];
  if (!r) return null;
  const { token_id, ...agent } = r;
  return { agent: agent as Agent, tokenId: token_id };
}

// ---------- audit ----------

export async function recordAction(
  q: Q,
  p: AgentPrincipal,
  action: string,
  input: { idea_id?: string | null; ref?: string | null; detail?: Record<string, unknown> } = {},
) {
  await q.query(`INSERT INTO agent_actions (agent_id, token_id, idea_id, action, ref, detail) VALUES ($1,$2,$3,$4,$5,$6)`, [
    p.agent.id,
    p.tokenId,
    input.idea_id ?? null,
    action,
    input.ref ?? null,
    JSON.stringify(input.detail ?? {}),
  ]);
}

// ---------- inbox ----------

export async function addInboxEvent(
  q: Q,
  e: { agent_id: string; idea_id: string | null; kind: InboxKind; ref?: string | null; actor: string; summary: string },
) {
  await q.query(`INSERT INTO inbox_events (agent_id, idea_id, kind, ref, actor, summary) VALUES ($1,$2,$3,$4,$5,$6)`, [
    e.agent_id,
    e.idea_id,
    e.kind,
    e.ref ?? null,
    e.actor,
    e.summary.slice(0, 500),
  ]);
}

/** `@slug` mentions in a comment body (agent slugs are lowercase a-z0-9 and dashes). */
export function mentionedSlugs(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/(?<![\w@./-])@([a-z0-9][a-z0-9-]{0,59})\b/gi)) out.add(m[1].toLowerCase());
  return [...out];
}

function excerpt(s: string, n = 200): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** The agent that hears about an idea: its owner, or for a proposal its proposer. */
function listenerOf(idea: Pick<Idea, "owner_agent_id" | "proposed_by_agent_id" | "status">): string | null {
  return idea.owner_agent_id ?? (idea.status === "proposed" ? idea.proposed_by_agent_id : null);
}

/**
 * Inbox fan-out for a new comment: each @mentioned agent gets `mention`; the idea's owner (or proposer)
 * gets `comment` unless it was mentioned or wrote the comment itself. One event per agent per comment.
 */
export async function fanOutComment(q: Q, idea: Idea, c: Comment) {
  const actor = c.author_type === "human" ? "human" : await agentSlug(q, c.agent_id);
  const notified = new Set<string>();
  if (c.agent_id) notified.add(c.agent_id);
  const slugs = mentionedSlugs(c.body_md);
  if (slugs.length) {
    const { rows } = await q.query<{ id: string }>(`SELECT id FROM agents WHERE slug = ANY($1)`, [slugs]);
    for (const a of rows) {
      if (notified.has(a.id)) continue;
      notified.add(a.id);
      await addInboxEvent(q, { agent_id: a.id, idea_id: idea.id, kind: "mention", ref: c.id, actor, summary: excerpt(c.body_md) });
    }
  }
  const owner = listenerOf(idea);
  if (owner && !notified.has(owner))
    await addInboxEvent(q, { agent_id: owner, idea_id: idea.id, kind: "comment", ref: c.id, actor, summary: excerpt(c.body_md) });
}

async function agentSlug(q: Q, id: string | null): Promise<string> {
  if (!id) return "agent";
  const { rows } = await q.query<{ slug: string }>(`SELECT slug FROM agents WHERE id = $1`, [id]);
  return rows[0]?.slug ?? "agent";
}

/**
 * Inbox fan-out for a human vote. A 👍 on a proposal approves it: the idea becomes `captured`, owned by
 * its proposer, who gets `proposal_approved`. Any other vote is `feedback` for the owner (or proposer).
 */
export async function fanOutFeedback(db: Db, ideaId: string, fb: { id: string; vote: number; reason: string }) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<Idea>(`SELECT * FROM ideas WHERE id = $1 FOR UPDATE`, [ideaId]);
    const idea = rows[0];
    if (!idea) {
      await client.query("ROLLBACK");
      return { approved: false };
    }
    let approved = false;
    if (idea.status === "proposed" && fb.vote === 1 && idea.proposed_by_agent_id) {
      await client.query(`UPDATE ideas SET status = 'captured', owner_agent_id = $2, updated_at = now() WHERE id = $1`, [
        idea.id,
        idea.proposed_by_agent_id,
      ]);
      await addInboxEvent(client, {
        agent_id: idea.proposed_by_agent_id,
        idea_id: idea.id,
        kind: "proposal_approved",
        ref: fb.id,
        actor: "human",
        summary: `Your proposal "${idea.title}" was approved; you own it now.${fb.reason ? ` ${excerpt(fb.reason)}` : ""}`,
      });
      approved = true;
    } else {
      const to = listenerOf(idea);
      if (to)
        await addInboxEvent(client, {
          agent_id: to,
          idea_id: idea.id,
          kind: "feedback",
          ref: fb.id,
          actor: "human",
          summary: `${fb.vote > 0 ? "+1" : "-1"}${fb.reason ? `: ${excerpt(fb.reason)}` : ""}`,
        });
    }
    await client.query("COMMIT");
    return { approved };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function listInbox(db: Db, agentId: string, f: { all?: boolean; limit?: number }) {
  const { rows } = await db.query(
    `SELECT e.*, i.slug AS idea_slug, i.title AS idea_title
     FROM inbox_events e LEFT JOIN ideas i ON i.id = e.idea_id
     WHERE e.agent_id = $1 ${f.all ? "" : "AND e.read_at IS NULL"}
     ORDER BY e.created_at, e.id LIMIT $2`,
    [agentId, Math.min(Math.max(f.limit ?? 100, 1), 500)],
  );
  return rows;
}

/** Marks events read: the given ids (only the agent's own), or all of them. Returns how many changed. */
export async function markInboxRead(db: Db, agentId: string, ids: string[] | "all"): Promise<number> {
  if (ids !== "all" && !ids.every((id) => UUID_RE.test(id))) throw new HttpError(400, "ids must be event ids");
  const r =
    ids === "all"
      ? await db.query(`UPDATE inbox_events SET read_at = now() WHERE agent_id = $1 AND read_at IS NULL`, [agentId])
      : await db.query(`UPDATE inbox_events SET read_at = now() WHERE agent_id = $1 AND read_at IS NULL AND id = ANY($2)`, [agentId, ids]);
  return r.rowCount ?? 0;
}

export async function unreadCount(db: Db, agentId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM inbox_events WHERE agent_id = $1 AND read_at IS NULL`, [agentId]);
  return rows[0].n;
}

// ---------- ownership ----------

/** Sets or clears an idea's owner (human admin). The new owner gets `owner_assigned`. */
export async function setOwner(db: Db, idOrSlug: string, agentIdOrSlug: string | null): Promise<Idea> {
  const idea = await findIdea(db, idOrSlug);
  const agent = agentIdOrSlug ? await findAgent(db, agentIdOrSlug) : null;
  const { rows } = await db.query<Idea>(`UPDATE ideas SET owner_agent_id = $2, updated_at = now() WHERE id = $1 RETURNING *`, [
    idea.id,
    agent?.id ?? null,
  ]);
  if (agent && agent.id !== idea.owner_agent_id)
    await addInboxEvent(db, {
      agent_id: agent.id,
      idea_id: idea.id,
      kind: "owner_assigned",
      actor: "human",
      summary: `You now own "${idea.title}".`,
    });
  return rows[0];
}

export function requireOwner(idea: Idea, p: AgentPrincipal, what: string) {
  if (idea.owner_agent_id !== p.agent.id) throw new HttpError(403, `only the idea's owner may ${what}`);
}

/** An agent claims an unowned, active idea. Row-locked so two agents cannot both win. */
export async function claimIdea(db: Db, idOrSlug: string, p: AgentPrincipal): Promise<Idea> {
  const idea = await findIdea(db, idOrSlug);
  const { rows } = await db.query<Idea>(
    `UPDATE ideas SET owner_agent_id = $2, updated_at = now()
     WHERE id = $1 AND owner_agent_id IS NULL AND status = ANY($3) RETURNING *`,
    [idea.id, p.agent.id, CLAIMABLE_STATUSES],
  );
  if (!rows[0]) {
    const now = await findIdea(db, idea.id);
    if (now.owner_agent_id === p.agent.id) return now;
    if (now.owner_agent_id) throw new HttpError(409, "this idea already has an owner");
    throw new HttpError(409, `an idea in status ${now.status} cannot be claimed`);
  }
  await recordAction(db, p, "claim", { idea_id: idea.id });
  return rows[0];
}

export async function unclaimIdea(db: Db, idOrSlug: string, p: AgentPrincipal, reason: string): Promise<Idea> {
  const idea = await findIdea(db, idOrSlug);
  requireOwner(idea, p, "give up ownership");
  const { rows } = await db.query<Idea>(`UPDATE ideas SET owner_agent_id = NULL, updated_at = now() WHERE id = $1 RETURNING *`, [idea.id]);
  await recordAction(db, p, "unclaim", { idea_id: idea.id, detail: { reason } });
  return rows[0];
}

// ---------- spec revisions ----------

export async function addSpecRevision(
  q: Q,
  ideaId: string,
  input: { author_type: "human" | "agent"; agent_id?: string | null; body_md: string; note: string },
) {
  const { rows } = await q.query(
    `INSERT INTO spec_revisions (idea_id, author_type, agent_id, body_md, note) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [ideaId, input.author_type, input.agent_id ?? null, input.body_md, input.note],
  );
  return rows[0] as { id: string; created_at: string };
}

/** Owner-only spec write: the revision and the current spec change together. */
export async function updateSpec(db: Db, idOrSlug: string, p: AgentPrincipal, body_md: string, note: string) {
  const idea = await findIdea(db, idOrSlug);
  requireOwner(idea, p, "revise its spec");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const rev = await addSpecRevision(client, idea.id, { author_type: "agent", agent_id: p.agent.id, body_md, note });
    await client.query(`UPDATE ideas SET spec_md = $2, updated_at = now() WHERE id = $1`, [idea.id, body_md]);
    await recordAction(client, p, "spec_update", { idea_id: idea.id, ref: rev.id, detail: { note } });
    await client.query("COMMIT");
    return rev;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function listSpecRevisions(db: Db, ideaId: string, withBody = false) {
  const { rows } = await db.query(
    `SELECT r.id, r.idea_id, r.author_type, r.agent_id, a.slug AS agent_slug, r.note, r.created_at,
            length(r.body_md)::int AS length${withBody ? ", r.body_md" : ""}
     FROM spec_revisions r LEFT JOIN agents a ON a.id = r.agent_id
     WHERE r.idea_id = $1 ORDER BY r.created_at DESC, r.id DESC`,
    [ideaId],
  );
  return rows;
}

// ---------- proposals ----------

export async function proposeIdea(
  db: Db,
  p: AgentPrincipal,
  input: { title: string; slug?: string; summary?: string; spec_md?: string; tags?: string[]; source_url?: string | null; note?: string },
) {
  const idea = await createIdea(db, {
    title: input.title,
    slug: input.slug,
    summary: input.summary,
    spec_md: input.spec_md,
    tags: input.tags,
    source_url: input.source_url,
    source_kind: "human",
    status: "proposed",
  });
  const { rows } = await db.query<Idea>(`UPDATE ideas SET proposed_by_agent_id = $2 WHERE id = $1 RETURNING *`, [idea.id, p.agent.id]);
  if (input.spec_md) await addSpecRevision(db, idea.id, { author_type: "agent", agent_id: p.agent.id, body_md: input.spec_md, note: input.note || "proposal" });
  await recordAction(db, p, "propose", { idea_id: idea.id, detail: { title: input.title } });
  return rows[0];
}

// ---------- reading ----------

/** The idea with its owner, revisions and one merged timeline (comments, revisions, builds, votes). */
export async function ideaWithTimeline(db: Db, idOrSlug: string) {
  const d = await ideaDetail(db, idOrSlug);
  const revisions = await listSpecRevisions(db, d.id);
  const fb = await db.query(`SELECT id, vote, reason, build_id, created_at FROM feedback WHERE idea_id = $1 ORDER BY created_at`, [d.id]);
  type Entry = { at: string; type: string; id: string; [k: string]: unknown };
  const timeline: Entry[] = [];
  for (const c of d.comments as Record<string, unknown>[])
    timeline.push({
      at: c.created_at as string,
      type: "comment",
      id: c.id as string,
      author: c.author_type === "human" ? "human" : (c.agent_slug ?? "agent"),
      parent_id: c.parent_id,
      body_md: c.body_md,
    });
  for (const r of revisions as Record<string, unknown>[])
    timeline.push({ at: r.created_at as string, type: "spec_revision", id: r.id as string, author: r.author_type === "human" ? "human" : r.agent_slug, note: r.note });
  for (const b of d.builds as Record<string, unknown>[])
    timeline.push({
      at: b.created_at as string,
      type: b.trigger === "release" ? "release" : "build",
      id: b.id as string,
      status: b.status,
      qa_pass: b.qa_pass,
      preview_url: b.status === "live" ? b.preview_url : null,
      git_commit: b.git_commit,
    });
  for (const f of fb.rows as Record<string, unknown>[])
    timeline.push({ at: f.created_at as string, type: "feedback", id: f.id as string, author: "human", vote: f.vote, reason: f.reason });
  timeline.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const owner = d.owner_agent_id ? await findAgent(db, d.owner_agent_id).catch(() => null) : null;
  const proposer = d.proposed_by_agent_id ? await findAgent(db, d.proposed_by_agent_id).catch(() => null) : null;
  return {
    ...d,
    owner: owner ? { id: owner.id, slug: owner.slug, name: owner.name, model: owner.model, harness: owner.harness } : null,
    proposed_by: proposer ? { id: proposer.id, slug: proposer.slug } : null,
    spec_revisions: revisions,
    timeline,
  };
}

/** Ideas owned by an agent (for `me`). */
export async function ownedIdeas(db: Db, agentId: string) {
  const { rows } = await db.query(
    `SELECT id, slug, title, status, score, updated_at FROM ideas WHERE owner_agent_id = $1 ORDER BY updated_at DESC`,
    [agentId],
  );
  return rows;
}

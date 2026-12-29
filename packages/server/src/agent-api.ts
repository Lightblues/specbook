// The agent API (§1A, specbook-007), mounted at /api/agent. Every route needs `Authorization: Bearer <token>`
// of an enabled agent; the gate middleware in front of it still applies (a request through tx04 needs the
// passkey assertion as well), so this API is never reachable publicly with a token alone.
// Every write is audited in agent_actions (and comments/revisions/builds carry the agent).
import { Hono, type Context } from "hono";
import type { Db } from "./db/index.ts";
import {
  authenticateToken,
  claimIdea,
  entryDetail,
  fanOutComment,
  requireOwner,
  listInbox,
  listSpecRevisions,
  markInboxRead,
  ownedIdeas,
  proposeIdea,
  recordAction,
  unclaimIdea,
  unreadCount,
  updateSpec,
  type AgentPrincipal,
} from "./platform.ts";
import { MAX_ASSET_BYTES, putAsset, type BlobStore } from "./assets.ts";
import { addRelation, getDoc, KINDS, listDocs, listEntries, normalizeRelations, putDoc, relatedOf, type Kind } from "./entries.ts";
import { MAX_RELEASE_BYTES, type ReleaseMeta, type ReleaseService } from "./release.ts";
import { addComment, findIdea, IDEA_STATUSES, listIdeas } from "./store.ts";
import { HttpError, UUID_RE } from "./util.ts";

type Env = { Variables: { agent: AgentPrincipal } };
type Body = Record<string, unknown>;

async function jsonBody(c: Context): Promise<Body> {
  try {
    const b = await c.req.json();
    if (b && typeof b === "object" && !Array.isArray(b)) return b as Body;
  } catch {
    // fall through
  }
  throw new HttpError(400, "request body must be a JSON object");
}

function str(b: Body, key: string, o: { required?: boolean; max?: number } = {}): string | undefined {
  const v = b[key];
  if (v === undefined || v === null) {
    if (o.required) throw new HttpError(400, `${key} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new HttpError(400, `${key} must be a string`);
  if (o.required && !v.trim()) throw new HttpError(400, `${key} must not be empty`);
  if (o.max && v.length > o.max) throw new HttpError(400, `${key} is longer than ${o.max} characters`);
  return v;
}

function num(b: Body, key: string): number | null {
  const v = b[key];
  if (v === undefined || v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `${key} must be a non-negative number`);
  return n;
}

export function agentApi(o: { db: Db; releases: ReleaseService | null; blobs?: BlobStore | null }) {
  const { db } = o;
  const api = new Hono<Env>();

  api.use("*", async (c, next) => {
    const h = c.req.header("authorization") ?? "";
    const m = /^Bearer\s+(\S+)$/i.exec(h);
    const p = m ? await authenticateToken(db, m[1]) : null;
    if (!p) {
      c.header("cache-control", "no-store");
      c.header("www-authenticate", 'Bearer realm="specbook-agent"');
      return c.json({ error: m ? "unauthorized: unknown or revoked agent token" : "unauthorized: Authorization: Bearer <agent token> required" }, 401);
    }
    c.set("agent", p);
    return next();
  });

  api.get("/me", async (c) => {
    const { agent } = c.get("agent");
    return c.json({
      agent: { id: agent.id, slug: agent.slug, name: agent.name, role: agent.role, model: agent.model, harness: agent.harness, profile: agent.profile },
      unread: await unreadCount(db, agent.id),
      owned: await ownedIdeas(db, agent.id),
    });
  });

  api.get("/inbox", async (c) => {
    const q = c.req.query();
    const limit = q.limit ? Number.parseInt(q.limit, 10) : undefined;
    return c.json(await listInbox(db, c.get("agent").agent.id, { all: q.all === "1" || q.all === "true", limit }));
  });

  api.post("/inbox/read", async (c) => {
    const b = await jsonBody(c);
    let ids: string[] | "all";
    if (b.all === true) ids = "all";
    else if (Array.isArray(b.ids) && b.ids.every((x) => typeof x === "string")) ids = b.ids as string[];
    else throw new HttpError(400, "send {ids: [...]} or {all: true}");
    return c.json({ marked: await markInboxRead(db, c.get("agent").agent.id, ids) });
  });

  api.get("/ideas", async (c) => {
    const q = c.req.query();
    const me = c.get("agent").agent.id;
    if (q.status && !IDEA_STATUSES.includes(q.status as never)) throw new HttpError(400, `status must be one of ${IDEA_STATUSES.join(", ")}`);
    let rows = await listIdeas(db, { status: q.status || undefined, q: q.q || undefined, limit: q.limit ? Number.parseInt(q.limit, 10) : undefined });
    if (q.mine === "1" || q.mine === "true") rows = rows.filter((i) => i.owner_agent_id === me);
    if (q.unowned === "1" || q.unowned === "true") rows = rows.filter((i) => !i.owner_agent_id);
    return c.json(rows.map(({ spec_md: _s, ...i }) => i));
  });

  api.get("/ideas/:idOrSlug", async (c) => c.json(await entryDetail(db, c.req.param("idOrSlug"))));

  // Search every entry (ideas, projects, externals): before designing something, look for similar entries.
  api.get("/entries", async (c) => {
    const q = c.req.query();
    if (q.kind && !KINDS.includes(q.kind as Kind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
    const rows = await listEntries(db, { q: q.q || undefined, kind: (q.kind as Kind) || undefined, tags: c.req.queries("tag")?.filter(Boolean), limit: q.limit ? Number.parseInt(q.limit, 10) : undefined });
    return c.json(rows.map(({ spec_md: _s, ...r }) => r));
  });
  api.get("/entries/:idOrSlug/related", async (c) => c.json(await relatedOf(db, await findIdea(db, c.req.param("idOrSlug")))));

  // Docs: `index` is the main doc (same as /spec); topic docs are one level. Writes are the owner's.
  api.get("/ideas/:idOrSlug/docs", async (c) => c.json(await listDocs(db, await findIdea(db, c.req.param("idOrSlug")))));
  api.get("/ideas/:idOrSlug/docs/:path", async (c) => c.json(await getDoc(db, await findIdea(db, c.req.param("idOrSlug")), c.req.param("path"))));
  api.put("/ideas/:idOrSlug/docs/:path", async (c) => {
    const p = c.get("agent");
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    requireOwner(idea, p, "write its docs");
    const b = await jsonBody(c);
    const note = str(b, "note", { required: true, max: 500 })!.trim();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const rev = await putDoc(client, idea, c.req.param("path"), {
        body_md: str(b, "body_md", { required: true, max: 200_000 })!,
        title: str(b, "title", { max: 200 }),
        note,
        author_type: "agent",
        agent_id: p.agent.id,
      });
      await recordAction(client, p, rev.path === "index" ? "spec_update" : "doc_update", { idea_id: idea.id, ref: rev.id, detail: { note, path: rev.path } });
      await client.query("COMMIT");
      return c.json(rev, 201);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  });

  // multipart/form-data: `file`, optional `name`. Referenced from Markdown as assets/<name>.
  api.post("/ideas/:idOrSlug/assets", async (c) => {
    if (!o.blobs) throw new HttpError(503, "asset storage is not configured on this server");
    const p = c.get("agent");
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    requireOwner(idea, p, "upload assets");
    if (Number(c.req.header("content-length") ?? 0) > MAX_ASSET_BYTES + 1024 * 1024) throw new HttpError(413, `asset is larger than ${MAX_ASSET_BYTES} bytes`);
    let form: Record<string, string | File>;
    try {
      form = (await c.req.parseBody()) as Record<string, string | File>;
    } catch {
      throw new HttpError(400, "send multipart/form-data with `file` (and optional `name`)");
    }
    const file = form.file;
    if (!(file instanceof File)) throw new HttpError(400, "`file` must be a file");
    const name = typeof form.name === "string" && form.name ? form.name : file.name;
    const row = await putAsset(db, o.blobs, idea, name, new Uint8Array(await file.arrayBuffer()), p.agent.slug, file.type);
    await recordAction(db, p, "asset_add", { idea_id: idea.id, ref: row.id, detail: { name: row.name, bytes: row.bytes } });
    return c.json({ ...row, ref: `assets/${row.name}` }, 201);
  });

  api.get("/ideas/:idOrSlug/spec", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const revisions = await listSpecRevisions(db, idea.id);
    return c.json({ idea: idea.slug, owner_agent_id: idea.owner_agent_id, spec_md: idea.spec_md, revisions });
  });

  api.post("/ideas/:idOrSlug/comments", async (c) => {
    const p = c.get("agent");
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const b = await jsonBody(c);
    const parent = str(b, "parent_id");
    if (parent !== undefined && !UUID_RE.test(parent)) throw new HttpError(400, "parent_id does not belong to this idea");
    const comment = await addComment(db, idea, {
      author_type: "agent",
      agent_id: p.agent.id,
      parent_id: parent,
      body_md: str(b, "body_md", { required: true, max: 20_000 })!,
    });
    await fanOutComment(db, idea, comment);
    await recordAction(db, p, "comment", { idea_id: idea.id, ref: comment.id });
    return c.json(comment, 201);
  });

  api.put("/ideas/:idOrSlug/spec", async (c) => {
    const b = await jsonBody(c);
    const body = str(b, "body_md", { required: true, max: 100_000 })!;
    const note = str(b, "note", { required: true, max: 500 })!.trim();
    const rev = await updateSpec(db, c.req.param("idOrSlug"), c.get("agent"), body, note);
    return c.json(rev, 201);
  });

  api.post("/ideas/:idOrSlug/claim", async (c) => c.json(await claimIdea(db, c.req.param("idOrSlug"), c.get("agent"))));

  api.post("/ideas/:idOrSlug/unclaim", async (c) => {
    const b = await jsonBody(c);
    const reason = str(b, "reason", { required: true, max: 500 })!;
    return c.json(await unclaimIdea(db, c.req.param("idOrSlug"), c.get("agent"), reason));
  });

  api.post("/ideas", async (c) => {
    const b = await jsonBody(c);
    const tags = b.tags;
    if (tags !== undefined && (!Array.isArray(tags) || !tags.every((t) => typeof t === "string"))) throw new HttpError(400, "tags must be an array of strings");
    const src = str(b, "source_url", { max: 2000 });
    if (src && !/^https?:\/\//i.test(src)) throw new HttpError(400, "source_url must be an http(s) URL");
    const relations = b.relations === undefined ? [] : normalizeRelations(b.relations);
    const idea = await proposeIdea(db, c.get("agent"), {
      title: str(b, "title", { required: true, max: 200 })!.trim(),
      slug: str(b, "slug", { max: 60 }),
      summary: str(b, "summary", { max: 2000 }),
      pitch: str(b, "pitch", { max: 300 }),
      spec_md: str(b, "spec_md", { max: 100_000 }),
      tags: tags as string[] | undefined,
      source_url: src || null,
      note: str(b, "note", { max: 500 }),
    });
    for (const r of relations) await addRelation(db, idea, r, "agent");
    return c.json(idea, 201);
  });

  // multipart/form-data: `dist` = a tar.gz of the built site (index.html at its root), `meta` = JSON ReleaseMeta.
  api.post("/ideas/:idOrSlug/releases", async (c) => {
    if (!o.releases) throw new HttpError(503, "releases are not configured on this server");
    const len = Number(c.req.header("content-length") ?? 0);
    if (len > MAX_RELEASE_BYTES + 1024 * 1024) throw new HttpError(413, `upload is larger than ${MAX_RELEASE_BYTES} bytes`);
    let form: Record<string, string | File>;
    try {
      form = (await c.req.parseBody()) as Record<string, string | File>;
    } catch {
      throw new HttpError(400, "send multipart/form-data with `dist` (tar.gz) and `meta` (JSON)");
    }
    const file = form.dist;
    if (!(file instanceof File)) throw new HttpError(400, "`dist` must be a file (tar.gz of the built site)");
    let meta: Body;
    try {
      meta = JSON.parse(typeof form.meta === "string" ? form.meta : "{}") as Body;
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) throw new Error();
    } catch {
      throw new HttpError(400, "`meta` must be a JSON object");
    }
    const commit = str(meta, "git_commit", { required: true, max: 64 })!.trim();
    if (!/^[0-9a-f]{7,64}$/i.test(commit)) throw new HttpError(400, "git_commit must be a commit hash");
    const m: ReleaseMeta = {
      git_commit: commit,
      note: str(meta, "note", { max: 4000 }),
      etho_session_id: str(meta, "etho_session_id", { max: 200 }) ?? null,
      workspace_dir: str(meta, "workspace_dir", { max: 1000 }) ?? null,
      turns: num(meta, "turns"),
      tokens: num(meta, "tokens"),
      cost_usd: num(meta, "cost_usd"),
      duration_ms: num(meta, "duration_ms"),
    };
    const build = await o.releases.release(c.get("agent"), c.req.param("idOrSlug"), new Uint8Array(await file.arrayBuffer()), m);
    return c.json(build, build.status === "live" ? 201 : 422);
  });

  api.all("*", (c) => c.json({ error: "not found" }, 404));
  return api;
}

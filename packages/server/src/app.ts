import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { safeJoin } from "@specbook/runner";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { debate, scoutCapture, type AgoraDeps } from "./agora.ts";
import type { BuildExecutor } from "./executor.ts";
import { findAsset, MAX_ASSET_BYTES, putAsset, type BlobStore } from "./assets.ts";
import type { BatonSource, BatonSyncReport } from "./baton-sync.ts";
import { startBatonSync, syncBaton } from "./baton-sync.ts";
import {
  addRating,
  addRelation,
  approveProposal,
  getDoc,
  KINDS,
  LINK_KINDS,
  listDocs,
  listEntries,
  listRatings,
  normalizeLinks,
  normalizeRelations,
  putDoc,
  RATING_STATES,
  relatedOf,
  RELATIONS,
  removeRelation,
  setTopicState,
  SORTS,
  type Kind,
  type RatingState,
} from "./entries.ts";
import {
  addComment,
  createAgent,
  createIdea,
  findAgent,
  findIdea,
  HARNESSES,
  IDEA_STATUSES,
  listAgents,
  listBuilds,
  listIdeas,
  latestBuild,
  listRuns,
  parseRebuildCommand,
  PROFILES,
  queueBuild,
  queueRebuild,
  REBUILD_AGENT_ROLES,
  ROLES,
  SOURCE_KINDS,
  updateAgent,
  updateIdea,
} from "./store.ts";
import { agentApi } from "./agent-api.ts";
import { addSpecRevision, createAgentToken, entryDetail, listSpecRevisions, fanOutComment, listAgentTokens, revokeAgentToken, setOwner } from "./platform.ts";
import type { ReleaseService } from "./release.ts";
import { loadResidents, syncResidents } from "./residents/config.ts";
import { residentStatus, type ResidentRuntime } from "./residents/runtime.ts";
import { DEMO_SANDBOX_CSP, demoHostOf, gateAuth, isProxied, QA_ARTIFACT_CSP, servedHost, type SecurityOptions } from "./security.ts";
import { HttpError, UUID_RE } from "./util.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

export interface AppOptions extends AgoraDeps {
  webDist?: string;
  runsDir?: string;
  /** Executes builds; without one, builds are only queued (M1 behaviour). */
  executor?: BuildExecutor | null;
  /** Per-idea cap on comment- and agent-triggered rebuilds (default 3). */
  autoRebuildCap?: number;
  /** Gate assertion, app host and demo origin (security.ts). */
  security?: SecurityOptions;
  /** Agent releases (upload, layer-1 gate, advisory review). Without one, `release` answers 503. */
  releases?: ReleaseService | null;
  /** Resident runtime (specbook-008) and the directory of resident files for `POST /api/residents/sync`. */
  residents?: { runtime: ResidentRuntime | null; configDir: string | null } | null;
  /** What /health and /api/version report about the server. */
  server?: { version: string; commit: string | null; startedAt: string };
  /** Where `POST /api/sync/baton` reads baton's project list (baton-sync.ts). Without one it answers 503. */
  baton?: BatonSource | null;
  /** When set with `baton`, the app also syncs on start and every this many ms (main.ts: 6 h). */
  batonEveryMs?: number;
  /** Entry assets (COS, or local files). Without one, uploads answer 503. */
  blobs?: BlobStore | null;
}

// ---------- input validation (small, explicit; no schema library) ----------

type Body = Record<string, unknown>;

async function body(c: Context): Promise<Body> {
  try {
    const b = await c.req.json();
    if (b && typeof b === "object" && !Array.isArray(b)) return b as Body;
  } catch {
    // fall through
  }
  throw new HttpError(400, "request body must be a JSON object");
}

/** A JSON object body that may also be empty ({}). */
async function optionalBody(c: Context): Promise<Body> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  try {
    const b = JSON.parse(raw);
    if (b && typeof b === "object" && !Array.isArray(b)) return b as Body;
  } catch {
    // fall through
  }
  throw new HttpError(400, "request body must be a JSON object");
}

function str(b: Body, key: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  const v = b[key];
  if (v === undefined || v === null) {
    if (opts.required) throw new HttpError(400, `${key} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new HttpError(400, `${key} must be a string`);
  if (opts.required && !v.trim()) throw new HttpError(400, `${key} must not be empty`);
  if (opts.max && v.length > opts.max) throw new HttpError(400, `${key} is longer than ${opts.max} characters`);
  return v;
}

function oneOf<T extends string>(b: Body, key: string, allowed: readonly T[], required = false): T | undefined {
  const v = str(b, key, { required });
  if (v === undefined) return undefined;
  if (!allowed.includes(v as T)) throw new HttpError(400, `${key} must be one of ${allowed.join(", ")}`);
  return v as T;
}

function tags(b: Body): string[] | undefined {
  const v = b.tags;
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((t) => typeof t === "string")) throw new HttpError(400, "tags must be an array of strings");
  return v as string[];
}

function dateParam(b: Body, key: string): string | undefined {
  const v = str(b, key, { max: 40 });
  if (v === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}/.test(v) || Number.isNaN(Date.parse(v))) throw new HttpError(400, `${key} must be a date (YYYY-MM-DD)`);
  return v;
}

/** The fields an entry write accepts (POST and PATCH of /api/entries and /api/ideas). */
function entryFields(b: Body) {
  return {
    slug: str(b, "slug", { max: 60 }),
    summary: str(b, "summary", { max: 2000 }),
    source_url: url(b, "source_url"),
    source_kind: oneOf(b, "source_kind", SOURCE_KINDS),
    status: oneOf(b, "status", IDEA_STATUSES),
    tags: tags(b),
    kind: oneOf(b, "kind", KINDS),
    pitch: str(b, "pitch", { max: 300 }),
    links: b.links === undefined ? undefined : normalizeLinks(b.links),
    source: b.source === null ? null : str(b, "source", { max: 300 }),
    added: dateParam(b, "added"),
  };
}

/** Ratings are the human's: a request that carries an agent's bearer token is refused. */
function requireHuman(c: Context) {
  if (/^Bearer\s/i.test(c.req.header("authorization") ?? "")) throw new HttpError(403, "only the human rates entries");
}

function bool(b: Body, key: string): boolean | undefined {
  const v = b[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new HttpError(400, `${key} must be a boolean`);
  return v;
}

function intParam(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
}

function url(b: Body, key: string): string | null | undefined {
  const v = b[key];
  if (v === null || v === "") return null;
  const s = str(b, key, { max: 2000 });
  if (s !== undefined && !/^https?:\/\//i.test(s)) throw new HttpError(400, `${key} must be an http(s) URL`);
  return s;
}

// ---------- app ----------

export function createApp(opts: AppOptions) {
  const { db } = opts;
  const app = new Hono();

  /** Sets the idea `building` and hands the build to the executor (when there is one). */
  const startBuild = async (build: { id: string; idea_id: string }, run = true) => {
    if (!run || !opts.executor) return false;
    await db.query(`UPDATE ideas SET status = 'building', updated_at = now() WHERE id = $1 AND status NOT IN ('graduated','archived')`, [build.idea_id]);
    opts.executor.enqueue(build.id);
    return true;
  };

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  const security = opts.security ?? {};
  const demoOrigin = security.demoOrigin ? security.demoOrigin.replace(/\/+$/, "") : null;
  const demoHost = demoHostOf(demoOrigin);
  const server = opts.server ?? { version: "0.0.0", commit: null, startedAt: new Date().toISOString() };
  app.use("*", gateAuth(security));

  app.get("/health", async (c) => {
    try {
      await db.query("SELECT 1");
      return c.json({ ok: true, db: "ok", commit: server.commit });
    } catch {
      return c.json({ ok: false, db: "down", commit: server.commit }, 503);
    }
  });

  const webBuild = () => {
    if (!opts.webDist) return null;
    try {
      return JSON.parse(readFileSync(join(opts.webDist, "version.json"), "utf8")) as Record<string, unknown>;
    } catch {
      return null;
    }
  };

  app.get("/version.json", (c) => {
    c.header("cache-control", "no-cache");
    const web = webBuild();
    return web ? c.json(web) : c.json({ error: "no web build" }, 404);
  });

  app.get("/api/version", (c) => {
    c.header("cache-control", "no-cache");
    return c.json({ version: server.version, commit: server.commit, started_at: server.startedAt, web: webBuild(), demo_origin: demoOrigin });
  });

  app.get("/api/meta", (c) =>
    c.json({
      statuses: IDEA_STATUSES,
      kinds: KINDS,
      relations: RELATIONS,
      rating_states: RATING_STATES,
      link_kinds: LINK_KINDS,
      assets: opts.blobs ? opts.blobs.kind : null,
      baton_sync: Boolean(opts.baton),
      source_kinds: SOURCE_KINDS,
      roles: ROLES,
      harnesses: HARNESSES,
      profiles: PROFILES,
      llm: Boolean(opts.llm),
      runner: opts.executor ? opts.executor.runnerName : null,
      sonar: Boolean(opts.sonar),
      demo_origin: demoOrigin,
      residents: opts.residents?.runtime ? { running: true, schedule: opts.residents.runtime.schedule, limits: opts.residents.runtime.limits } : null,
    }),
  );

  // Ideas
  app.get("/api/ideas", async (c) => {
    const q = c.req.query();
    return c.json(
      await listIdeas(db, {
        kind: q.kind || undefined,
        status: q.status || undefined,
        source_kind: q.source_kind || undefined,
        q: q.q || undefined,
        limit: intParam(q.limit),
      }),
    );
  });

  const createEntry = async (c: Context) => {
    const b = await body(c);
    const relations = b.relations === undefined ? [] : normalizeRelations(b.relations);
    const idea = await createIdea(db, {
      title: str(b, "title", { required: true, max: 200 })!.trim(),
      spec_md: str(b, "spec_md", { max: 100_000 }) ?? str(b, "body_md", { max: 100_000 }),
      ...entryFields(b),
    });
    for (const r of relations) await addRelation(db, idea, r);
    return c.json(idea, 201);
  };
  app.post("/api/ideas", createEntry);
  app.post("/api/entries", createEntry);

  app.get("/api/ideas/:idOrSlug", async (c) => c.json(await entryDetail(db, c.req.param("idOrSlug"))));
  app.get("/api/entries/:idOrSlug", async (c) => c.json(await entryDetail(db, c.req.param("idOrSlug"))));

  // Spec history with bodies, newest first (read-only: the web UI shows revisions and their diffs).
  app.get("/api/ideas/:idOrSlug/spec-revisions", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    return c.json(await listSpecRevisions(db, idea.id, true, c.req.query("doc") || "index"));
  });

  const patchEntry = async (c: Context) => {
    const b = await body(c);
    const title = str(b, "title", { max: 200 });
    if (title !== undefined && !title.trim()) throw new HttpError(400, "title must not be empty");
    const specMd = str(b, "spec_md", { max: 100_000 });
    const before = specMd === undefined ? null : await findIdea(db, c.req.param("idOrSlug")!);
    const idea = await updateIdea(db, c.req.param("idOrSlug")!, { title: title?.trim(), spec_md: specMd, ...entryFields(b) });
    // Every spec write is a revision (§1A); a human edit records itself as one too.
    if (before && specMd !== before.spec_md)
      await addSpecRevision(db, idea.id, { author_type: "human", body_md: specMd!, note: str(b, "note", { max: 500 }) ?? "edited by human" });
    return c.json(idea);
  };
  app.patch("/api/ideas/:idOrSlug", patchEntry);
  app.patch("/api/entries/:idOrSlug", patchEntry);

  // Entries (specbook-010): list with facets, ratings, relations, docs, assets, topics, proposal approval.
  app.get("/api/entries", async (c) => {
    const q = c.req.query();
    const stars = intParam(q.min_stars);
    if (q.kind && !KINDS.includes(q.kind as Kind)) throw new HttpError(400, `kind must be one of ${KINDS.join(", ")}`);
    if (q.state && !RATING_STATES.includes(q.state as RatingState)) throw new HttpError(400, `state must be one of ${RATING_STATES.join(", ")}`);
    if (q.sort && !SORTS.includes(q.sort as never)) throw new HttpError(400, `sort must be one of ${SORTS.join(", ")}`);
    const rows = await listEntries(db, {
      q: q.q || undefined,
      kind: (q.kind as Kind) || undefined,
      tags: c.req.queries("tag")?.filter(Boolean),
      area: q.area || undefined,
      minStars: stars,
      state: (q.state as RatingState) || undefined,
      status: q.status || undefined,
      hidden: q.hidden === "1",
      sort: (q.sort as (typeof SORTS)[number]) || undefined,
      limit: intParam(q.limit),
    });
    // The list never carries bodies (the page fetches one entry).
    return c.json(q.body === "1" ? rows : rows.map(({ spec_md: _s, ...r }) => r));
  });

  app.get("/api/entries/:idOrSlug/ratings", async (c) => c.json(await listRatings(db, (await findIdea(db, c.req.param("idOrSlug"))).id)));
  app.post("/api/entries/:idOrSlug/ratings", async (c) => {
    requireHuman(c);
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const b = await body(c);
    if (b.stars !== undefined && b.stars !== null && typeof b.stars !== "number") throw new HttpError(400, "stars must be a number 1-5");
    const rating = await addRating(db, idea, {
      stars: (b.stars as number | null | undefined) ?? null,
      state: oneOf(b, "state", RATING_STATES) ?? null,
      note: str(b, "note", { max: 1000 }),
    });
    return c.json(rating, 201);
  });

  app.post("/api/entries/:idOrSlug/approve", async (c) => {
    requireHuman(c);
    const note = str(await optionalBody(c), "note", { max: 500 }) ?? "";
    return c.json(await approveProposal(db, c.req.param("idOrSlug"), note));
  });

  app.get("/api/entries/:idOrSlug/related", async (c) => c.json(await relatedOf(db, await findIdea(db, c.req.param("idOrSlug")))));
  app.post("/api/entries/:idOrSlug/relations", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const [r] = normalizeRelations([await body(c)]);
    return c.json(await addRelation(db, idea, r), 201);
  });
  app.delete("/api/entries/:idOrSlug/relations", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const b = await body(c);
    const relation = oneOf(b, "relation", RELATIONS, true)!;
    const to = str(b, "to", { required: true, max: 60 })!;
    if (!(await removeRelation(db, idea.id, relation, to))) throw new HttpError(404, "no such relation");
    return c.json({ removed: true });
  });

  app.get("/api/entries/:idOrSlug/docs", async (c) => c.json(await listDocs(db, await findIdea(db, c.req.param("idOrSlug")))));
  app.get("/api/entries/:idOrSlug/docs/:path", async (c) => c.json(await getDoc(db, await findIdea(db, c.req.param("idOrSlug")), c.req.param("path"))));
  app.put("/api/entries/:idOrSlug/docs/:path", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const b = await body(c);
    const rev = await putDoc(db, idea, c.req.param("path"), {
      body_md: str(b, "body_md", { required: true, max: 200_000 })!,
      title: str(b, "title", { max: 200 }),
      note: str(b, "note", { max: 500 }) ?? "edited by human",
      author_type: "human",
    });
    return c.json(rev, 201);
  });

  app.post("/api/entries/:idOrSlug/assets", async (c) => {
    if (!opts.blobs) throw new HttpError(503, "asset storage is not configured on this server");
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    if (Number(c.req.header("content-length") ?? 0) > MAX_ASSET_BYTES + 1024 * 1024) throw new HttpError(413, `asset is larger than ${MAX_ASSET_BYTES} bytes`);
    const form = (await c.req.parseBody().catch(() => {
      throw new HttpError(400, "send multipart/form-data with `file` (and optional `name`)");
    })) as Record<string, string | File>;
    const file = form.file;
    if (!(file instanceof File)) throw new HttpError(400, "`file` must be a file");
    const name = typeof form.name === "string" && form.name ? form.name : file.name;
    const row = await putAsset(db, opts.blobs, idea, name, new Uint8Array(await file.arrayBuffer()), "human", file.type);
    return c.json({ ...row, ref: `assets/${row.name}` }, 201);
  });
  app.get("/api/entries/:idOrSlug/assets/:name", async (c) => {
    if (!opts.blobs) throw new HttpError(503, "asset storage is not configured on this server");
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const a = await findAsset(db, idea.id, c.req.param("name"));
    const signed = opts.blobs.url(a.storage_key, a.sha256.slice(0, 12));
    if (signed) {
      c.header("cache-control", "private, max-age=3600");
      return c.redirect(signed, 302);
    }
    return new Response((await opts.blobs.read(a.storage_key)) as unknown as BodyInit, {
      headers: { "content-type": a.content_type, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" },
    });
  });

  const topic = (state: "open" | "resolved") => async (c: Context) => {
    const idea = await findIdea(db, c.req.param("idOrSlug")!);
    const b = await optionalBody(c);
    return c.json(await setTopicState(db, idea.id, c.req.param("id")!, state, state === "resolved" ? (str(b, "resolution", { max: 2000 }) ?? null) : null));
  };
  app.post("/api/entries/:idOrSlug/comments/:id/resolve", topic("resolved"));
  app.post("/api/entries/:idOrSlug/comments/:id/reopen", topic("open"));

  let lastBatonSync: BatonSyncReport | null = null;
  app.post("/api/sync/baton", async (c) => {
    if (!opts.baton) throw new HttpError(503, "baton sync is not configured on this server");
    lastBatonSync = await syncBaton(db, await opts.baton());
    return c.json(lastBatonSync);
  });
  app.get("/api/sync/baton", (c) => c.json(lastBatonSync ?? { at: null }));
  if (opts.baton && opts.batonEveryMs) startBatonSync(db, opts.baton, { everyMs: opts.batonEveryMs, onReport: (r) => (lastBatonSync = r) });

  // Comments
  const postComment = async (c: Context) => {
    const idea = await findIdea(db, c.req.param("idOrSlug")!);
    const b = await body(c);
    const authorType = oneOf(b, "author_type", ["human", "agent"] as const) ?? "human";
    const round = b.round;
    if (round !== undefined && (typeof round !== "number" || !Number.isInteger(round) || round < 1))
      throw new HttpError(400, "round must be a positive integer");
    if (authorType === "human" && round !== undefined) throw new HttpError(400, "human comments always open a new round");
    const comment = await addComment(db, idea, {
      author_type: authorType,
      agent_id: str(b, "agent_id"),
      parent_id: str(b, "parent_id"),
      body_md: str(b, "body_md", { required: true, max: 20_000 })!,
      round: round as number | undefined,
    });
    await fanOutComment(db, idea, comment);
    // `/rebuild ...` from a human, or from the QA / Critic agent, queues a rebuild of the idea's latest build.
    let rebuild: Record<string, unknown> | null = null;
    const cmd = parseRebuildCommand(comment.body_md);
    if (cmd) {
      let role: string | null = null;
      if (comment.agent_id) role = (await db.query<{ role: string }>(`SELECT role FROM agents WHERE id = $1`, [comment.agent_id])).rows[0]?.role ?? null;
      if (comment.author_type === "agent" && !REBUILD_AGENT_ROLES.includes(role ?? "")) {
        rebuild = { error: `only human, QA or Critic comments can trigger a rebuild (agent role: ${role})` };
      } else {
        const last = await latestBuild(db, idea.id);
        if (!last) rebuild = { error: "this idea has no build to rebuild yet" };
        else
          try {
            const b = await queueRebuild(db, last.id, {
              trigger: comment.author_type === "human" ? "comment" : "agent",
              comment_id: comment.id,
              autoCap: opts.autoRebuildCap,
            });
            rebuild = { ...b, executing: await startBuild(b) };
          } catch (e) {
            if (!(e instanceof HttpError)) throw e;
            rebuild = { error: e.message };
          }
      }
    }
    return c.json(cmd ? { ...comment, rebuild } : comment, 201);
  };
  app.post("/api/ideas/:idOrSlug/comments", postComment);
  app.post("/api/entries/:idOrSlug/comments", postComment);

  // 👍/👎 are gone (specbook-010): the user's judgment is a rating, approving a proposal its own action.
  app.post("/api/ideas/:idOrSlug/feedback", (c) =>
    c.json({ error: "feedback votes were removed: POST /api/entries/:slug/ratings {stars, state, note}; approve a proposal with POST /api/entries/:slug/approve" }, 410),
  );

  // Builds: queued, then executed by the in-process executor (unless run: false or no executor)
  app.get("/api/builds", async (c) => {
    const q = c.req.query();
    return c.json(await listBuilds(db, { idea: q.idea || undefined, status: q.status || undefined, limit: intParam(q.limit) }));
  });

  app.post("/api/ideas/:idOrSlug/builds", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const b = await body(c);
    const build = await queueBuild(db, idea, {
      agent_id: str(b, "agent_id"),
      model: str(b, "model", { max: 200 }),
      harness: oneOf(b, "harness", HARNESSES),
      profile: oneOf(b, "profile", PROFILES),
    });
    const executing = await startBuild(build, bool(b, "run") ?? true);
    return c.json({ ...build, executing }, 201);
  });

  // Incremental rebuild of a finished build (the Rebuild button; not counted against the auto cap).
  app.post("/api/builds/:id/rebuild", async (c) => {
    const raw = await c.req.text();
    let b: Body = {};
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
        b = parsed as Body;
      } catch {
        throw new HttpError(400, "request body must be a JSON object");
      }
    }
    const build = await queueRebuild(db, c.req.param("id"), {
      trigger: "rebuild",
      comment_id: str(b, "comment_id"),
      instructions: str(b, "instructions", { max: 4000 }),
    });
    const executing = await startBuild(build, bool(b, "run") ?? true);
    return c.json({ ...build, executing }, 201);
  });

  app.get("/api/builds/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) throw new HttpError(404, `build not found: ${id}`);
    const { rows } = await db.query(
      `SELECT b.*, i.slug AS idea_slug, i.title AS idea_title FROM builds b JOIN ideas i ON i.id = b.idea_id WHERE b.id = $1`,
      [id],
    );
    if (!rows[0]) throw new HttpError(404, `build not found: ${id}`);
    return c.json(rows[0]);
  });

  app.post("/api/builds/:id/cancel", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) throw new HttpError(404, `build not found: ${id}`);
    if (!opts.executor) throw new HttpError(503, "no build executor in this server");
    return c.json(await opts.executor.cancel(id));
  });

  app.get("/api/runs", async (c) => {
    const q = c.req.query();
    return c.json(await listRuns(db, { kind: q.kind || undefined, idea: q.idea || undefined, agent: q.agent || undefined, limit: intParam(q.limit) }));
  });

  app.get("/api/runs/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) throw new HttpError(404, `run not found: ${id}`);
    const { rows } = await db.query(
      `SELECT r.*, a.slug AS agent_slug, a.name AS agent_name, a.role AS agent_role, i.slug AS idea_slug, i.title AS idea_title
       FROM runs r LEFT JOIN agents a ON a.id = r.agent_id LEFT JOIN ideas i ON i.id = r.idea_id WHERE r.id = $1`,
      [id],
    );
    if (!rows[0]) throw new HttpError(404, `run not found: ${id}`);
    return c.json(rows[0]);
  });

  // Agents
  app.get("/api/agents", async (c) => c.json(await listAgents(db)));

  app.get("/api/agents/:idOrSlug", async (c) => c.json(await findAgent(db, c.req.param("idOrSlug"))));

  app.post("/api/agents", async (c) => {
    const b = await body(c);
    const agent = await createAgent(db, {
      slug: str(b, "slug", { max: 60 }),
      name: str(b, "name", { required: true, max: 100 })!.trim(),
      role: oneOf(b, "role", ROLES, true)!,
      system_prompt: str(b, "system_prompt", { max: 50_000 }),
      memory_md: str(b, "memory_md", { max: 50_000 }),
      model: str(b, "model", { max: 200 }),
      harness: oneOf(b, "harness", HARNESSES),
      profile: oneOf(b, "profile", PROFILES),
      enabled: bool(b, "enabled"),
    });
    return c.json(agent, 201);
  });

  app.patch("/api/agents/:id", async (c) => {
    const b = await body(c);
    const name = str(b, "name", { max: 100 });
    if (name !== undefined && !name.trim()) throw new HttpError(400, "name must not be empty");
    const agent = await updateAgent(db, c.req.param("id"), {
      name: name?.trim(),
      role: oneOf(b, "role", ROLES),
      system_prompt: str(b, "system_prompt", { max: 50_000 }),
      memory_md: str(b, "memory_md", { max: 50_000 }),
      model: str(b, "model", { max: 200 }),
      harness: oneOf(b, "harness", HARNESSES),
      profile: oneOf(b, "profile", PROFILES),
      enabled: bool(b, "enabled"),
    });
    return c.json(agent);
  });

  // Ownership and agent tokens (human admin; behind the gate like every /api route)
  app.put("/api/ideas/:idOrSlug/owner", async (c) => {
    const b = await body(c);
    const agent = b.agent === null ? null : str(b, "agent", { required: true, max: 100 })!;
    return c.json(await setOwner(db, c.req.param("idOrSlug"), agent));
  });

  app.get("/api/agents/:idOrSlug/tokens", async (c) => c.json(await listAgentTokens(db, c.req.param("idOrSlug"))));

  app.post("/api/agents/:idOrSlug/tokens", async (c) => {
    const raw = await c.req.text();
    let b: Body = {};
    if (raw.trim()) {
      try {
        b = JSON.parse(raw) as Body;
      } catch {
        throw new HttpError(400, "request body must be a JSON object");
      }
    }
    const { token, row } = await createAgentToken(db, c.req.param("idOrSlug"), str(b, "name", { max: 100 }) ?? "");
    c.header("cache-control", "no-store");
    // The plaintext token is returned once; only its hash is stored.
    return c.json({ ...row, token }, 201);
  });

  app.post("/api/agent-tokens/:id/revoke", async (c) => c.json(await revokeAgentToken(db, c.req.param("id"))));

  // Residents (specbook-008): status, manual wake/stop, sync from the resident files
  const residentAgent = async (slug: string) => {
    const { rows } = await db.query(`SELECT * FROM agents WHERE slug = $1 AND role = 'resident'`, [slug]);
    if (!rows[0]) throw new HttpError(404, `resident not found: ${slug}`);
    return rows[0] as Parameters<typeof residentStatus>[2];
  };
  const runtime = () => {
    if (!opts.residents?.runtime) throw new HttpError(503, "no resident runtime in this server");
    return opts.residents.runtime;
  };
  app.get("/api/residents", async (c) => {
    const { rows } = await db.query(`SELECT * FROM agents WHERE role = 'resident' ORDER BY slug`);
    const out = [];
    for (const a of rows) out.push(await residentStatus(db, opts.residents?.runtime ?? null, a as Parameters<typeof residentStatus>[2]));
    return c.json(out);
  });
  app.get("/api/residents/:slug", async (c) => {
    const a = await residentAgent(c.req.param("slug"));
    const st = await residentStatus(db, opts.residents?.runtime ?? null, a);
    const { rows } = await db.query(
      `SELECT id, status, model, harness, profile, summary, etho_session_id, tokens, cost_usd, duration_ms, exit_code, started_at, finished_at,
              meta->>'trigger' AS trigger, meta->>'failure' AS failure, meta->'etho' AS etho
       FROM runs WHERE agent_id = $1 AND kind = 'session' ORDER BY started_at DESC LIMIT 50`,
      [a.id],
    );
    return c.json({ ...st, sessions: rows });
  });
  app.post("/api/residents/:slug/wake", async (c) => {
    await residentAgent(c.req.param("slug"));
    return c.json(await runtime().wake(c.req.param("slug")), 202);
  });
  app.post("/api/residents/:slug/stop", async (c) => c.json(await runtime().stop(c.req.param("slug"))));
  app.post("/api/residents/sync", async (c) => {
    const dir = opts.residents?.configDir;
    if (!dir) throw new HttpError(503, "no resident config directory in this server");
    return c.json(await syncResidents(db, loadResidents(dir)));
  });

  // Agent API: bearer token, mounted under /api/agent (agent-api.ts)
  app.route("/api/agent", agentApi({ db, releases: opts.releases ?? null, blobs: opts.blobs ?? null }));

  // Agora triggers (manual / API)
  app.post("/api/agora/scout", async (c) => {
    const b = await body(c);
    const n = b.num;
    const max = b.max_ideas;
    if (n !== undefined && typeof n !== "number") throw new HttpError(400, "num must be a number");
    if (max !== undefined && typeof max !== "number") throw new HttpError(400, "max_ideas must be a number");
    return c.json(await scoutCapture(opts, { query: str(b, "query", { required: true, max: 300 })!, num: n, max_ideas: max }), 201);
  });

  app.post("/api/ideas/:idOrSlug/debate", async (c) => {
    let maxRounds: number | undefined;
    const raw = await c.req.text();
    if (raw.trim()) {
      let b: Body;
      try {
        b = JSON.parse(raw) as Body;
      } catch {
        throw new HttpError(400, "request body must be a JSON object");
      }
      if (b.max_rounds !== undefined) {
        if (typeof b.max_rounds !== "number" || b.max_rounds < 1 || b.max_rounds > 5) throw new HttpError(400, "max_rounds must be 1..5");
        maxRounds = b.max_rounds;
      }
    }
    return c.json(await debate(opts, c.req.param("idOrSlug"), { max_rounds: maxRounds }));
  });

  app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

  // Static demo previews: /demos/<slug>/<buildId>/* from <runsDir>/<slug>/<buildId>/dist/, and QA
  // artifacts at /demos/<slug>/<buildId>/__qa/<desktop.png|mobile.png|qa-report.json>.
  if (opts.runsDir) {
    const runsDir = resolve(opts.runsDir);
    const SEG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
    const QA_FILES = new Set(["desktop.png", "mobile.png", "qa-report.json", "dom.txt", "review.json", "review.raw.txt"]);
    app.get("/demos/:slug/:buildId/*", (c) => {
      const { slug, buildId } = c.req.param();
      if (!SEG.test(slug) || !SEG.test(buildId)) return c.text("Demo not found", 404);
      const rest = c.req.path.slice(`/demos/${slug}/${buildId}`.length) || "/";
      const base = join(runsDir, slug, buildId);
      let file: string | null;
      if (rest.startsWith("/__qa/")) {
        const name = rest.slice("/__qa/".length);
        file = QA_FILES.has(name) ? join(base, "qa", name) : null;
      } else {
        file = safeJoin(join(base, "dist"), rest);
        if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
      }
      const qa = rest.startsWith("/__qa/");
      // Through the gate on the app host, a demo page goes to the demo origin (QA artifacts are data and stay).
      if (!qa && demoOrigin && isProxied(c) && servedHost(c) !== demoHost) {
        const q = c.req.url.indexOf("?");
        return c.redirect(`${demoOrigin}${c.req.path}${q >= 0 ? c.req.url.slice(q) : ""}`, 302);
      }
      if (!file || !existsSync(file) || !statSync(file).isFile()) return c.text("Demo not found", 404);
      const headers: Record<string, string> = {
        "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      };
      if (qa) headers["content-security-policy"] = QA_ARTIFACT_CSP;
      // On its own origin a demo is already apart from the app; an opaque sandbox there would make its own assets
      // cross-site requests, which the gate's SameSite=Lax cookie does not reach (platform.md, Access).
      else if (!(demoHost && isProxied(c) && servedHost(c) === demoHost)) headers["content-security-policy"] = DEMO_SANDBOX_CSP;
      return new Response(readFileSync(file), { headers });
    });
    app.get("/demos/:slug/:buildId", (c) => c.redirect(`${c.req.path}/`, 301));
    app.get("/demos/*", (c) => c.text("Demo not found", 404));
  }

  // SPA
  if (opts.webDist && existsSync(join(opts.webDist, "index.html"))) {
    const dist = resolve(opts.webDist);
    const indexHtml = readFileSync(join(dist, "index.html"), "utf8");
    app.use("/*", async (c, next) => {
      await next();
      const p = c.req.path;
      if (p.startsWith("/assets/")) c.header("cache-control", "public, max-age=31536000, immutable");
      else if (p === "/sw.js" || p === "/version.json" || p === "/" || p === "/index.html") c.header("cache-control", "no-cache");
      if (!p.startsWith("/demos/")) c.header("x-frame-options", "SAMEORIGIN");
    });
    app.use("/*", serveStatic({ root: dist }));
    app.get("*", (c) => {
      c.header("cache-control", "no-cache");
      return c.html(indexHtml);
    });
  }

  return app;
}

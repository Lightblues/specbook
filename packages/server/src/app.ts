import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { safeJoin } from "@specbook/runner";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { debate, scoutCapture, type AgoraDeps } from "./agora.ts";
import type { BuildExecutor } from "./executor.ts";
import {
  addComment,
  addFeedback,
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
import { addSpecRevision, createAgentToken, listSpecRevisions, fanOutComment, fanOutFeedback, ideaWithTimeline, listAgentTokens, revokeAgentToken, setOwner } from "./platform.ts";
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
  return v.map((t) => t.trim()).filter(Boolean).slice(0, 20);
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
        status: q.status || undefined,
        source_kind: q.source_kind || undefined,
        q: q.q || undefined,
        limit: intParam(q.limit),
      }),
    );
  });

  app.post("/api/ideas", async (c) => {
    const b = await body(c);
    const idea = await createIdea(db, {
      title: str(b, "title", { required: true, max: 200 })!.trim(),
      slug: str(b, "slug", { max: 60 }),
      summary: str(b, "summary", { max: 2000 }),
      source_url: url(b, "source_url"),
      source_kind: oneOf(b, "source_kind", SOURCE_KINDS),
      spec_md: str(b, "spec_md", { max: 100_000 }),
      status: oneOf(b, "status", IDEA_STATUSES),
      tags: tags(b),
    });
    return c.json(idea, 201);
  });

  app.get("/api/ideas/:idOrSlug", async (c) => c.json(await ideaWithTimeline(db, c.req.param("idOrSlug"))));

  // Spec history with bodies, newest first (read-only: the web UI shows revisions and their diffs).
  app.get("/api/ideas/:idOrSlug/spec-revisions", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    return c.json(await listSpecRevisions(db, idea.id, true));
  });

  app.patch("/api/ideas/:idOrSlug", async (c) => {
    const b = await body(c);
    const title = str(b, "title", { max: 200 });
    if (title !== undefined && !title.trim()) throw new HttpError(400, "title must not be empty");
    const specMd = str(b, "spec_md", { max: 100_000 });
    const before = specMd === undefined ? null : await findIdea(db, c.req.param("idOrSlug"));
    const idea = await updateIdea(db, c.req.param("idOrSlug"), {
      title: title?.trim(),
      slug: str(b, "slug", { max: 60 }),
      summary: str(b, "summary", { max: 2000 }),
      source_url: url(b, "source_url"),
      source_kind: oneOf(b, "source_kind", SOURCE_KINDS),
      spec_md: specMd,
      status: oneOf(b, "status", IDEA_STATUSES),
      tags: tags(b),
    });
    // Every spec write is a revision (§1A); a human edit records itself as one too.
    if (before && specMd !== before.spec_md)
      await addSpecRevision(db, idea.id, { author_type: "human", body_md: specMd!, note: str(b, "note", { max: 500 }) ?? "edited by human" });
    return c.json(idea);
  });

  // Comments
  app.post("/api/ideas/:idOrSlug/comments", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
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
  });

  // Feedback
  app.post("/api/ideas/:idOrSlug/feedback", async (c) => {
    const idea = await findIdea(db, c.req.param("idOrSlug"));
    const b = await body(c);
    if (b.vote !== 1 && b.vote !== -1) throw new HttpError(400, "vote must be 1 or -1");
    const fb = await addFeedback(db, idea, { vote: b.vote, reason: str(b, "reason", { max: 500 }), build_id: str(b, "build_id") });
    // A 👍 on a resident's proposal approves it; any vote lands in the owner's inbox.
    const { approved } = await fanOutFeedback(db, idea.id, fb);
    return c.json({ ...fb, proposal_approved: approved }, 201);
  });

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
  app.route("/api/agent", agentApi({ db, releases: opts.releases ?? null }));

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

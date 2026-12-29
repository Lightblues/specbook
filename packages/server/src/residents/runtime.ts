// The resident runtime (specbook-008, product.md, decision S004): the server wakes resident agents
// itself. A tick looks at every resident (schedule.ts decides), and a wake is one harness run in the
// resident's home (home.ts) with a fresh specbook token in its env, recorded as a `runs` row of kind
// `session` with full audit, then uploaded to etho (etho.ts).
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { adapterFor, buildCleanEnv, emptyUsage, runInGroup, type HarnessAdapter } from "@specbook/runner";
import type { Db } from "../db/index.ts";
import { createAgentToken, listInbox, ownedIdeas } from "../platform.ts";
import type { Agent } from "../store.ts";
import { HttpError } from "../util.ts";
import type { EthoResult, EthoUploader } from "./etho.ts";
import { homeDir, prepareResidentHome } from "./home.ts";
import { decide, DEFAULT_SCHEDULE, type Decision, type FailureClass, type ScheduleConfig, type SessionSummary, type WakeReason } from "./schedule.ts";

export interface ResidentRuntimeOptions {
  db: Db;
  residentsDir: string;
  /** Session logs (prompt, transcript, stderr) live outside the home, so a resident cannot rewrite its own audit. */
  logsDir: string;
  routerBaseUrl: string;
  routerApiKey: string;
  /** Where the resident's CLI reaches the server (loopback). */
  specbookUrl: string;
  skillMd: string;
  cliEntry: string;
  nodeBin?: string;
  schedule?: Partial<ScheduleConfig>;
  timeoutMs?: number;
  maxTurns?: number;
  concurrency?: number;
  tickMs?: number;
  etho?: EthoUploader | null;
  /** Override adapters (tests use a fake harness). */
  adapters?: Record<string, HarnessAdapter>;
  hostEnv?: NodeJS.ProcessEnv;
  /** Extra host variables passed into the session (e.g. PLAYWRIGHT_BROWSERS_PATH for `specbook check`). */
  passEnv?: string[];
  log?: (msg: string) => void;
  now?: () => Date;
}

export interface SessionMeta {
  trigger: WakeReason;
  detail: string;
  inbox: { id: string; kind: string; idea: string | null; summary: string }[];
  session_id: string;
  home: string;
  failure?: FailureClass | null;
  turns?: number | null;
  etho?: EthoResult;
}

const PROVIDER_RE =
  /\b(?:429|500|502|503|504|529)\b|overloaded|rate[ _-]?limit|too many requests|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|socket hang up|network error|stream (?:content )?stall|: provider\b|upstream (?:error|unavailable)|API Error/i;

// A content refusal ends the turn with the provider's safeguard text. It is not bad luck upstream (retrying the
// same session gives the same answer), so it counts like an error and a repeat makes the resident `stuck`.
const REFUSAL_RE = /safeguards? flagged|content (?:policy|filter)|refus(?:ed|al) to/i;

/** A session that ended on the model provider (not on the resident's own work). */
export function isProviderFailure(text: string): boolean {
  return PROVIDER_RE.test(text);
}

export function classifyFailure(r: { timedOut: boolean; aborted: boolean; shutdown: boolean; exitCode: number | null; isError: boolean; text: string }): {
  status: "succeeded" | "failed" | "timeout" | "stopped";
  failure: FailureClass | null;
} {
  if (r.aborted) return r.shutdown ? { status: "failed", failure: "interrupted" } : { status: "stopped", failure: "stopped" };
  if (r.timedOut) return { status: "timeout", failure: "timeout" };
  if (r.exitCode === 0 && !r.isError) return { status: "succeeded", failure: null };
  if (REFUSAL_RE.test(r.text)) return { status: "failed", failure: "refusal" };
  return { status: "failed", failure: isProviderFailure(r.text) ? "provider" : "error" };
}

interface SessionRow {
  id: string;
  started_at: Date;
  finished_at: Date | null;
  status: SessionSummary["status"];
  meta: Partial<SessionMeta>;
}

function tail(path: string, n = 4000): string {
  try {
    const s = readFileSync(path, "utf8");
    return s.slice(-n);
  } catch {
    return "";
  }
}

export class ResidentRuntime {
  private o: ResidentRuntimeOptions;
  private cfg: ScheduleConfig;
  private active = new Map<string, { runId: string; ac: AbortController; done: Promise<void> }>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private stopping = false;
  private uploads = new Set<Promise<unknown>>();
  private log: (m: string) => void;
  private now: () => Date;

  constructor(o: ResidentRuntimeOptions) {
    this.o = o;
    this.cfg = { ...DEFAULT_SCHEDULE, ...Object.fromEntries(Object.entries(o.schedule ?? {}).filter(([, v]) => v !== undefined)) } as ScheduleConfig;
    this.log = o.log ?? ((m) => console.log(m));
    this.now = o.now ?? (() => new Date());
  }

  get schedule(): ScheduleConfig {
    return this.cfg;
  }

  get limits() {
    return { timeoutMs: this.o.timeoutMs ?? 40 * 60_000, maxTurns: this.o.maxTurns ?? 200, concurrency: Math.max(1, this.o.concurrency ?? 2) };
  }

  /** Sessions left running by a previous process are interrupted (not counted); their tokens are revoked. */
  async recover(): Promise<number> {
    const r = await this.o.db.query(
      `UPDATE runs SET status = 'failed', finished_at = now(), summary = coalesce(summary, 'interrupted: server restarted during the session'),
         meta = meta || '{"failure":"interrupted"}'::jsonb
       WHERE kind = 'session' AND status = 'running'`,
    );
    await this.o.db.query(`UPDATE agent_tokens SET revoked_at = now() WHERE name LIKE 'session:%' AND revoked_at IS NULL`);
    return r.rowCount ?? 0;
  }

  start() {
    const ms = this.o.tickMs ?? 60_000;
    this.timer = setInterval(() => void this.tick(), ms);
    this.timer.unref();
    void this.tick();
  }

  async shutdown() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    for (const a of this.active.values()) a.ac.abort();
    await Promise.all([...this.active.values()].map((a) => a.done));
    await Promise.all([...this.uploads]);
  }

  /** Resolves when the resident's current session (if any) and its etho upload have finished. */
  async idle(slug?: string) {
    const list = slug ? [this.active.get(slug)].filter(Boolean) : [...this.active.values()];
    await Promise.all(list.map((a) => a!.done));
    await Promise.all([...this.uploads]);
  }

  private async residents(): Promise<Agent[]> {
    const { rows } = await this.o.db.query<Agent>(`SELECT * FROM agents WHERE role = 'resident' ORDER BY slug`);
    return rows;
  }

  async sessions(agentId: string, limit = 50): Promise<SessionRow[]> {
    const { rows } = await this.o.db.query<SessionRow>(
      `SELECT id, started_at, finished_at, status, meta FROM runs WHERE agent_id = $1 AND kind = 'session' ORDER BY started_at DESC LIMIT $2`,
      [agentId, limit],
    );
    return rows;
  }

  async decision(agent: Agent): Promise<Decision> {
    const sessions = await this.sessions(agent.id);
    const { rows } = await this.o.db.query<{ created_at: Date }>(`SELECT created_at FROM inbox_events WHERE agent_id = $1 AND read_at IS NULL AND actor = 'human'`, [agent.id]);
    return decide(
      {
        enabled: agent.enabled,
        sessions: sessions.map((s) => ({ started_at: s.started_at, finished_at: s.finished_at, status: s.status, failure: s.meta?.failure ?? null, trigger: s.meta?.trigger })),
        unread: rows.map((r) => r.created_at),
      },
      this.now(),
      this.cfg,
    );
  }

  /** One scheduling pass: wake every resident whose decision says so, within the concurrency limit. */
  async tick(): Promise<string[]> {
    if (this.ticking || this.stopping) return [];
    this.ticking = true;
    const started: string[] = [];
    try {
      for (const agent of await this.residents()) {
        if (this.active.size >= this.limits.concurrency) break;
        if (this.active.has(agent.slug)) continue;
        const d = await this.decision(agent);
        if (!d.wake || !d.reason) continue;
        const runId = await this.begin(agent, d.reason, d.detail);
        if (runId) started.push(runId);
      }
    } catch (e) {
      this.log(`residents: tick failed: ${(e as Error).message}`);
    } finally {
      this.ticking = false;
    }
    return started;
  }

  /** A human's wake: ignores the guards except one session at a time and the concurrency limit. */
  async wake(slug: string): Promise<{ run_id: string }> {
    const { rows } = await this.o.db.query<Agent>(`SELECT * FROM agents WHERE slug = $1 AND role = 'resident'`, [slug]);
    const agent = rows[0];
    if (!agent) throw new HttpError(404, `resident not found: ${slug}`);
    if (this.active.has(slug)) throw new HttpError(409, `${slug} is already in a session`);
    if (this.active.size >= this.limits.concurrency) throw new HttpError(409, `${this.active.size} sessions running (max ${this.limits.concurrency})`);
    const runId = await this.begin(agent, "manual", "woken by hand");
    if (!runId) throw new HttpError(409, `${slug} could not start a session`);
    return { run_id: runId };
  }

  /** Stops a running session (process group kill); it is recorded as `stopped` and counts. */
  async stop(slug: string) {
    const a = this.active.get(slug);
    if (!a) throw new HttpError(409, `${slug} has no running session`);
    a.ac.abort();
    await a.done;
    return { run_id: a.runId, stopped: true };
  }

  running(slug: string): string | null {
    return this.active.get(slug)?.runId ?? null;
  }

  private async begin(agent: Agent, trigger: WakeReason, detail: string): Promise<string | null> {
    if (this.active.has(agent.slug)) return null;
    const sessionId = randomUUID();
    const home = homeDir(this.o.residentsDir, agent.slug);
    const inbox = (await listInbox(this.o.db, agent.id, { limit: 100 })) as { id: string; kind: string; idea_slug: string | null; summary: string; actor: string; created_at: Date }[];
    const meta: SessionMeta = {
      trigger,
      detail,
      inbox: inbox.map((e) => ({ id: e.id, kind: e.kind, idea: e.idea_slug, summary: e.summary.slice(0, 200) })),
      session_id: sessionId,
      home,
    };
    const { rows } = await this.o.db.query<{ id: string }>(
      `INSERT INTO runs (agent_id, kind, status, model, harness, profile, etho_session_id, summary, meta)
       VALUES ($1,'session','running',$2,$3,$4,$5,$6,$7) RETURNING id`,
      [agent.id, agent.model, agent.harness, agent.profile, agent.harness === "claude" ? sessionId : null, `${trigger}: ${detail}`, JSON.stringify(meta)],
    );
    const runId = rows[0].id;
    const ac = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((r) => (resolveDone = r));
    this.active.set(agent.slug, { runId, ac, done });
    this.log(`residents: ${agent.slug} wakes (${trigger}: ${detail}), run ${runId}`);
    void this.execute(agent, runId, meta, inbox, ac)
      .catch(async (e) => {
        this.log(`residents: ${agent.slug} session ${runId} crashed: ${(e as Error).message}`);
        await this.o.db
          .query(`UPDATE runs SET status = 'failed', finished_at = now(), summary = $2, meta = meta || '{"failure":"error"}'::jsonb WHERE id = $1 AND status = 'running'`, [
            runId,
            `session setup failed: ${(e as Error).message}`.slice(0, 2000),
          ])
          .catch(() => {});
      })
      .finally(() => {
        this.active.delete(agent.slug);
        resolveDone();
      });
    return runId;
  }

  wakePrompt(agent: Agent, meta: SessionMeta, inbox: { id: string; kind: string; idea_slug: string | null; summary: string; actor: string; created_at: Date }[], owned: { slug: string; title: string; status: string; latest: string | null }[]) {
    const l = this.limits;
    const events = inbox.length
      ? inbox.map((e) => `- \`${e.id}\` ${e.kind} on \`${e.idea_slug ?? "-"}\` by ${e.actor} (${new Date(e.created_at).toISOString()}): ${e.summary}`).join("\n")
      : "- (empty)";
    const ideas = owned.length ? owned.map((i) => `- \`${i.slug}\` [${i.status}] ${i.title}${i.latest ? ` — latest release: ${i.latest}` : " — no release yet"}`).join("\n") : "- (none)";
    return [
      `Specbook session for ${agent.name} (\`${agent.slug}\`). Woken: ${meta.trigger} (${meta.detail}) at ${this.now().toISOString()}.`,
      `Session id: ${meta.session_id}. Limits: ${Math.round(l.timeoutMs / 60_000)} minutes${agent.harness === "claude" ? `, ${l.maxTurns} turns` : ""}; stop well before them.`,
      "",
      `Unread inbox (${inbox.length}):`,
      events,
      "",
      "Your ideas:",
      ideas,
      "",
      "Follow \"Every session\" in your CLAUDE.md/AGENTS.md: read MEMORY.md, handle the inbox (reply with reasons, mark handled events read), then advance one idea if time is left, update MEMORY.md, and finish with a short summary.",
    ].join("\n");
  }

  private async ownedWithLatest(agentId: string) {
    const owned = (await ownedIdeas(this.o.db, agentId)) as { id: string; slug: string; title: string; status: string }[];
    const out: { slug: string; title: string; status: string; latest: string | null }[] = [];
    for (const i of owned) {
      const { rows } = await this.o.db.query<{ status: string; preview_url: string | null; created_at: Date }>(
        `SELECT status, preview_url, created_at FROM builds WHERE idea_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [i.id],
      );
      const b = rows[0];
      out.push({ slug: i.slug, title: i.title, status: i.status, latest: b ? `${b.status} ${new Date(b.created_at).toISOString().slice(0, 16)}Z${b.preview_url ? ` ${b.preview_url}` : ""}` : null });
    }
    return out;
  }

  private async execute(agent: Agent, runId: string, meta: SessionMeta, inbox: Parameters<ResidentRuntime["wakePrompt"]>[2], ac: AbortController) {
    const started = Date.now();
    const db = this.o.db;
    const owned = await this.ownedWithLatest(agent.id);
    const { home } = prepareResidentHome({
      residentsDir: this.o.residentsDir,
      agent,
      owned,
      skillMd: this.o.skillMd,
      cliEntry: this.o.cliEntry,
      nodeBin: this.o.nodeBin ?? process.execPath,
      routerBaseUrl: this.o.routerBaseUrl,
    });
    const logDir = join(this.o.logsDir, agent.slug, runId);
    mkdirSync(logDir, { recursive: true });
    const prompt = this.wakePrompt(agent, meta, inbox, owned);
    writeFileSync(join(logDir, "prompt.md"), prompt);
    const logPath = join(logDir, "run.jsonl");
    const stderrPath = join(logDir, "run.stderr.log");

    const { token, row } = await createAgentToken(db, agent.id, `session:${runId}`);
    const usage = emptyUsage();
    let result: Awaited<ReturnType<typeof runInGroup>> | null = null;
    try {
      const adapter = (this.o.adapters ?? {})[agent.harness] ?? adapterFor(agent.harness);
      const host = this.o.hostEnv ?? process.env;
      const env = buildCleanEnv({
        profile: agent.profile === "vanilla" ? "vanilla" : "configured",
        isolatedHome: home,
        harness: adapter.name,
        model: agent.model,
        routerBaseUrl: this.o.routerBaseUrl,
        routerApiKey: this.o.routerApiKey,
        buildId: `res-${agent.slug}-${runId.slice(0, 8)}`,
        hostEnv: host,
      });
      env.PATH = `${join(home, "bin")}:${env.PATH}`;
      env.SPECBOOK_URL = this.o.specbookUrl;
      env.SPECBOOK_AGENT_TOKEN = token;
      env.SPECBOOK_SESSION_ID = meta.session_id;
      env.SPECBOOK_RESIDENT = agent.slug;
      env.SPECBOOK_RUN_ID = runId;
      for (const k of this.o.passEnv ?? []) if (host[k]) env[k] = host[k]!;
      const args = adapter.args({ prompt, model: agent.model, maxTurns: this.limits.maxTurns, workspaceDir: home });
      if (adapter.name === "claude") args.push("--session-id", meta.session_id);
      result = await runInGroup({
        cmd: adapter.binary,
        args,
        cwd: home,
        env,
        timeoutMs: this.limits.timeoutMs,
        signal: ac.signal,
        stdoutPath: logPath,
        stderrPath,
        onLine: (line) => adapter.parseLine(line, usage),
      });
    } finally {
      await db.query(`UPDATE agent_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [row.id]);
    }

    const text = [usage.resultText ?? "", tail(stderrPath, 2000), result.exitCode === null && !result.timedOut && !result.aborted ? "spawn failed" : ""].join("\n");
    const c = classifyFailure({
      timedOut: result.timedOut,
      aborted: result.aborted,
      shutdown: this.stopping,
      exitCode: result.exitCode,
      isError: usage.isError,
      text,
    });
    const sessionId = usage.sessionId ?? (agent.harness === "claude" ? meta.session_id : null);
    const summary =
      c.status === "succeeded"
        ? (usage.resultText ?? "session finished").slice(0, 2000)
        : `${c.failure}: ${(usage.resultText || tail(stderrPath, 600) || `exit ${result.exitCode}`).trim().slice(0, 1800)}`;
    await db.query(
      `UPDATE runs SET status = $2, exit_code = $3, log_path = $4, summary = $5, etho_session_id = $6, tokens = $7, cost_usd = $8,
         duration_ms = $9, finished_at = now(), meta = meta || $10::jsonb
       WHERE id = $1`,
      [runId, c.status, result.exitCode, logPath, summary, sessionId, usage.tokens, usage.costUsd, Date.now() - started, JSON.stringify({ failure: c.failure, turns: usage.turns })],
    );
    // Codex picks its own thread id; releases made in the session recorded SPECBOOK_SESSION_ID, so point them at the real one.
    if (sessionId && sessionId !== meta.session_id)
      await db.query(`UPDATE builds SET etho_session_id = $2 WHERE etho_session_id = $1`, [meta.session_id, sessionId]);
    this.log(`residents: ${agent.slug} session ${runId} ${c.status}${c.failure ? ` (${c.failure})` : ""} in ${Math.round((Date.now() - started) / 1000)}s`);

    if (this.o.etho) {
      const p = this.o.etho
        .upload({ home, harness: agent.harness, sessionId, slug: agent.slug })
        .then(async (r) => {
          writeFileSync(join(logDir, "etho.json"), JSON.stringify(r, null, 2));
          await db.query(`UPDATE runs SET meta = meta || $2::jsonb, etho_session_id = coalesce(etho_session_id, $3) WHERE id = $1`, [runId, JSON.stringify({ etho: r }), r.session_id]);
          if (r.error) this.log(`residents: ${agent.slug} etho: ${r.error}`);
        })
        .catch((e) => this.log(`residents: ${agent.slug} etho upload failed: ${(e as Error).message}`));
      this.uploads.add(p);
      void p.finally(() => this.uploads.delete(p));
    }
  }
}

// ---------- status (API) ----------

export interface ResidentStatusRow {
  slug: string;
  name: string;
  model: string;
  harness: string;
  profile: string;
  enabled: boolean;
  status: Decision["status"];
  detail: string;
  next_at: Date | null;
  stuck: boolean;
  backoff_until: Date | null;
  running_run_id: string | null;
  unread: number;
  owned: { slug: string; title: string; status: string }[];
  sessions_today: number;
  spend: { day: string; sessions: number; tokens: number; cost_usd: number }[];
  last_session: { id: string; status: string; trigger: string | null; started_at: Date; finished_at: Date | null; summary: string | null; etho_session_id: string | null } | null;
}

export async function residentStatus(db: Db, runtime: ResidentRuntime | null, agent: Agent): Promise<ResidentStatusRow> {
  const d = runtime
    ? await runtime.decision(agent)
    : ({ status: agent.enabled ? "idle" : "disabled", detail: "no resident runtime in this server", next_at: null, stuck: false, backoff_until: null, counted_today: 0 } as Decision);
  const unread = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM inbox_events WHERE agent_id = $1 AND read_at IS NULL`, [agent.id]);
  const owned = (await ownedIdeas(db, agent.id)) as { slug: string; title: string; status: string }[];
  const spend = await db.query<{ day: string; sessions: number; tokens: string | null; cost_usd: string | null }>(
    `SELECT to_char(date_trunc('day', started_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, count(*)::int AS sessions,
            sum(tokens)::text AS tokens, sum(cost_usd)::text AS cost_usd
     FROM runs WHERE agent_id = $1 AND kind = 'session' AND started_at > now() - interval '7 days'
     GROUP BY 1 ORDER BY 1 DESC`,
    [agent.id],
  );
  const last = await db.query(
    `SELECT id, status, meta->>'trigger' AS trigger, started_at, finished_at, summary, etho_session_id FROM runs
     WHERE agent_id = $1 AND kind = 'session' ORDER BY started_at DESC LIMIT 1`,
    [agent.id],
  );
  return {
    slug: agent.slug,
    name: agent.name,
    model: agent.model,
    harness: agent.harness,
    profile: agent.profile,
    enabled: agent.enabled,
    status: d.status,
    detail: d.detail,
    next_at: d.next_at,
    stuck: d.stuck,
    backoff_until: d.backoff_until,
    running_run_id: runtime?.running(agent.slug) ?? null,
    unread: unread.rows[0].n,
    owned: owned.map((i) => ({ slug: i.slug, title: i.title, status: i.status })),
    sessions_today: d.counted_today,
    spend: spend.rows.map((r) => ({ day: r.day, sessions: r.sessions, tokens: Number(r.tokens ?? 0), cost_usd: Number(r.cost_usd ?? 0) })),
    last_session: (last.rows[0] as ResidentStatusRow["last_session"]) ?? null,
  };
}

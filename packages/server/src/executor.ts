// In-process build queue: bounded concurrency, cancel by AbortController (the runner kills the
// harness's process group), and atomic Postgres transitions for builds, runs and ideas.
import type { BuildJob, BuildResult, RunnerBackend, RunnerProfile } from "@specbook/runner";
import type { Db } from "./db/index.ts";
import { HttpError } from "./util.ts";

export interface ExecutorOptions {
  db: Db;
  runner: RunnerBackend;
  concurrency?: number;
  log?: (msg: string) => void;
}

interface BuildRow {
  id: string;
  idea_id: string;
  agent_id: string | null;
  model: string;
  harness: string;
  profile: RunnerProfile;
  status: string;
  slug: string;
  title: string;
  spec_md: string;
  summary: string;
  system_prompt: string | null;
}

const ACTIVE = ["queued", "running", "qa"];

export class BuildExecutor {
  private db: Db;
  private runner: RunnerBackend;
  private concurrency: number;
  private log: (msg: string) => void;
  private pending: string[] = [];
  private active = new Map<string, AbortController>();
  private settled = new Map<string, Promise<void>>();
  private resolvers = new Map<string, () => void>();

  constructor(o: ExecutorOptions) {
    this.db = o.db;
    this.runner = o.runner;
    this.concurrency = Math.max(1, o.concurrency ?? 2);
    this.log = o.log ?? ((m) => console.log(m));
  }

  get runnerName() {
    return this.runner.name;
  }

  stats() {
    return { running: this.active.size, queued: this.pending.length, concurrency: this.concurrency };
  }

  /** Builds left `running`/`qa` by a previous process cannot be resumed: mark them failed. Re-queue `queued`. */
  async recover(): Promise<{ failed: number; requeued: number }> {
    const failed = await this.db.query<{ id: string }>(
      `UPDATE builds SET status = 'failed', finished_at = now(),
         qa_report_json = coalesce(qa_report_json, '{"pass":false,"failures":["server restarted during the build"]}'::jsonb)
       WHERE status IN ('running','qa') RETURNING id`,
    );
    await this.db.query(
      `UPDATE runs SET status = 'failed', summary = coalesce(summary, 'server restarted during the build'), finished_at = now()
       WHERE kind = 'build' AND status = 'running'`,
    );
    const queued = await this.db.query<{ id: string }>(`SELECT id FROM builds WHERE status = 'queued' ORDER BY created_at`);
    for (const r of queued.rows) this.enqueue(r.id);
    return { failed: failed.rowCount ?? 0, requeued: queued.rows.length };
  }

  /** Resolves when the build has finished (or immediately if it is not tracked). */
  wait(buildId: string): Promise<void> {
    return this.settled.get(buildId) ?? Promise.resolve();
  }

  enqueue(buildId: string) {
    if (this.settled.has(buildId)) return;
    this.settled.set(buildId, new Promise<void>((ok) => this.resolvers.set(buildId, ok)));
    this.pending.push(buildId);
    this.pump();
  }

  /** Cancels a queued or running build. Throws 409 when it already finished. */
  async cancel(buildId: string): Promise<{ id: string; status: string; was: string }> {
    const { rows } = await this.db.query<{ status: string }>(`SELECT status FROM builds WHERE id = $1`, [buildId]);
    if (!rows[0]) throw new HttpError(404, `build not found: ${buildId}`);
    const was = rows[0].status;
    if (!ACTIVE.includes(was)) throw new HttpError(409, `build already finished (${was})`);
    const ac = this.active.get(buildId);
    if (ac) {
      ac.abort();
      await this.wait(buildId);
    } else {
      this.pending = this.pending.filter((id) => id !== buildId);
      await this.db.query(
        `UPDATE builds SET status = 'failed', finished_at = now(),
           qa_report_json = '{"pass":false,"failures":["cancelled before start"]}'::jsonb
         WHERE id = $1 AND status = 'queued'`,
        [buildId],
      );
      await this.restoreIdeaStatus(buildId);
      this.done(buildId);
    }
    const after = await this.db.query<{ status: string }>(`SELECT status FROM builds WHERE id = $1`, [buildId]);
    return { id: buildId, status: after.rows[0].status, was };
  }

  /** Stops every running build (server shutdown). */
  async shutdown() {
    this.pending = [];
    for (const ac of this.active.values()) ac.abort();
    await Promise.all([...this.active.keys()].map((id) => this.wait(id)));
  }

  private done(buildId: string) {
    this.resolvers.get(buildId)?.();
    this.resolvers.delete(buildId);
    this.settled.delete(buildId);
  }

  private pump() {
    while (this.active.size < this.concurrency && this.pending.length) {
      const id = this.pending.shift()!;
      const ac = new AbortController();
      this.active.set(id, ac);
      void this.execute(id, ac)
        .catch((e) => this.log(`build ${id}: executor error: ${(e as Error).message}`))
        .finally(() => {
          this.active.delete(id);
          this.done(id);
          this.pump();
        });
    }
  }

  private async execute(buildId: string, ac: AbortController) {
    const { rows } = await this.db.query<BuildRow>(
      `SELECT b.id, b.idea_id, b.agent_id, b.model, b.harness, b.profile, b.status,
              i.slug, i.title, i.spec_md, i.summary, a.system_prompt
       FROM builds b JOIN ideas i ON i.id = b.idea_id LEFT JOIN agents a ON a.id = b.agent_id
       WHERE b.id = $1`,
      [buildId],
    );
    const b = rows[0];
    if (!b || b.status !== "queued") return;

    // queued -> running, plus the build's run row and the idea's status, in one transaction.
    const client = await this.db.connect();
    let runId: string;
    try {
      await client.query("BEGIN");
      const upd = await client.query(`UPDATE builds SET status = 'running' WHERE id = $1 AND status = 'queued'`, [buildId]);
      if (upd.rowCount !== 1) {
        await client.query("ROLLBACK");
        return;
      }
      const run = await client.query<{ id: string }>(
        `INSERT INTO runs (agent_id, idea_id, build_id, kind, status, model, harness, profile)
         VALUES ($1,$2,$3,'build','running',$4,$5,$6) RETURNING id`,
        [b.agent_id, b.idea_id, buildId, b.model, b.harness, b.profile],
      );
      runId = run.rows[0].id;
      await client.query(`UPDATE ideas SET status = 'building', updated_at = now() WHERE id = $1 AND status NOT IN ('graduated','archived')`, [b.idea_id]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    const spec = b.spec_md.trim() ? b.spec_md : `# ${b.title}\n\n${b.summary}`;
    const job: BuildJob = {
      buildId,
      ideaSlug: b.slug,
      ideaTitle: b.title,
      specMd: spec,
      model: b.model,
      harness: b.harness,
      profile: b.profile,
      systemPrompt: b.system_prompt || undefined,
    };
    let result: BuildResult;
    try {
      result = await this.runner.run(job, {
        signal: ac.signal,
        onPhase: async (phase) => {
          await this.db.query(`UPDATE builds SET status = $2 WHERE id = $1 AND status IN ('running','qa')`, [buildId, phase]);
        },
      });
    } catch (e) {
      result = {
        outcome: "failed",
        live: false,
        exitCode: null,
        summary: `runner threw: ${(e as Error).message}`,
        workspaceDir: "",
        logPath: "",
        gitCommit: null,
        previewUrl: null,
        qa: null,
        usage: { sessionId: null, turns: null, tokens: null, costUsd: null, isError: true, resultText: null },
        durationMs: 0,
      };
    }
    await this.finish(buildId, runId, b.idea_id, result);
    this.log(`build ${buildId} (${b.slug}): ${result.outcome}${result.live ? " live" : ""} in ${Math.round(result.durationMs / 1000)}s`);
  }

  private async finish(buildId: string, runId: string, ideaId: string, r: BuildResult) {
    const qaJson = r.qa ?? { pass: false, failures: [r.summary] };
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE builds SET status = $2, qa_pass = $3, qa_report_json = $4, workspace_dir = $5, git_commit = $6,
           preview_url = $7, etho_session_id = $8, turns = $9, tokens = $10, cost_usd = $11, duration_ms = $12, finished_at = now()
         WHERE id = $1`,
        [
          buildId,
          r.live ? "live" : "failed",
          r.qa ? r.qa.pass : null,
          JSON.stringify(qaJson),
          r.workspaceDir || null,
          r.gitCommit,
          r.previewUrl,
          r.usage.sessionId,
          r.usage.turns,
          r.usage.tokens,
          r.usage.costUsd,
          r.durationMs,
        ],
      );
      await client.query(
        `UPDATE runs SET status = $2, exit_code = $3, log_path = $4, summary = $5, etho_session_id = $6, tokens = $7,
           cost_usd = $8, duration_ms = $9, finished_at = now()
         WHERE id = $1`,
        [runId, r.outcome, r.exitCode, r.logPath || null, r.summary.slice(0, 2000), r.usage.sessionId, r.usage.tokens, r.usage.costUsd, r.durationMs],
      );
      await setIdeaStatusAfterBuild(client, ideaId);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  private async restoreIdeaStatus(buildId: string) {
    const { rows } = await this.db.query<{ idea_id: string }>(`SELECT idea_id FROM builds WHERE id = $1`, [buildId]);
    if (rows[0]) await setIdeaStatusAfterBuild(this.db, rows[0].idea_id);
  }
}

/**
 * After a build ends: `building` while another build of the idea is still active, `live` when any
 * build of it is live, else `shortlisted` (the idea itself did not fail; that build did).
 * Ideas already `graduated` or `archived` keep their status.
 */
async function setIdeaStatusAfterBuild(q: Pick<Db, "query">, ideaId: string) {
  await q.query(
    `UPDATE ideas SET updated_at = now(), status = CASE
       WHEN EXISTS (SELECT 1 FROM builds WHERE idea_id = $1 AND status IN ('queued','running','qa')) THEN 'building'
       WHEN EXISTS (SELECT 1 FROM builds WHERE idea_id = $1 AND status = 'live') THEN 'live'
       ELSE 'shortlisted' END
     WHERE id = $1 AND status NOT IN ('graduated','archived')`,
    [ideaId],
  );
}

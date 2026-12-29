// In-process build queue: bounded concurrency, cancel by AbortController (the runner kills the
// harness's process group), and atomic Postgres transitions for builds, runs and ideas.
// The QA gate has two layers: the runner's deterministic smoke (plus the SPEC.md guard), then the
// cross-model review here (review.ts). A build is `live` only when every layer that ran passed.
import { join } from "node:path";
import type { BuildJob, BuildResult, QaReport, RebuildParent, RunnerBackend, RunnerProfile } from "@specbook/runner";
import type { Db } from "./db/index.ts";
import type { Llm } from "./llm.ts";
import { crossModelReview, reviewFailures, type ReviewReport } from "./review.ts";
import { HttpError } from "./util.ts";

export interface ExecutorOptions {
  db: Db;
  runner: RunnerBackend;
  /** Model access for the cross-model review (layer 2). Without it the review is recorded as skipped. */
  llm?: Llm | null;
  /** Reviewer models to fall back to when the QA agent shares the builder's family. */
  qaFallbacks?: string[];
  concurrency?: number;
  log?: (msg: string) => void;
}

/**
 * What lands in builds.qa_report_json. `pass` is the gate's decision (= builds.qa_pass):
 *   gate "smoke+review": smoke and review both passed;
 *   gate "smoke_only":   the review was skipped (no model access or no enabled QA agent), so the
 *                        build went live on the deterministic smoke alone; the UI flags it.
 */
export interface GateReport {
  pass: boolean;
  gate: "smoke+review" | "smoke_only" | "none";
  failures: string[];
  smoke: QaReport | null;
  review: ReviewReport | { status: "not_run"; reason: string };
  checked_at: string;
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
  parent_build_id: string | null;
  rebuild_instructions: string | null;
}

interface QaAgentRow {
  id: string;
  slug: string;
  model: string;
  system_prompt: string;
}

const ACTIVE = ["queued", "running", "qa"];

export class BuildExecutor {
  private db: Db;
  private runner: RunnerBackend;
  private llm: Llm | null;
  private qaFallbacks: string[] | undefined;
  private concurrency: number;
  private log: (msg: string) => void;
  private pending: string[] = [];
  private active = new Map<string, AbortController>();
  private settled = new Map<string, Promise<void>>();
  private resolvers = new Map<string, () => void>();

  constructor(o: ExecutorOptions) {
    this.db = o.db;
    this.runner = o.runner;
    this.llm = o.llm ?? null;
    this.qaFallbacks = o.qaFallbacks;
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
       WHERE kind IN ('build','qa','release') AND status = 'running' AND build_id IS NOT NULL`,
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
              b.parent_build_id, b.rebuild_instructions, i.slug, i.title, i.spec_md, i.summary, a.system_prompt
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
    let parent: RebuildParent | undefined;
    if (b.parent_build_id) {
      try {
        parent = await this.parentFor(b.parent_build_id, b.rebuild_instructions);
      } catch (e) {
        const result = failedResult(`rebuild: ${(e as Error).message}`);
        await this.finish(buildId, runId, b.idea_id, result, gateReport(result, notRun("the build did not start")));
        return;
      }
    }
    const job: BuildJob = {
      buildId,
      ideaSlug: b.slug,
      ideaTitle: b.title,
      specMd: spec,
      model: b.model,
      harness: b.harness,
      profile: b.profile,
      systemPrompt: b.system_prompt || undefined,
      parent,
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
      result = failedResult(`runner threw: ${(e as Error).message}`);
    }

    // Layer 2: only after the harness finished and the smoke + SPEC.md guard passed.
    let review: GateReport["review"] = notRun(result.qa ? "deterministic smoke failed" : "the build did not reach QA");
    if (result.live && result.qa && !ac.signal.aborted) {
      review = await this.review(b, result, ac.signal);
      if (ac.signal.aborted) result = { ...result, outcome: "stopped", live: false, summary: "cancelled during cross-model review" };
      else if (review.status === "passed" || review.status === "skipped") result = { ...result, live: true };
      else
        result = {
          ...result,
          outcome: "failed",
          live: false,
          summary: `QA review failed: ${review.reason ?? "no verdict"}`.slice(0, 1000),
        };
    }
    await this.finish(buildId, runId, b.idea_id, result, gateReport(result, review));
    this.log(`build ${buildId} (${b.slug}): ${result.outcome}${result.live ? " live" : ""} in ${Math.round(result.durationMs / 1000)}s`);
  }

  /** The rebuild's starting point and the problems it has to fix, from the parent build. */
  private async parentFor(parentId: string, instructions: string | null): Promise<RebuildParent> {
    const { rows } = await this.db.query<{ id: string; git_commit: string | null; qa_report_json: Partial<GateReport> | null }>(
      `SELECT id, git_commit, qa_report_json FROM builds WHERE id = $1`,
      [parentId],
    );
    const p = rows[0];
    if (!p) throw new Error(`parent build ${parentId} no longer exists`);
    if (!p.git_commit) throw new Error(`parent build ${parentId} has no workspace commit`);
    return { buildId: p.id, gitCommit: p.git_commit, feedback: parentFeedback(p.qa_report_json), instructions };
  }

  /** Runs the cross-model review and records it as a `runs` row of kind `qa`. */
  private async review(b: BuildRow, result: BuildResult, signal: AbortSignal): Promise<ReviewReport> {
    return reviewBuild(this.db, {
      llm: this.llm,
      qaFallbacks: this.qaFallbacks,
      ideaId: b.idea_id,
      buildId: b.id,
      builderModel: b.model,
      runDir: result.runDir,
      smoke: result.qa!,
      changeRequest: b.parent_build_id ? b.rebuild_instructions : null,
      signal,
      log: this.log,
    });
  }

  private async finish(buildId: string, runId: string, ideaId: string, r: BuildResult, gate: GateReport) {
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
          r.qa ? gate.pass : null,
          JSON.stringify(gate),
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

export interface ReviewBuildInput {
  llm: Llm | null;
  qaFallbacks?: string[];
  ideaId: string;
  buildId: string;
  builderModel: string;
  /** <runsDir>/<slug>/<buildId>/ with SPEC.md and qa/ */
  runDir: string;
  smoke: QaReport;
  changeRequest: string | null;
  signal?: AbortSignal;
  log?: (msg: string) => void;
}

/**
 * Layer 2 for one build: picks the first enabled QA agent, runs the cross-model review and records it as a
 * `runs` row of kind `qa` (model actually used, tokens, cost, duration, request id). Never throws for a review
 * failure: an exception becomes an `error` report. Shared by the executor (gate) and releases (advisory).
 */
export async function reviewBuild(db: Db, i: ReviewBuildInput): Promise<ReviewReport & { qa_agent_id: string | null }> {
  const qa = await db.query<QaAgentRow>(
    `SELECT id, slug, model, system_prompt FROM agents WHERE role = 'qa' AND enabled ORDER BY created_at LIMIT 1`,
  );
  const agent = qa.rows[0] ?? null;
  const started = Date.now();
  const runRow = await db.query<{ id: string }>(
    `INSERT INTO runs (agent_id, idea_id, build_id, kind, status, model, harness, profile)
     VALUES ($1,$2,$3,'qa','running',$4,'llm','vanilla') RETURNING id`,
    [agent?.id ?? null, i.ideaId, i.buildId, agent?.model ?? null],
  );
  const runId = runRow.rows[0].id;
  let rep: ReviewReport;
  try {
    rep = await crossModelReview({
      llm: i.llm,
      qaAgent: agent,
      builderModel: i.builderModel,
      runDir: i.runDir,
      smoke: i.smoke,
      changeRequest: i.changeRequest,
      fallbacks: i.qaFallbacks,
      signal: i.signal,
    });
  } catch (e) {
    rep = {
      status: "error",
      pass: false,
      reason: `review threw: ${(e as Error).message}`,
      qa_agent: agent?.slug ?? null,
      model: null,
      model_choice: null,
      builder_model: i.builderModel,
      verdict: null,
      raw_reply: null,
      tokens: null,
      cost_usd: null,
      request_id: null,
      duration_ms: Date.now() - started,
      checked_at: new Date().toISOString(),
    };
  }
  // A review that produced a verdict (pass or fail) is a succeeded run; the verdict is in the summary.
  const status = i.signal?.aborted ? "stopped" : rep.status === "error" ? "failed" : "succeeded";
  const v = rep.verdict;
  const summary =
    rep.status === "passed" || rep.status === "failed"
      ? `${rep.status === "passed" ? "PASS" : "FAIL"} (${v!.blockers.length} blockers, ${v!.majors.length} majors) ${v!.summary}`
      : `${rep.status}: ${rep.reason ?? ""}`;
  await db.query(
    `UPDATE runs SET status = $2, summary = $3, model = coalesce($4, model), tokens = $5, cost_usd = $6, duration_ms = $7,
       log_path = $8, etho_session_id = $9, finished_at = now() WHERE id = $1`,
    [
      runId,
      status,
      summary.slice(0, 2000),
      rep.model,
      rep.tokens,
      rep.cost_usd,
      rep.duration_ms,
      i.runDir ? join(i.runDir, "qa", "review.json") : null,
      rep.request_id,
    ],
  );
  if (rep.model_choice?.fallback) i.log?.(`build ${i.buildId}: QA model fallback: ${rep.model_choice.reason}`);
  return { ...rep, qa_agent_id: agent?.id ?? null };
}

function failedResult(summary: string): BuildResult {
  return {
    outcome: "failed",
    live: false,
    exitCode: null,
    summary,
    runDir: "",
    workspaceDir: "",
    logPath: "",
    gitCommit: null,
    previewUrl: null,
    qa: null,
    usage: { sessionId: null, turns: null, tokens: null, costUsd: null, isError: true, resultText: null },
    durationMs: 0,
  };
}

function notRun(reason: string): GateReport["review"] {
  return { status: "not_run", reason };
}

function gateReport(r: BuildResult, review: GateReport["review"]): GateReport {
  const smoke = r.qa;
  const failures = smoke ? [...smoke.failures] : [r.summary];
  if (review.status !== "not_run") failures.push(...reviewFailures(review));
  if (r.outcome === "stopped" && !failures.length) failures.push(r.summary);
  const reviewOk = review.status === "passed" || review.status === "skipped";
  return {
    pass: Boolean(smoke?.pass) && reviewOk && r.live,
    gate: !smoke ? "none" : review.status === "skipped" ? "smoke_only" : "smoke+review",
    failures,
    smoke,
    review,
    checked_at: new Date().toISOString(),
  };
}

/** The parent's problems for the rebuild prompt: its gate failures, then the reviewer's majors. */
export function parentFeedback(report: Partial<GateReport> | null): string[] {
  if (!report) return [];
  const out = [...(report.failures ?? [])];
  const review = report.review as ReviewReport | undefined;
  for (const m of review?.verdict?.majors ?? []) out.push(`review major: ${m}`);
  return [...new Set(out)].slice(0, 30);
}

/**
 * After a build ends: `building` while another build of the idea is still active, `live` when any
 * build of it is live, else `shortlisted` (the idea itself did not fail; that build did).
 * Ideas already `graduated` or `archived` keep their status.
 */
export async function setIdeaStatusAfterBuild(q: Pick<Db, "query">, ideaId: string) {
  await q.query(
    `UPDATE ideas SET updated_at = now(), status = CASE
       WHEN EXISTS (SELECT 1 FROM builds WHERE idea_id = $1 AND status IN ('queued','running','qa')) THEN 'building'
       WHEN EXISTS (SELECT 1 FROM builds WHERE idea_id = $1 AND status = 'live') THEN 'live'
       ELSE 'shortlisted' END
     WHERE id = $1 AND status NOT IN ('graduated','archived')`,
    [ideaId],
  );
}

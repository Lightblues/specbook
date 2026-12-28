import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { emptyUsage, type BuildJob, type BuildResult, type RunHooks, type RunnerBackend } from "@specbook/runner";
import { seedAgents, type Db } from "../src/db/index.ts";
import { BuildExecutor } from "../src/executor.ts";
import { client, freshDb, testDatabaseUrl } from "./helpers.ts";

const url = testDatabaseUrl();

/** Fake runner: behaviour chosen per idea title; "slow" waits for cancel. */
class FakeRunner implements RunnerBackend {
  readonly name = "fake";
  jobs: BuildJob[] = [];
  private runsDir: string;
  constructor(runsDir: string) {
    this.runsDir = runsDir;
  }
  async run(job: BuildJob, hooks: RunHooks = {}): Promise<BuildResult> {
    this.jobs.push(job);
    const runDir = join(this.runsDir, job.ideaSlug, job.buildId);
    const base = {
      runDir,
      exitCode: 0,
      workspaceDir: `/ws/${job.buildId}`,
      logPath: `/ws/${job.buildId}/run.jsonl`,
      gitCommit: "a".repeat(40),
      usage: { ...emptyUsage(), sessionId: `sess-${job.buildId.slice(0, 8)}`, turns: 4, tokens: 1234, costUsd: 0.25 },
      durationMs: 1500,
    };
    await hooks.onPhase?.("running");
    if (job.ideaTitle.startsWith("Slow")) {
      await new Promise<void>((ok) => hooks.signal?.addEventListener("abort", () => ok(), { once: true }));
      return { ...base, outcome: "stopped", live: false, exitCode: null, summary: "cancelled; process group killed", previewUrl: null, qa: null };
    }
    await hooks.onPhase?.("qa");
    if (job.ideaTitle.startsWith("Broken")) {
      const qa = { pass: false, checked_at: "", dist_dir: "", failures: ["desktop: blank render"], viewports: [] };
      return { ...base, outcome: "failed", live: false, summary: "QA smoke failed: desktop: blank render", previewUrl: `/demos/${job.ideaSlug}/${job.buildId}/`, qa };
    }
    const dist = join(this.runsDir, job.ideaSlug, job.buildId, "dist");
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, "index.html"), "<h1>live</h1>");
    mkdirSync(join(this.runsDir, job.ideaSlug, job.buildId, "qa"), { recursive: true });
    writeFileSync(join(this.runsDir, job.ideaSlug, job.buildId, "qa", "qa-report.json"), '{"pass":true}');
    const qa = { pass: true, checked_at: "", dist_dir: dist, failures: [], viewports: [] };
    return { ...base, outcome: "succeeded", live: true, summary: "built", previewUrl: `/demos/${job.ideaSlug}/${job.buildId}/`, qa };
  }
}

describe("build lifecycle against specbook_test", { skip: url ? false : "no SPECBOOK_TEST_DATABASE_URL" }, () => {
  let db: Db;
  let runsDir: string;
  let runner: FakeRunner;
  let executor: BuildExecutor;

  before(async () => {
    db = await freshDb(url!);
    await seedAgents(db);
    runsDir = mkdtempSync(join(tmpdir(), "specbook-runs-"));
    runner = new FakeRunner(runsDir);
    executor = new BuildExecutor({ db, runner, concurrency: 2, log: () => {} });
  });
  after(async () => {
    await executor?.shutdown();
    await db?.end();
  });

  test("run: false only queues; no executor only queues", async () => {
    const { call } = client({ db, llm: null, sonar: null, executor });
    const idea = (await call("POST", "/api/ideas", { title: "Queue Only", spec_md: "# spec" })).json;
    const b = await call("POST", `/api/ideas/${idea.slug}/builds`, { run: false });
    assert.equal(b.status, 201);
    assert.equal(b.json.executing, false);
    assert.equal(b.json.status, "queued");
    assert.equal((await call("GET", `/api/ideas/${idea.slug}`)).json.status, "captured");
    assert.equal(runner.jobs.length, 0);
    const plain = client({ db, llm: null, sonar: null });
    assert.equal((await plain.call("POST", `/api/ideas/${idea.slug}/builds`, {})).json.executing, false);
    assert.equal((await plain.call("POST", `/api/builds/${b.json.id}/cancel`)).status, 503);
  });

  test("queued -> running -> qa -> live writes builds, runs and idea status with full audit", async () => {
    const { call } = client({ db, llm: null, sonar: null, executor, runsDir });
    const idea = (await call("POST", "/api/ideas", { title: "Good Demo", spec_md: "# Good" })).json;
    const b = await call("POST", `/api/ideas/${idea.slug}/builds`, {});
    assert.equal(b.json.executing, true);
    assert.equal((await call("GET", `/api/ideas/${idea.slug}`)).json.status, "building");
    await executor.wait(b.json.id);
    const build = (await call("GET", `/api/builds/${b.json.id}`)).json;
    assert.equal(build.status, "live");
    assert.equal(build.qa_pass, true);
    assert.equal(build.preview_url, `/demos/good-demo/${b.json.id}/`);
    assert.equal(build.git_commit, "a".repeat(40));
    assert.equal(build.etho_session_id, `sess-${b.json.id.slice(0, 8)}`);
    assert.equal(build.turns, 4);
    assert.equal(String(build.tokens), "1234");
    assert.equal(Number(build.cost_usd), 0.25);
    assert.equal(String(build.duration_ms), "1500");
    assert.ok(build.finished_at);
    const detail = (await call("GET", `/api/ideas/${idea.slug}`)).json;
    assert.equal(detail.status, "live");
    const run = detail.runs.find((r: any) => r.build_id === b.json.id && r.kind === "build");
    assert.equal(run.kind, "build");
    assert.equal(run.status, "succeeded");
    assert.equal(run.model, "claude-opus-5.5");
    assert.equal(run.harness, "claude");
    assert.equal(run.profile, "vanilla");
    assert.equal(run.etho_session_id, build.etho_session_id);
    assert.equal(run.log_path, `/ws/${b.json.id}/run.jsonl`);
    assert.equal(runner.jobs.at(-1)!.specMd, "# Good");
    // The demo and its QA artifacts are served.
    const demo = await call("GET", build.preview_url);
    assert.equal(demo.status, 200);
    assert.equal(demo.text, "<h1>live</h1>");
    assert.equal((await call("GET", `${build.preview_url}__qa/qa-report.json`)).json.pass, true);
    assert.equal((await call("GET", `${build.preview_url}__qa/../../../etc/passwd`)).status, 404);
    assert.equal((await call("GET", `${build.preview_url}__qa/other.txt`)).status, 404);
  });

  test("QA failure marks the build failed with its report; the idea falls back to shortlisted", async () => {
    const { call } = client({ db, llm: null, sonar: null, executor });
    const idea = (await call("POST", "/api/ideas", { title: "Broken Demo" })).json;
    const b = await call("POST", `/api/ideas/${idea.slug}/builds`, {});
    await executor.wait(b.json.id);
    const build = (await call("GET", `/api/builds/${b.json.id}`)).json;
    assert.equal(build.status, "failed");
    assert.equal(build.qa_pass, false);
    assert.deepEqual(build.qa_report_json.failures, ["desktop: blank render"]);
    assert.equal((await call("GET", `/api/ideas/${idea.slug}`)).json.status, "shortlisted");
    const runs = (await call("GET", `/api/runs?idea=${idea.slug}`)).json;
    assert.equal(runs.filter((r: any) => r.kind === "qa").length, 0, "no review after a failed smoke");
    assert.equal(runs[0].status, "failed");
    assert.match(runs[0].summary, /QA smoke failed/);
    assert.equal(build.qa_report_json.review.status, "not_run");
    // A spec-less idea is built from its title and summary.
    assert.match(runner.jobs.at(-1)!.specMd, /^# Broken Demo/);
  });

  test("cancel stops a running build and a queued one; a finished build is 409", async () => {
    const { call } = client({ db, llm: null, sonar: null, executor });
    const idea = (await call("POST", "/api/ideas", { title: "Slow Demo" })).json;
    const a = (await call("POST", `/api/ideas/${idea.slug}/builds`, {})).json;
    const b2 = (await call("POST", `/api/ideas/${idea.slug}/builds`, {})).json;
    const c3 = (await call("POST", `/api/ideas/${idea.slug}/builds`, {})).json; // beyond concurrency 2: stays queued
    for (let i = 0; i < 50 && (await call("GET", `/api/builds/${a.id}`)).json.status !== "running"; i++) await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(executor.stats().running, 2);
    assert.equal(executor.stats().queued, 1);

    const queuedCancel = await call("POST", `/api/builds/${c3.id}/cancel`);
    assert.equal(queuedCancel.status, 200);
    assert.equal(queuedCancel.json.was, "queued");
    assert.equal(queuedCancel.json.status, "failed");

    const runningCancel = await call("POST", `/api/builds/${a.id}/cancel`);
    assert.equal(runningCancel.json.was, "running");
    assert.equal(runningCancel.json.status, "failed");
    const runs = (await call("GET", `/api/runs?idea=${idea.slug}`)).json;
    assert.equal(runs.find((r: any) => r.build_id === a.id && r.kind === "build").status, "stopped");
    assert.equal((await call("GET", `/api/ideas/${idea.slug}`)).json.status, "building"); // b2 still running

    await call("POST", `/api/builds/${b2.id}/cancel`);
    assert.equal((await call("GET", `/api/ideas/${idea.slug}`)).json.status, "shortlisted");
    assert.equal((await call("POST", `/api/builds/${a.id}/cancel`)).status, 409);
    assert.equal((await call("POST", `/api/builds/00000000-0000-0000-0000-000000000000/cancel`)).status, 404);
    assert.equal((await call("POST", `/api/builds/not-a-uuid/cancel`)).status, 404);
  });

  test("recover fails builds orphaned mid-run and re-queues queued ones", async () => {
    const { call } = client({ db, llm: null, sonar: null });
    const idea = (await call("POST", "/api/ideas", { title: "Good Recovery" })).json;
    const orphan = (await call("POST", `/api/ideas/${idea.slug}/builds`, {})).json;
    const waiting = (await call("POST", `/api/ideas/${idea.slug}/builds`, {})).json;
    await db.query(`UPDATE builds SET status = 'running' WHERE id = $1`, [orphan.id]);
    const ex = new BuildExecutor({ db, runner, concurrency: 1, log: () => {} });
    const r = await ex.recover();
    assert.ok(r.failed >= 1);
    assert.ok(r.requeued >= 1);
    await ex.wait(waiting.id);
    assert.equal((await call("GET", `/api/builds/${orphan.id}`)).json.status, "failed");
    assert.equal((await call("GET", `/api/builds/${waiting.id}`)).json.status, "live");
    await ex.shutdown();
  });
});

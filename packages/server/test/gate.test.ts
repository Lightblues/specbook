import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { emptyUsage, type BuildJob, type BuildResult, type RunHooks, type RunnerBackend } from "@specbook/runner";
import { seedAgents, type Db } from "../src/db/index.ts";
import { BuildExecutor, parentFeedback } from "../src/executor.ts";
import type { Llm, LlmInput } from "../src/llm.ts";
import { chooseQaModel, modelFamily, parseVerdict, verdictPasses } from "../src/review.ts";
import { parseRebuildCommand } from "../src/store.ts";
import { client, freshDb, testDatabaseUrl } from "./helpers.ts";

const url = testDatabaseUrl();

const PASS = { pass: true, summary: "ok", blockers: [], majors: [], minors: [], scores: { spec_coverage: 8, functionality: 8, visual_quality: 7, mobile: 7 }, checks: [] };
const BLOCKED = { ...PASS, pass: false, blockers: ["the timer never starts"], majors: ["mobile layout overflows"] };

// ---------- pure units ----------

describe("different-model rule", () => {
  test("families", () => {
    assert.equal(modelFamily("claude-opus-5.5"), "anthropic");
    assert.equal(modelFamily("cbi/claude-sonnet-5.5"), "anthropic");
    assert.equal(modelFamily("gpt-6-astra"), "openai");
    assert.equal(modelFamily("deepseek-v4.1-flash"), "deepseek");
    assert.equal(modelFamily("gemini-3.5-flash"), "google");
  });

  test("uses the QA agent's model when it is another family", () => {
    const c = chooseQaModel("claude-opus-5.5", "gpt-6-astra");
    assert.deepEqual([c.model, c.fallback], ["gpt-6-astra", false]);
  });

  test("never the builder's model or family; falls back and records why", () => {
    const same = chooseQaModel("gpt-6-astra", "gpt-6-astra");
    assert.equal(same.model, "claude-sonnet-5.5");
    assert.equal(same.fallback, true);
    assert.match(same.reason, /builder's family/);
    // Same family, different model (opus builder, sonnet reviewer) is not independent either.
    const fam = chooseQaModel("claude-opus-5.5", "claude-sonnet-5.5");
    assert.equal(fam.model, "gpt-6-astra");
    assert.equal(chooseQaModel("cbi/gpt-6-astra", "").model, "claude-sonnet-5.5");
    for (const builder of ["claude-opus-5.5", "gpt-6-astra", "deepseek-v4.1-flash", "claude-sonnet-5.5"])
      for (const qa of ["claude-opus-5.5", "gpt-6-astra", "claude-sonnet-5.5", "", "deepseek-v4.1-flash"]) {
        const m = chooseQaModel(builder, qa).model;
        assert.notEqual(m, builder);
        assert.notEqual(modelFamily(m), modelFamily(builder), `${builder} reviewed by ${m}`);
      }
  });

  test("throws when no fallback qualifies (the gate then fails closed)", () => {
    assert.throws(() => chooseQaModel("gpt-6-astra", "gpt-6-astra", ["gpt-6-astra", "cbi/gpt-6-mini"]), /no QA model outside/);
  });
});

describe("verdict parsing", () => {
  test("accepts a fenced verdict with prose around it", () => {
    const v = parseVerdict("Here you go:\n```json\n" + JSON.stringify(PASS) + "\n```");
    assert.equal(verdictPasses(v), true);
  });

  test("pass=true with a blocker does not pass the gate", () => {
    assert.equal(verdictPasses(parseVerdict(JSON.stringify({ ...PASS, blockers: ["broken"] }))), false);
    assert.equal(verdictPasses(parseVerdict(JSON.stringify(BLOCKED))), false);
  });

  test("rejects incomplete or malformed verdicts", () => {
    for (const bad of [
      "looks good to me!",
      "{not json",
      JSON.stringify({ ...PASS, pass: "yes" }),
      JSON.stringify({ ...PASS, blockers: undefined }),
      JSON.stringify({ ...PASS, blockers: "none" }),
      JSON.stringify({ ...PASS, scores: { spec_coverage: 8 } }),
      JSON.stringify({ ...PASS, scores: { ...PASS.scores, mobile: 42 } }),
      JSON.stringify({ ...PASS, checks: [{ item: "x", status: "fine" }] }),
      JSON.stringify([PASS]),
    ])
      assert.throws(() => parseVerdict(bad), Error, bad);
  });

  test("/rebuild command", () => {
    assert.deepEqual(parseRebuildCommand("/rebuild make the buttons bigger"), { instructions: "make the buttons bigger" });
    assert.deepEqual(parseRebuildCommand("  /REBUILD\n\nmulti\nline"), { instructions: "multi\nline" });
    assert.deepEqual(parseRebuildCommand("/rebuild"), { instructions: "" });
    assert.equal(parseRebuildCommand("please /rebuild"), null);
    assert.equal(parseRebuildCommand("/rebuilding things"), null);
  });

  test("parent feedback carries gate failures and reviewer majors", () => {
    const fb = parentFeedback({ failures: ["review blocker: x"], review: { status: "failed", verdict: { majors: ["y"] } } as never });
    assert.deepEqual(fb, ["review blocker: x", "review major: y"]);
  });
});

// ---------- gate + rebuilds against specbook_test ----------

/** Writes the artifacts LocalRunner would (SPEC.md, screenshots, DOM dump) and passes the smoke unless told otherwise. */
class ArtifactRunner implements RunnerBackend {
  readonly name = "fake";
  jobs: BuildJob[] = [];
  smokePass = true;
  /** When set, a build waits for it before finishing (to observe an active build). */
  hold: Promise<void> | null = null;
  private runsDir: string;
  constructor(runsDir: string) {
    this.runsDir = runsDir;
  }
  async run(job: BuildJob, hooks: RunHooks = {}): Promise<BuildResult> {
    this.jobs.push(job);
    const runDir = join(this.runsDir, job.ideaSlug, job.buildId);
    const qaDir = join(runDir, "qa");
    mkdirSync(qaDir, { recursive: true });
    mkdirSync(join(runDir, "dist"), { recursive: true });
    writeFileSync(join(runDir, "SPEC.md"), job.specMd);
    writeFileSync(join(runDir, "dist", "index.html"), "<h1>demo</h1>");
    writeFileSync(join(qaDir, "desktop.png"), Buffer.from("desktop-png"));
    writeFileSync(join(qaDir, "mobile.png"), Buffer.from("mobile-png"));
    writeFileSync(join(qaDir, "dom.txt"), "title: demo\nvisible text:\nStart timer");
    await hooks.onPhase?.("running");
    if (this.hold) await this.hold;
    await hooks.onPhase?.("qa");
    const qa = {
      pass: this.smokePass,
      checked_at: "",
      dist_dir: join(runDir, "dist"),
      failures: this.smokePass ? [] : ["desktop: blank render"],
      viewports: [],
      dom_file: "dom.txt",
    };
    return {
      outcome: this.smokePass ? "succeeded" : "failed",
      live: this.smokePass,
      exitCode: 0,
      summary: this.smokePass ? "built" : "QA smoke failed: desktop: blank render",
      runDir,
      workspaceDir: join(runDir, "workspace"),
      logPath: join(runDir, "run.jsonl"),
      gitCommit: (job.parent ? "c" : "b").repeat(40),
      previewUrl: `/demos/${job.ideaSlug}/${job.buildId}/`,
      qa,
      usage: { ...emptyUsage(), sessionId: `sess-${job.buildId.slice(0, 8)}`, turns: 5, tokens: 1000, costUsd: 0.5 },
      durationMs: 2000,
    };
  }
}

type Reply = string | Error;
class ScriptedLlm implements Llm {
  calls: LlmInput[] = [];
  next: Reply = JSON.stringify(PASS);
  async complete(input: LlmInput) {
    this.calls.push(input);
    if (this.next instanceof Error) throw this.next;
    return { text: this.next, model: input.model, tokens: 777, costUsd: 0.03, requestId: "req-1" };
  }
}

describe("QA gate and rebuilds against specbook_test", { skip: url ? false : "no SPECBOOK_TEST_DATABASE_URL" }, () => {
  let db: Db;
  let runsDir: string;
  let runner: ArtifactRunner;
  let llm: ScriptedLlm;
  let executor: BuildExecutor;
  let call: ReturnType<typeof client>["call"];

  before(async () => {
    db = await freshDb(url!);
    await seedAgents(db);
    runsDir = mkdtempSync(join(tmpdir(), "specbook-gate-"));
    runner = new ArtifactRunner(runsDir);
    llm = new ScriptedLlm();
    executor = new BuildExecutor({ db, runner, llm, log: () => {} });
    call = client({ db, llm: null, sonar: null, executor, runsDir, autoRebuildCap: 2 }).call;
  });
  beforeEach(() => {
    runner.smokePass = true;
    llm.next = JSON.stringify(PASS);
  });
  after(async () => {
    await executor?.shutdown();
    await db?.end();
  });

  const build = async (title: string, extra: Record<string, unknown> = {}) => {
    const idea = (await call("POST", "/api/ideas", { title, spec_md: `# ${title}\n\n## Acceptance checks\n- a timer starts on click\n- works on mobile` })).json;
    const b = (await call("POST", `/api/ideas/${idea.slug}/builds`, extra)).json;
    await executor.wait(b.id);
    return { idea, build: (await call("GET", `/api/builds/${b.id}`)).json };
  };
  const qaRuns = async (buildId: string) => (await db.query(`SELECT * FROM runs WHERE build_id = $1 AND kind = 'qa'`, [buildId])).rows;

  test("smoke + passing review -> live; the review is a qa run with model, tokens, cost, duration", async () => {
    const { build: b } = await build("Timer Pass");
    assert.equal(b.status, "live");
    assert.equal(b.qa_pass, true);
    const rep = b.qa_report_json;
    assert.equal(rep.gate, "smoke+review");
    assert.equal(rep.smoke.pass, true);
    assert.equal(rep.review.status, "passed");
    assert.equal(rep.review.model, "gpt-6-astra");
    assert.equal(rep.review.builder_model, "claude-opus-5.5");
    assert.equal(rep.review.verdict.scores.functionality, 8);
    const call0 = llm.calls.at(-1)!;
    assert.equal(call0.model, "gpt-6-astra");
    assert.deepEqual(call0.images!.map((i) => Buffer.from(i.base64, "base64").toString()), ["desktop-png", "mobile-png"]);
    assert.match(call0.user, /## SPEC\.md\n# Timer Pass/);
    assert.match(call0.user, /Start timer/);
    const [run] = await qaRuns(b.id);
    assert.equal(run.status, "succeeded");
    assert.equal(run.model, "gpt-6-astra");
    assert.equal(String(run.tokens), "777");
    assert.equal(Number(run.cost_usd), 0.03);
    assert.ok(Number(run.duration_ms) >= 0);
    assert.equal(run.etho_session_id, "req-1");
    assert.match(run.summary, /^PASS/);
    assert.ok(existsSync(join(runsDir, b.idea_slug, b.id, "qa", "review.json")));
    assert.equal((await call("GET", `${b.preview_url}__qa/review.json`)).json.status, "passed");
  });

  test("a blocker verdict fails the build with the report", async () => {
    llm.next = "```json\n" + JSON.stringify(BLOCKED) + "\n```";
    const { idea, build: b } = await build("Timer Blocked");
    assert.equal(b.status, "failed");
    assert.equal(b.qa_pass, false);
    assert.equal(b.qa_report_json.review.status, "failed");
    assert.deepEqual(b.qa_report_json.failures, ["review blocker: the timer never starts"]);
    assert.deepEqual(b.qa_report_json.review.verdict.majors, ["mobile layout overflows"]);
    assert.equal((await call("GET", `/api/ideas/${idea.slug}`)).json.status, "shortlisted");
    const buildRun = (await db.query(`SELECT * FROM runs WHERE build_id = $1 AND kind = 'build'`, [b.id])).rows[0];
    assert.equal(buildRun.status, "failed");
    assert.match(buildRun.summary, /QA review failed: 1 blocker/);
    assert.equal((await qaRuns(b.id))[0].status, "succeeded");
  });

  test("pass=true that still lists a blocker fails", async () => {
    llm.next = JSON.stringify({ ...PASS, blockers: ["no mobile layout"] });
    const { build: b } = await build("Timer Contradiction");
    assert.equal(b.status, "failed");
    assert.equal(b.qa_pass, false);
  });

  test("an unparseable verdict fails closed", async () => {
    llm.next = "The demo looks great, ship it!";
    const { build: b } = await build("Timer Prose");
    assert.equal(b.status, "failed");
    assert.equal(b.qa_pass, false);
    assert.equal(b.qa_report_json.review.status, "error");
    assert.match(b.qa_report_json.failures[0], /unparseable QA verdict/);
    assert.equal((await qaRuns(b.id))[0].status, "failed");
    assert.ok(existsSync(join(runsDir, b.idea_slug, b.id, "qa", "review.raw.txt")));
  });

  test("a failed QA model call fails closed", async () => {
    llm.next = new Error("model call failed: HTTP 503 cbia/gpt-6-astra: provider");
    const { build: b } = await build("Timer Provider Down");
    assert.equal(b.status, "failed");
    assert.equal(b.qa_pass, false);
    assert.match(b.qa_report_json.failures[0], /QA call failed: model call failed: HTTP 503/);
    const [run] = await qaRuns(b.id);
    assert.equal(run.status, "failed");
  });

  test("QA never uses the builder's model: a gpt builder is reviewed by the claude fallback", async () => {
    const { build: b } = await build("Timer Gpt Builder", { model: "gpt-6-astra", harness: "codex" });
    assert.equal(b.status, "live");
    assert.equal(llm.calls.at(-1)!.model, "claude-sonnet-5.5");
    assert.equal(b.qa_report_json.review.model_choice.fallback, true);
    assert.equal((await qaRuns(b.id))[0].model, "claude-sonnet-5.5");
  });

  test("no review after a failed smoke; no QA agent -> skipped and documented as smoke_only", async () => {
    runner.smokePass = false;
    const n = llm.calls.length;
    const { build: failed } = await build("Timer Blank");
    assert.equal(llm.calls.length, n);
    assert.equal(failed.status, "failed");
    assert.equal(failed.qa_report_json.review.status, "not_run");
    assert.equal((await qaRuns(failed.id)).length, 0);

    runner.smokePass = true;
    await db.query(`UPDATE agents SET enabled = false WHERE role = 'qa'`);
    try {
      const { build: b } = await build("Timer No Qa");
      assert.equal(b.status, "live");
      assert.equal(b.qa_pass, true);
      assert.equal(b.qa_report_json.gate, "smoke_only");
      assert.equal(b.qa_report_json.review.status, "skipped");
      assert.equal((await qaRuns(b.id))[0].status, "succeeded");
      assert.match((await qaRuns(b.id))[0].summary, /^skipped/);
    } finally {
      await db.query(`UPDATE agents SET enabled = true WHERE role = 'qa'`);
    }
  });

  test("POST /api/builds/:id/rebuild: lineage, parent feedback and instructions in the job, full gate again", async () => {
    llm.next = JSON.stringify(BLOCKED);
    const { idea, build: parent } = await build("Timer Rebuild");
    assert.equal(parent.status, "failed");
    llm.next = JSON.stringify({ ...PASS, change_request: "addressed" });
    const r = await call("POST", `/api/builds/${parent.id}/rebuild`, { instructions: "make the start button bigger" });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.parent_build_id, parent.id);
    assert.equal(r.json.trigger, "rebuild");
    assert.equal(r.json.model, parent.model);
    await executor.wait(r.json.id);
    const child = (await call("GET", `/api/builds/${r.json.id}`)).json;
    assert.equal(child.status, "live");
    assert.equal(child.parent_build_id, parent.id);
    assert.equal(child.rebuild_instructions, "make the start button bigger");
    assert.equal(child.qa_report_json.review.verdict.change_request, "addressed");
    const job = runner.jobs.at(-1)!;
    assert.equal(job.buildId, child.id);
    assert.deepEqual(job.parent, {
      buildId: parent.id,
      gitCommit: "b".repeat(40),
      feedback: ["review blocker: the timer never starts", "review major: mobile layout overflows"],
      instructions: "make the start button bigger",
    });
    assert.match(llm.calls.at(-1)!.user, /Change request for this rebuild\nmake the start button bigger/);
    // The idea detail exposes the lineage.
    const detail = (await call("GET", `/api/ideas/${idea.slug}`)).json;
    assert.equal(detail.builds.find((x: any) => x.id === child.id).parent_build_id, parent.id);
    // Errors: unknown build, still-active build, malformed body, foreign comment id.
    assert.equal((await call("POST", `/api/builds/00000000-0000-0000-0000-000000000000/rebuild`, {})).status, 404);
    assert.equal((await call("POST", `/api/builds/${parent.id}/rebuild`, "[1]")).status, 400);
    assert.equal((await call("POST", `/api/builds/${parent.id}/rebuild`, { comment_id: "00000000-0000-0000-0000-000000000000" })).status, 400);
    const queued = (await call("POST", `/api/builds/${child.id}/rebuild`, { run: false })).json;
    const busy = await call("POST", `/api/builds/${child.id}/rebuild`, {});
    assert.equal(busy.status, 409);
    assert.match(busy.json.error, /active/);
    assert.equal((await call("POST", `/api/builds/${queued.id}/rebuild`, {})).status, 409);
    await call("POST", `/api/builds/${queued.id}/cancel`);
  });

  test("a parent without a workspace commit cannot be rebuilt", async () => {
    const { build: b } = await build("Timer No Commit");
    await db.query(`UPDATE builds SET git_commit = NULL WHERE id = $1`, [b.id]);
    const r = await call("POST", `/api/builds/${b.id}/rebuild`, {});
    assert.equal(r.status, 409);
    assert.match(r.json.error, /no workspace commit/);
  });

  test("/rebuild comment: queues a rebuild of the latest build, records the comment, and is capped per idea", async () => {
    const { idea, build: first } = await build("Timer Comments");
    let release!: () => void;
    let c1Id = "";
    runner.hold = new Promise<void>((ok) => (release = ok));
    try {
      const c1 = (await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "/rebuild add a reset button" })).json;
      assert.equal(c1.rebuild.parent_build_id, first.id);
      assert.equal(c1.rebuild.trigger_comment_id, c1.id);
      assert.equal(c1.rebuild.trigger, "comment");
      assert.equal(c1.rebuild.rebuild_instructions, "add a reset button");
      assert.equal(c1.rebuild.executing, true);
      // One active build per idea: a second /rebuild while it runs is refused (the comment is still saved).
      const busy = (await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "/rebuild again" })).json;
      assert.match(busy.rebuild.error, /another build of this idea is active/);
      assert.ok(busy.id);
      runner.hold = null;
      release();
      await executor.wait(c1.rebuild.id);
      c1Id = c1.rebuild.id;
    } finally {
      runner.hold = null;
      release();
    }
    const c1 = { rebuild: { id: c1Id } };
    assert.equal(runner.jobs.at(-1)!.parent!.instructions, "add a reset button");

    // An ordinary comment does not trigger anything.
    const plain = (await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "nice demo" })).json;
    assert.equal(plain.rebuild, undefined);

    // Agent comments: QA and Critic may request a change; others may not. Each counts against the cap (2 here).
    const agents = (await call("GET", "/api/agents")).json;
    const id = (slug: string) => agents.find((a: any) => a.slug === slug).id;
    const scout = (await call("POST", `/api/ideas/${idea.slug}/comments`, { author_type: "agent", agent_id: id("scout"), body_md: "/rebuild please" })).json;
    assert.match(scout.rebuild.error, /only human, QA or Critic/);
    const critic = (await call("POST", `/api/ideas/${idea.slug}/comments`, { author_type: "agent", agent_id: id("critic"), body_md: "/rebuild the mobile view overflows" })).json;
    assert.equal(critic.rebuild.trigger, "agent");
    assert.equal(critic.rebuild.parent_build_id, c1.rebuild.id, "continues from the latest build");
    await executor.wait(critic.rebuild.id);
    const capped = (await call("POST", `/api/ideas/${idea.slug}/comments`, { author_type: "agent", agent_id: id("qa-cross-model"), body_md: "/rebuild once more" })).json;
    assert.match(capped.rebuild.error, /automatic rebuild cap reached for this idea \(2\/2\)/);
    const human = (await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "/rebuild one more" })).json;
    assert.match(human.rebuild.error, /cap reached/);
    // The button is not capped.
    const manual = await call("POST", `/api/builds/${critic.rebuild.id}/rebuild`, {});
    assert.equal(manual.status, 201);
    await executor.wait(manual.json.id);
    const n = await db.query(`SELECT trigger, count(*)::int AS n FROM builds WHERE idea_id = $1 GROUP BY trigger ORDER BY trigger`, [idea.id]);
    assert.deepEqual(n.rows, [
      { trigger: "agent", n: 1 },
      { trigger: "comment", n: 1 },
      { trigger: "manual", n: 1 },
      { trigger: "rebuild", n: 1 },
    ]);
  });

  test("/rebuild on an idea without builds is reported, not an error", async () => {
    const idea = (await call("POST", "/api/ideas", { title: "Never Built" })).json;
    const c = await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "/rebuild" });
    assert.equal(c.status, 201);
    assert.match(c.json.rebuild.error, /no build to rebuild/);
  });

  test("review artifacts on disk record the verdict without the raw reply", async () => {
    const { build: b } = await build("Timer Artifacts");
    const review = JSON.parse(readFileSync(join(runsDir, b.idea_slug, b.id, "qa", "review.json"), "utf8"));
    assert.equal(review.status, "passed");
    assert.equal(review.raw_reply, undefined);
  });
});

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { migrate, openDb, seedAgents, type Db } from "../src/db/index.ts";
import { nextDebateRound } from "../src/store.ts";
import { extractJson, slugify } from "../src/util.ts";
import { client, fakeLlm, fakeSonar, freshDb, testDatabaseUrl } from "./helpers.ts";

const url = testDatabaseUrl();

test("openDb refuses to run without a URL", () => {
  assert.throws(() => openDb(undefined), /database URL is required/);
});

test("slugify and extractJson", () => {
  assert.equal(slugify("  Hello, World! v2 "), "hello-world-v2");
  assert.equal(slugify("中文"), "idea");
  assert.deepEqual(extractJson('sure:\n```json\n{"a":[1]}\n```'), { a: [1] });
  assert.deepEqual(extractJson('prefix {"b":2} suffix'), { b: 2 });
  // a fenced reply whose string value itself contains ``` fences (Scout spec_md, seen 2026-12-28)
  const inner = { ideas: [{ title: "T", spec_md: "## Run\n```bash\nnpm run dev\n```\nok" }] };
  assert.deepEqual(extractJson("```json\n" + JSON.stringify(inner) + "\n```"), inner);
});

test("nextDebateRound caps autonomous rounds since the last human comment", () => {
  const s = (current: number, last_human_round: number, current_has_agent: boolean, agent_rounds_since_human: number) => ({
    current,
    last_human_round,
    current_has_agent,
    agent_rounds_since_human,
  });
  assert.equal(nextDebateRound(s(0, 0, false, 0), 2), 1);
  assert.equal(nextDebateRound(s(1, 0, true, 1), 2), 2);
  assert.equal(nextDebateRound(s(2, 0, true, 2), 2), null);
  assert.equal(nextDebateRound(s(3, 3, false, 0), 2), 3);
});

describe("against specbook_test", { skip: url ? false : "no SPECBOOK_TEST_DATABASE_URL" }, () => {
  let db: Db;
  let runsDir: string;
  let webDist: string;

  before(async () => {
    db = await freshDb(url!);
    await seedAgents(db);
    runsDir = mkdtempSync(join(tmpdir(), "specbook-runs-"));
    mkdirSync(join(runsDir, "demo-idea", "b1", "dist"), { recursive: true });
    writeFileSync(join(runsDir, "demo-idea", "b1", "dist", "index.html"), "<h1>demo</h1>");
    webDist = mkdtempSync(join(tmpdir(), "specbook-web-"));
    writeFileSync(join(webDist, "index.html"), "<!doctype html><div id=root></div>");
  });
  after(async () => {
    await db?.end();
  });

  test("migration is idempotent and seeding runs once", async () => {
    await migrate(db);
    await migrate(db);
    const { rows } = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    for (const t of ["agents", "builds", "comments", "feedback", "ideas", "runs"]) assert.ok(rows.some((r) => r.table_name === t), t);
    assert.equal(await seedAgents(db), 0);
    const agents = await db.query<{ slug: string }>(`SELECT slug FROM agents ORDER BY slug`);
    assert.deepEqual(
      agents.rows.map((r) => r.slug),
      ["architect", "builder-vanilla-opus", "critic", "qa-cross-model", "scout"],
    );
  });

  test("health, SPA fallback and demo serving", async () => {
    const { call } = client({ db, llm: null, sonar: null, runsDir, webDist });
    assert.deepEqual((await call("GET", "/health")).json, { ok: true, db: "ok", commit: null });
    const spa = await call("GET", "/ideas/anything");
    assert.equal(spa.status, 200);
    assert.match(spa.text, /id=root/);
    const demo = await call("GET", "/demos/demo-idea/b1/");
    assert.equal(demo.status, 200);
    assert.match(demo.text, /demo/);
    assert.equal((await call("GET", "/demos/demo-idea/missing/")).status, 404);
    for (const p of ["/demos/../../etc/passwd", "/demos/demo-idea/%2e%2e/%2e%2e/%2e%2e/etc/passwd", "/demos/demo-idea/b1/..%2f..%2f..%2fetc/passwd"])
      assert.doesNotMatch((await call("GET", p)).text, /root:/, p);
    assert.equal((await call("GET", "/api/nope")).status, 404);
  });

  test("ideas CRUD, filters and status transitions", async () => {
    const { call } = client({ db, llm: null, sonar: null });
    const a = await call("POST", "/api/ideas", { title: "Pixel Garden", summary: "grow pixels", tags: ["toy"] });
    assert.equal(a.status, 201);
    assert.equal(a.json.slug, "pixel-garden");
    assert.equal(a.json.status, "captured");
    const b = await call("POST", "/api/ideas", { title: "Pixel Garden", source_url: "https://github.com/x/y", source_kind: "github" });
    assert.equal(b.json.slug, "pixel-garden-2");
    assert.equal((await call("POST", "/api/ideas", { title: "dup", source_url: "https://github.com/x/y" })).status, 409);
    assert.equal((await call("POST", "/api/ideas", { title: "" })).status, 400);
    assert.equal((await call("POST", "/api/ideas", { title: "x", status: "bogus" })).status, 400);
    assert.equal((await call("POST", "/api/ideas", { title: "x", source_url: "javascript:alert(1)" })).status, 400);
    assert.equal((await call("POST", "/api/ideas", "not json")).status, 400);

    assert.equal((await call("GET", "/api/ideas?source_kind=github")).json.length, 1);
    assert.equal((await call("GET", "/api/ideas?q=grow")).json[0].slug, "pixel-garden");
    assert.equal((await call("GET", "/api/ideas?q=100%25")).json.length, 0);

    const p = await call("PATCH", "/api/ideas/pixel-garden", { status: "shortlisted", spec_md: "## Goal\nGrow." });
    assert.equal(p.json.status, "shortlisted");
    assert.equal((await call("PATCH", `/api/ideas/${a.json.id}`, { status: "nope" })).status, 400);
    assert.equal((await call("GET", "/api/ideas?status=shortlisted")).json.length, 1);

    const d = await call("GET", `/api/ideas/${a.json.id}`);
    assert.equal(d.json.spec_md, "## Goal\nGrow.");
    assert.deepEqual(d.json.comments, []);
    assert.deepEqual(d.json.builds, []);
    assert.equal((await call("GET", "/api/ideas/does-not-exist")).status, 404);

    // explicit slug on create, and a rename while nothing points at the idea
    assert.equal((await call("POST", "/api/ideas", { title: "某个中文点子", slug: "my-toy" })).json.slug, "my-toy");
    assert.equal((await call("POST", "/api/ideas", { title: "y", slug: "my-toy" })).status, 409);
    assert.equal((await call("POST", "/api/ideas", { title: "y", slug: "Bad Slug" })).status, 400);
    assert.equal((await call("PATCH", "/api/ideas/my-toy", { slug: "pixel-garden" })).status, 409);
    const r = await call("PATCH", "/api/ideas/my-toy", { slug: "toy-renamed" });
    assert.equal(r.json.slug, "toy-renamed");
    await db.query(`INSERT INTO builds (idea_id, model, harness, profile) VALUES ($1, 'm', 'claude', 'vanilla')`, [r.json.id]);
    assert.equal((await call("PATCH", "/api/ideas/toy-renamed", { slug: "again" })).status, 409);
  });

  test("comments track rounds: human opens a new round, agents stay in it", async () => {
    const { call } = client({ db, llm: null, sonar: null });
    const idea = (await call("POST", "/api/ideas", { title: "Round Robin" })).json;
    const critic = (await call("GET", "/api/agents")).json.find((x: { slug: string }) => x.slug === "critic");

    const a1 = await call("POST", `/api/ideas/${idea.slug}/comments`, { author_type: "agent", agent_id: critic.id, body_md: "first" });
    assert.equal(a1.json.round, 1);
    const h1 = await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "human says" });
    assert.equal(h1.json.round, 2);
    assert.equal(h1.json.author_type, "human");
    const a2 = await call("POST", `/api/ideas/${idea.slug}/comments`, {
      author_type: "agent",
      agent_id: "critic",
      parent_id: h1.json.id,
      body_md: "reply",
    });
    assert.equal(a2.json.round, 2);
    assert.equal(a2.json.parent_id, h1.json.id);
    const h2 = await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "again" });
    assert.equal(h2.json.round, 3);

    assert.equal((await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "x", round: 9 })).status, 400);
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/comments`, { author_type: "agent", body_md: "x" })).status, 400);
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "" })).status, 400);
    const other = (await call("POST", "/api/ideas", { title: "Other" })).json;
    assert.equal((await call("POST", `/api/ideas/${other.slug}/comments`, { body_md: "x", parent_id: h1.json.id })).status, 400);

    const d = (await call("GET", `/api/ideas/${idea.slug}`)).json;
    assert.equal(d.comments.length, 4);
    assert.equal(d.comments[0].agent_role, "critic");
    assert.equal(d.round.current, 3);
    assert.equal(d.round.last_human_round, 3);
  });

  test("feedback updates score and summary", async () => {
    const { call } = client({ db, llm: null, sonar: null });
    const idea = (await call("POST", "/api/ideas", { title: "Votable" })).json;
    await call("POST", `/api/ideas/${idea.slug}/feedback`, { vote: 1, reason: "fun" });
    await call("POST", `/api/ideas/${idea.slug}/feedback`, { vote: 1 });
    const r = await call("POST", `/api/ideas/${idea.slug}/feedback`, { vote: -1, reason: "too big" });
    assert.equal(r.status, 201);
    assert.equal(r.json.idea_score, 1);
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/feedback`, { vote: 2 })).status, 400);
    const d = (await call("GET", `/api/ideas/${idea.slug}`)).json;
    assert.equal(d.score, 1);
    assert.equal(d.feedback.up, 2);
    assert.equal(d.feedback.down, 1);
    assert.equal(d.feedback.recent.length, 2);
  });

  test("builds queue with the default builder or an explicit model x harness x profile", async () => {
    const { call } = client({ db, llm: null, sonar: null });
    const idea = (await call("POST", "/api/ideas", { title: "Buildable" })).json;
    const b1 = await call("POST", `/api/ideas/${idea.slug}/builds`, {});
    assert.equal(b1.status, 201);
    assert.equal(b1.json.status, "queued");
    assert.equal(b1.json.model, "claude-opus-5.5");
    assert.equal(b1.json.harness, "claude");
    assert.equal(b1.json.profile, "vanilla");
    const b2 = await call("POST", `/api/ideas/${idea.slug}/builds`, { model: "gpt-6-astra", harness: "codex", profile: "configured" });
    assert.equal(b2.json.harness, "codex");
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/builds`, { harness: "vim" })).status, 400);
    const list = (await call("GET", `/api/builds?idea=${idea.slug}`)).json;
    assert.equal(list.length, 2);
    assert.equal(list[0].idea_slug, "buildable");
    const fb = await call("POST", `/api/ideas/${idea.slug}/feedback`, { vote: 1, build_id: b2.json.id });
    assert.equal(fb.json.build_id, b2.json.id);
    assert.equal((await call("GET", `/api/ideas/${idea.slug}`)).json.builds.length, 2);
  });

  test("agents CRUD", async () => {
    const { call } = client({ db, llm: null, sonar: null });
    const created = await call("POST", "/api/agents", { name: "Critic Two", role: "critic", model: "gpt-6-astra", harness: "script" });
    assert.equal(created.status, 201);
    assert.equal(created.json.slug, "critic-two");
    assert.equal((await call("POST", "/api/agents", { name: "Critic Two", role: "critic" })).status, 409);
    assert.equal((await call("POST", "/api/agents", { name: "Bad", role: "boss" })).status, 400);
    const p = await call("PATCH", `/api/agents/${created.json.id}`, { memory_md: "- likes tiny tools", enabled: false, profile: "configured" });
    assert.equal(p.json.memory_md, "- likes tiny tools");
    assert.equal(p.json.enabled, false);
    assert.equal(p.json.profile, "configured");
    assert.equal((await call("PATCH", "/api/agents/critic", { enabled: "yes" })).status, 400);
    assert.equal((await call("PATCH", "/api/agents/nobody", { enabled: true })).status, 404);
    const all = (await call("GET", "/api/agents")).json;
    assert.equal(all[0].role, "scout");
  });

  test("agora endpoints report missing model access", async () => {
    const { call } = client({ db, llm: null, sonar: null });
    const idea = (await call("POST", "/api/ideas", { title: "No Model" })).json;
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/debate`)).status, 503);
    assert.equal((await call("POST", "/api/agora/scout", { query: "x" })).status, 503);
  });

  test("scout reflects on feedback, gathers via sonar and publishes deduplicated ideas", async () => {
    const llm = fakeLlm((_s, user) => {
      if (user.startsWith("REFLECT")) return "- prefers tiny playful tools";
      return JSON.stringify({
        ideas: [
          { title: "Offline QR Studio", summary: "QR codes offline", source_url: "https://news.ycombinator.com/item?id=1", tags: ["tool"], spec_md: "## Goal\nQR" },
          { title: "Repo Radar", summary: "watch repos", source_url: "https://github.com/x/y", spec_md: "## Goal\nRadar" },
        ],
      });
    });
    const sonar = fakeSonar([{ title: "Show HN", link: "https://news.ycombinator.com/item?id=1", snippet: "QR" }]);
    const { call } = client({ db, llm, sonar });
    const r = await call("POST", "/api/agora/scout", { query: "show hn tools", max_ideas: 3 });
    assert.equal(r.status, 201);
    assert.equal(r.json.reflected, true);
    assert.equal(r.json.created.length, 1);
    assert.equal(r.json.created[0].source_kind, "yc");
    assert.equal(r.json.skipped.length, 1, "github.com/x/y already exists from the CRUD test");
    const scout = (await call("GET", "/api/agents")).json.find((a: { slug: string }) => a.slug === "scout");
    assert.equal(scout.memory_md, "- prefers tiny playful tools");
    const runs = (await call("GET", "/api/runs")).json;
    const kinds = runs.filter((x: { agent_slug: string }) => x.agent_slug === "scout").map((x: { kind: string }) => x.kind);
    assert.deepEqual(kinds.sort(), ["gather", "reflect"]);
    assert.ok(runs.every((x: { status: string; duration_ms: string }) => x.status === "succeeded" && x.duration_ms !== null));
    assert.equal(runs[0].tokens, "42");
    const scoutRuns = (await call("GET", "/api/runs?agent=scout")).json;
    assert.deepEqual(scoutRuns.map((x: { kind: string }) => x.kind).sort(), ["gather", "reflect"]);
    assert.equal((await call("GET", "/api/runs?agent=nobody")).status, 404);
  });

  test("debate is bounded to max rounds and reopens after a human comment", async () => {
    let n = 0;
    const llm = fakeLlm((system) => `${system.startsWith("You are Critic") ? "Critic" : "Architect"} point ${++n}`);
    const { call } = client({ db, llm, sonar: null });
    const idea = (await call("POST", "/api/ideas", { title: "Debatable" })).json;

    const d1 = await call("POST", `/api/ideas/${idea.slug}/debate`);
    assert.equal(d1.json.status, "debated");
    assert.equal(d1.json.round, 1);
    assert.equal(d1.json.comments[1].parent_id, d1.json.comments[0].id);
    assert.equal((await call("GET", `/api/ideas/${idea.slug}`)).json.status, "debating");
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/debate`)).json.round, 2);
    const capped = await call("POST", `/api/ideas/${idea.slug}/debate`);
    assert.equal(capped.json.status, "capped");

    const h = await call("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "What about mobile?" });
    assert.equal(h.json.round, 3);
    const d3 = await call("POST", `/api/ideas/${idea.slug}/debate`);
    assert.equal(d3.json.round, 3, "agents answer inside the round the human opened");
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/debate`)).json.round, 4);
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/debate`)).json.status, "capped");
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/debate`, { max_rounds: 3 })).json.round, 5);
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/debate`, "{bad")).status, 400);

    const detail = (await call("GET", `/api/ideas/${idea.slug}`)).json;
    assert.equal(detail.comments.filter((c: { author_type: string }) => c.author_type === "agent").length, 10);
    assert.equal(detail.runs.filter((r: { kind: string }) => r.kind === "debate").length, 10);
  });

  test("a failed model call is recorded as a failed run", async () => {
    const llm = { complete: async () => Promise.reject(new Error("503 cbi: provider")) };
    const { call } = client({ db, llm, sonar: null });
    const idea = (await call("POST", "/api/ideas", { title: "Failing" })).json;
    assert.equal((await call("POST", `/api/ideas/${idea.slug}/debate`)).status, 500);
    const runs = (await call("GET", `/api/runs?idea=${idea.slug}`)).json;
    assert.equal(runs[0].status, "failed");
    assert.match(runs[0].summary, /provider/);
  });
});

test("slugify gives CJK titles a readable slug", () => {
  assert.equal(slugify("只为两个人做的手机 App：主屏是一格格共享小模块（vibeU）"), "vibeu");
  assert.equal(slugify("不会写代码的人，用一句话加一个新模块（vibeU build room）"), "vibeu-build-room");
  assert.equal(slugify("从一张照片到一个可打印的彩色 Q 版公仔"), "idea");
  assert.equal(slugify("当生成越来越便宜，验证才是护城河"), "idea");
  assert.equal(slugify("Hello (World)"), "hello-world");
});

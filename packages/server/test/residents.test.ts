// specbook-008: resident scheduling, homes, config sync and one session with a fake harness.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { adapterFor, type HarnessAdapter } from "@specbook/runner";
import type { Db } from "../src/db/index.ts";
import { addInboxEvent, authenticateToken } from "../src/platform.ts";
import { loadResidents, parseFrontmatter, parseResident, syncResidents } from "../src/residents/config.ts";
import type { EthoUploader } from "../src/residents/etho.ts";
import { homeDir, MEMORY_SEED, prepareResidentHome } from "../src/residents/home.ts";
import { classifyFailure, isProviderFailure, ResidentRuntime } from "../src/residents/runtime.ts";
import { backoffUntil, decide, DEFAULT_SCHEDULE, isStuck, type SessionSummary } from "../src/residents/schedule.ts";
import { client, freshDb, testDatabaseUrl } from "./helpers.ts";

const T = (iso: string) => new Date(iso);
const min = 60_000;
const at = (base: Date, m: number) => new Date(base.getTime() + m * min);
const sess = (started: Date, mins: number, status: SessionSummary["status"], failure: SessionSummary["failure"] = null): SessionSummary => ({
  started_at: started,
  finished_at: status === "running" ? null : at(started, mins),
  status,
  failure,
});

describe("schedule: decide", () => {
  const now = T("2026-12-29T08:00:00Z");
  const cfg = DEFAULT_SCHEDULE;

  test("an unread event wakes only once it is debounce-old", () => {
    const sessions = [sess(T("2026-12-29T02:00:00Z"), 5, "succeeded")];
    const young = decide({ enabled: true, sessions, unread: [at(now, -3)] }, now, cfg);
    assert.equal(young.wake, false);
    assert.equal(young.status, "idle");
    assert.deepEqual(young.next_at, at(now, 7));
    const old = decide({ enabled: true, sessions, unread: [at(now, -11), at(now, -1)] }, now, cfg);
    assert.equal(old.wake, true);
    assert.equal(old.reason, "inbox");
    assert.match(old.detail, /2 new inbox events/);
  });

  test("events older than the last handled session do not wake again", () => {
    const sessions = [sess(at(now, -30), 10, "succeeded")];
    const d = decide({ enabled: true, sessions, unread: [at(now, -60)] }, now, cfg);
    assert.equal(d.wake, false);
    assert.equal(d.detail, "nothing to do");
  });

  test("events seen only by a provider-failed session still wake (after the backoff)", () => {
    const sessions = [sess(at(now, -40), 1, "failed", "provider"), sess(T("2026-12-29T02:00:00Z"), 5, "succeeded")];
    const d = decide({ enabled: true, sessions, unread: [at(now, -60)] }, now, cfg);
    assert.equal(d.wake, true, d.detail);
    assert.equal(d.reason, "inbox");
  });

  test("one session at a time; disabled never wakes", () => {
    const unread = [at(now, -60)];
    assert.equal(decide({ enabled: true, sessions: [sess(at(now, -5), 0, "running")], unread }, now, cfg).status, "running");
    const off = decide({ enabled: false, sessions: [], unread }, now, cfg);
    assert.equal(off.wake, false);
    assert.equal(off.status, "disabled");
  });

  test("max wakes per day counts sessions since 00:00 UTC, not provider failures", () => {
    const small = { ...cfg, maxWakesPerDay: 2, cooldownMs: 0 };
    const two = [sess(at(now, -100), 5, "succeeded"), sess(at(now, -200), 5, "failed", "error")];
    const capped = decide({ enabled: true, sessions: two, unread: [at(now, -60)] }, now, small);
    assert.equal(capped.status, "capped");
    assert.equal(capped.counted_today, 2);
    assert.deepEqual(capped.next_at, T("2026-12-30T00:00:00Z"));
    // yesterday's sessions and provider failures do not count
    const mixed = [
      sess(at(now, -100), 5, "succeeded"),
      sess(at(now, -150), 1, "failed", "provider"),
      sess(at(now, -170), 1, "failed", "interrupted"),
      sess(T("2026-12-28T23:00:00Z"), 5, "succeeded"),
    ];
    const ok = decide({ enabled: true, sessions: mixed, unread: [at(now, -60)] }, now, small);
    assert.equal(ok.counted_today, 1);
    assert.equal(ok.wake, true);
  });

  test("provider failures back off exponentially and do not make a resident stuck", () => {
    const one = [sess(at(now, -12), 1, "failed", "provider")];
    // 10 min after the failure ended (at -11): due at -1, so it may run
    assert.equal(backoffUntil(one, cfg)!.getTime(), at(now, -1).getTime());
    const three = [sess(at(now, -12), 1, "failed", "provider"), sess(at(now, -30), 1, "failed", "provider"), sess(at(now, -60), 1, "failed", "provider")];
    const until = backoffUntil(three, cfg)!;
    assert.equal(until.getTime(), at(now, -11 + 40).getTime()); // 10 · 2^2
    const d = decide({ enabled: true, sessions: three, unread: [at(now, -60)] }, now, cfg);
    assert.equal(d.status, "backoff");
    assert.equal(d.wake, false);
    assert.equal(d.stuck, false);
    assert.equal(d.counted_today, 0);
    // capped at backoffMaxMs
    const many = Array.from({ length: 12 }, (_, i) => sess(at(now, -1 - i * 2), 1, "failed", "provider"));
    assert.equal(backoffUntil(many, cfg)!.getTime(), at(now, 0).getTime() + cfg.backoffMaxMs);
    // an interrupted session between provider failures is skipped; a success ends the streak
    assert.ok(backoffUntil([sess(at(now, -5), 1, "failed", "interrupted"), ...one], cfg));
    assert.equal(backoffUntil([sess(at(now, -5), 1, "succeeded"), ...one], cfg), null);
  });

  test("three counted failures in a row make it stuck; a success resets", () => {
    const fails = [sess(at(now, -20), 5, "failed", "error"), sess(at(now, -60), 5, "timeout", "timeout"), sess(at(now, -90), 1, "failed", "provider"), sess(at(now, -120), 5, "stopped", "stopped")];
    assert.equal(isStuck(fails, cfg), true);
    const d = decide({ enabled: true, sessions: fails, unread: [at(now, -1000)] }, now, cfg);
    assert.equal(d.status, "stuck");
    assert.equal(d.wake, false);
    assert.equal(isStuck([sess(at(now, -10), 5, "succeeded"), ...fails], cfg), false);
    assert.equal(isStuck(fails.slice(0, 2), cfg), false);
  });

  test("the daily tick wakes once after dailyAtUtc", () => {
    const before = decide({ enabled: true, sessions: [], unread: [] }, T("2026-12-29T00:30:00Z"), cfg);
    assert.equal(before.wake, false);
    assert.deepEqual(before.next_at, T("2026-12-29T01:00:00Z"));
    const first = decide({ enabled: true, sessions: [sess(T("2026-12-28T05:00:00Z"), 5, "succeeded")], unread: [] }, now, cfg);
    assert.equal(first.wake, true);
    assert.equal(first.reason, "daily");
    const done = decide({ enabled: true, sessions: [sess(T("2026-12-29T01:00:30Z"), 5, "succeeded")], unread: [] }, now, cfg);
    assert.equal(done.wake, false);
    assert.deepEqual(done.next_at, T("2026-12-30T01:00:00Z"));
    assert.equal(decide({ enabled: true, sessions: [], unread: [] }, now, { ...cfg, dailyAtUtc: null }).wake, false);
  });

  test("cooldown after the last session holds an inbox wake", () => {
    const sessions = [sess(at(now, -30), 25, "succeeded")]; // ended 5 min ago
    const d = decide({ enabled: true, sessions, unread: [at(now, -20)] }, now, cfg);
    assert.equal(d.wake, false);
    assert.match(d.detail, /cooldown/);
    assert.deepEqual(d.next_at, at(now, 5));
  });
});

describe("failure classes", () => {
  test("provider errors are recognised", () => {
    for (const t of ["API Error: 503 cbia/claude-opus-5.5: provider", "429 Too Many Requests", "fetch failed", "Overloaded"]) assert.ok(isProviderFailure(t), t);
    assert.equal(isProviderFailure("Error: npm test failed with 3 errors"), false);
  });
  test("classifyFailure", () => {
    const base = { timedOut: false, aborted: false, shutdown: false, exitCode: 0, isError: false, text: "" };
    assert.deepEqual(classifyFailure(base), { status: "succeeded", failure: null });
    assert.deepEqual(classifyFailure({ ...base, timedOut: true }), { status: "timeout", failure: "timeout" });
    assert.deepEqual(classifyFailure({ ...base, aborted: true }), { status: "stopped", failure: "stopped" });
    assert.deepEqual(classifyFailure({ ...base, aborted: true, shutdown: true }), { status: "failed", failure: "interrupted" });
    assert.deepEqual(classifyFailure({ ...base, exitCode: 1, text: "API Error: 529 overloaded" }), { status: "failed", failure: "provider" });
    assert.deepEqual(classifyFailure({ ...base, exitCode: 0, isError: true, text: "error_max_turns" }), { status: "failed", failure: "error" });
    assert.deepEqual(classifyFailure({ ...base, exitCode: 1, text: "API Error: Opus 5.5's safeguards flagged this message" }), { status: "failed", failure: "refusal" });
  });
});

const SKILL = "---\nname: specbook\n---\n# specbook skill\n\nUse `specbook inbox`.\n";

describe("home generation", () => {
  test("creates the layout once, keeps MEMORY.md and workspaces, rewrites the rules", () => {
    const dir = mkdtempSync(join(tmpdir(), "specbook-res-"));
    const input = {
      residentsDir: dir,
      agent: { slug: "maple", name: "Maple", model: "claude-opus-5.5", harness: "claude", profile: "configured", system_prompt: "You like small, playful demos." },
      owned: [{ slug: "puzzle-jam", title: "Puzzle Jam", status: "captured" }],
      skillMd: SKILL,
      cliEntry: "/repo/packages/cli/src/main.ts",
      nodeBin: "/usr/local/bin/node",
      routerBaseUrl: "http://127.0.0.1:33034/omni",
    };
    const first = prepareResidentHome(input);
    const home = homeDir(dir, "maple");
    assert.equal(first.home, home);
    for (const f of ["CLAUDE.md", "AGENTS.md", "MEMORY.md", "bin/specbook", ".gitconfig", "workspaces/puzzle-jam/.git", "tmp"]) assert.ok(existsSync(join(home, f)), f);
    const rules = readFileSync(join(home, "CLAUDE.md"), "utf8");
    assert.equal(rules, readFileSync(join(home, "AGENTS.md"), "utf8"));
    assert.match(rules, /You like small, playful demos/);
    assert.match(rules, /`puzzle-jam` \[captured\] Puzzle Jam/);
    assert.match(rules, /# specbook skill/);
    assert.doesNotMatch(rules, /^name: specbook/m);
    assert.match(readFileSync(join(home, "bin/specbook"), "utf8"), /exec "\/usr\/local\/bin\/node" "\/repo\/packages\/cli\/src\/main.ts" "\$@"/);
    assert.match(readFileSync(join(home, ".gitconfig"), "utf8"), /email = maple@residents\.specbook\.local/);
    assert.equal(readFileSync(join(home, "MEMORY.md"), "utf8"), MEMORY_SEED("Maple"));

    writeFileSync(join(home, "MEMORY.md"), "my notes");
    writeFileSync(join(home, "workspaces/puzzle-jam/index.html"), "<p>hi</p>");
    writeFileSync(join(home, "tmp/junk"), "x");
    const second = prepareResidentHome({ ...input, owned: [...input.owned, { slug: "ludus", title: "Ludus", status: "live" }], agent: { ...input.agent, system_prompt: "Changed." } });
    assert.deepEqual(second.created, [join(home, "workspaces/ludus")]);
    assert.equal(readFileSync(join(home, "MEMORY.md"), "utf8"), "my notes");
    assert.ok(existsSync(join(home, "workspaces/puzzle-jam/index.html")));
    assert.equal(existsSync(join(home, "tmp/junk")), false);
    assert.match(readFileSync(join(home, "CLAUDE.md"), "utf8"), /Changed\./);
    // no secret in the home
    const all = ["CLAUDE.md", "bin/specbook", ".gitconfig"].map((f) => readFileSync(join(home, f), "utf8")).join("\n");
    assert.doesNotMatch(all, /sbk_|ROUTER_KEY=|AUTH_TOKEN"?\s*[:=]\s*"?[A-Za-z0-9]/);
  });

  test("rejects unsafe slugs", () => {
    assert.throws(() => homeDir("/tmp/x", "../etc"));
    assert.throws(() => homeDir("/tmp/x", "a/b"));
  });
});

describe("resident files", () => {
  test("frontmatter subset", () => {
    const { data, body } = parseFrontmatter("---\nslug: a\nowns:\n  - x\n  - y # note\ntags: [p, \"q\"]\n---\nHello\n");
    assert.deepEqual(data, { slug: "a", owns: ["x", "y"], tags: ["p", "q"] });
    assert.equal(body, "Hello\n");
  });
  test("parseResident validates", () => {
    const r = parseResident("---\nslug: maple\nname: Maple\nmodel: claude-opus-5.5\nharness: claude\nowns: [a, b]\n---\nPersona.\n", "maple.md");
    assert.equal(r.profile, "configured");
    assert.equal(r.enabled, true);
    assert.deepEqual(r.owns, ["a", "b"]);
    assert.equal(r.persona, "Persona.");
    assert.throws(() => parseResident("---\nslug: Bad Slug\nname: x\nmodel: m\nharness: claude\n---\n", "x.md"), /slug/);
    assert.throws(() => parseResident("---\nslug: ok\nname: x\nmodel: m\nharness: grok\n---\n", "x.md"), /harness/);
  });
  test("the repository's resident files parse", () => {
    const rs = loadResidents(new URL("../../../residents", import.meta.url).pathname);
    assert.ok(rs.length >= 2);
    // At most five; since specbook-010 a resident may own none (its ideas became projects) and claims captured ideas.
    for (const r of rs) assert.ok(r.owns.length <= 5, `${r.slug} owns ${r.owns.length}`);
  });
});

const url = testDatabaseUrl();

describe("resident runtime (database)", { skip: url ? false : "no test database" }, () => {
  let db: Db;
  before(async () => {
    db = await freshDb(url!);
  });
  after(async () => {
    await db?.end();
  });

  const ideaId = async (slug: string, owner: string | null = null) => {
    const { rows } = await db.query<{ id: string }>(`INSERT INTO ideas (slug, title, owner_agent_id) VALUES ($1,$2,$3) RETURNING id`, [slug, slug.toUpperCase(), owner]);
    return rows[0].id;
  };

  test("syncResidents creates, assigns unowned ideas once, never takes an owned one", async () => {
    const other = await db.query<{ id: string }>(`INSERT INTO agents (slug, name, role, model, harness) VALUES ('someone','S','builder','m','claude') RETURNING id`);
    await ideaId("idea-a");
    await ideaId("idea-b", other.rows[0].id);
    await db.query(`INSERT INTO ideas (slug, title, status) VALUES ('idea-c','C','archived')`);
    const spec = parseResident("---\nslug: maple\nname: Maple\nmodel: claude-opus-5.5\nharness: claude\nowns: [idea-a, idea-b, idea-c, nope]\n---\nPersona.\n", "maple.md");
    const r = await syncResidents(db, [spec]);
    assert.deepEqual(r.created, ["maple"]);
    assert.deepEqual(r.assigned, [{ resident: "maple", idea: "idea-a" }]);
    assert.deepEqual(r.skipped.map((s) => s.idea), ["idea-b", "idea-c", "nope"]);
    const again = await syncResidents(db, [spec]);
    assert.deepEqual(again, { created: [], updated: [], assigned: [], skipped: again.skipped });
    const ev = await db.query(`SELECT kind FROM inbox_events e JOIN agents a ON a.id = e.agent_id WHERE a.slug = 'maple'`);
    assert.deepEqual(ev.rows.map((x) => x.kind), ["owner_assigned"]);
    const up = await syncResidents(db, [{ ...spec, persona: "New persona." }]);
    assert.deepEqual(up.updated, ["maple"]);
    await assert.rejects(syncResidents(db, [{ ...spec, slug: "someone" }]), /role builder/);
  });

  test("a session: fake harness, token in env only and revoked, runs row with audit, etho upload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specbook-rt-"));
    const { rows } = await db.query<{ id: string }>(`SELECT id FROM agents WHERE slug = 'maple'`);
    const agentId = rows[0].id;
    const seen = join(dir, "seen.json");
    // The fake harness records what it saw, then prints a Claude stream-json result.
    const script = `
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ cwd: process.cwd(), env: process.env, argv: process.argv.slice(1) }));
      console.log(JSON.stringify({ type: "system", session_id: process.env.SPECBOOK_SESSION_ID }));
      console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Replied to 1 comment.", num_turns: 4, total_cost_usd: 0.25, usage: { input_tokens: 100, output_tokens: 50 } }));
    `;
    const claude = adapterFor("claude");
    const fake: HarnessAdapter = { name: "claude", binary: process.execPath, args: (i) => ["-e", script, "--", ...claude.args(i)], parseLine: claude.parseLine };
    const uploads: unknown[] = [];
    const etho: EthoUploader = {
      async upload(i) {
        uploads.push(i);
        return { uploaded: true, tagged: true, session_id: i.sessionId, tags: ["specbook", `resident:${i.slug}`] };
      },
    };
    const rt = new ResidentRuntime({
      db,
      residentsDir: join(dir, "homes"),
      logsDir: join(dir, "logs"),
      routerBaseUrl: "http://127.0.0.1:1/omni",
      routerApiKey: "router-key-test",
      specbookUrl: "http://127.0.0.1:2",
      skillMd: SKILL,
      cliEntry: "/repo/cli.ts",
      adapters: { claude: fake },
      etho,
      hostEnv: { PATH: process.env.PATH, PLAYWRIGHT_BROWSERS_PATH: "/pw", SECRET_THING: "no" },
      passEnv: ["PLAYWRIGHT_BROWSERS_PATH"],
      log: () => {},
    });
    // owner_assigned from the sync is fresh but younger than... set it old so it is due now
    await db.query(`UPDATE inbox_events SET created_at = now() - interval '20 minutes' WHERE agent_id = $1`, [agentId]);
    // An agent-authored event (a QA review) alone never wakes a resident.
    await db.query(`UPDATE inbox_events SET actor = 'qa-cross-model' WHERE agent_id = $1`, [agentId]);
    const maple = (await db.query(`SELECT * FROM agents WHERE id = $1`, [agentId])).rows[0];
    assert.notEqual((await rt.decision(maple)).reason, "inbox", "review events wait for the next wake");
    await db.query(`UPDATE inbox_events SET actor = 'human' WHERE agent_id = $1`, [agentId]);
    const started = await rt.tick();
    assert.equal(started.length, 1);
    assert.equal(rt.running("maple"), started[0]);
    assert.equal((await rt.tick()).length, 0, "one session per resident");
    await rt.idle();

    const run = (await db.query(`SELECT * FROM runs WHERE id = $1`, [started[0]])).rows[0];
    assert.equal(run.kind, "session");
    assert.equal(run.status, "succeeded");
    assert.equal(run.model, "claude-opus-5.5");
    assert.equal(run.harness, "claude");
    assert.equal(run.profile, "configured");
    assert.equal(run.exit_code, 0);
    assert.equal(Number(run.tokens), 150);
    assert.equal(Number(run.cost_usd), 0.25);
    assert.ok(Number(run.duration_ms) > 0);
    assert.equal(run.summary, "Replied to 1 comment.");
    assert.equal(run.meta.trigger, "inbox");
    assert.equal(run.meta.failure, null);
    assert.equal(run.meta.etho.tagged, true);
    assert.ok(existsSync(run.log_path));
    assert.ok(existsSync(join(dir, "logs", "maple", run.id, "prompt.md")));

    const s = JSON.parse(readFileSync(seen, "utf8"));
    assert.equal(run.etho_session_id, s.env.SPECBOOK_SESSION_ID);
    assert.equal(s.cwd, homeDir(join(dir, "homes"), "maple"));
    assert.equal(s.env.HOME, s.cwd);
    assert.equal(s.env.SPECBOOK_URL, "http://127.0.0.1:2");
    assert.equal(s.env.PLAYWRIGHT_BROWSERS_PATH, "/pw");
    assert.equal(s.env.SECRET_THING, undefined);
    assert.ok(s.env.PATH.startsWith(join(s.cwd, "bin") + ":"));
    assert.ok(s.argv.includes("--session-id"));
    assert.match(s.argv[s.argv.indexOf("-p") + 1], /Unread inbox \(1\)/);
    // the token worked during the session and is revoked after it
    assert.match(s.env.SPECBOOK_AGENT_TOKEN, /^sbk_/);
    assert.equal(await authenticateToken(db, s.env.SPECBOOK_AGENT_TOKEN), null);
    assert.equal(uploads.length, 1);

    // the handled event does not wake it again; a new one waits for the debounce, then does (after cooldown)
    assert.equal((await rt.tick()).length, 0);
    const ideaA = (await db.query(`SELECT id FROM ideas WHERE slug = 'idea-a'`)).rows[0].id;
    await addInboxEvent(db, { agent_id: agentId, idea_id: ideaA, kind: "comment", actor: "human", summary: "Can it have sound?" });
    assert.equal((await rt.tick()).length, 0, "debouncing");
    const d = await rt.decision((await db.query(`SELECT * FROM agents WHERE id = $1`, [agentId])).rows[0]);
    assert.equal(d.status, "idle");
    assert.match(d.detail, /debouncing/);

    // API: status and a manual wake
    const { call } = client({ db, llm: null, sonar: null, residents: { runtime: rt, configDir: null } });
    const list = await call("GET", "/api/residents");
    assert.equal(list.status, 200);
    assert.equal(list.json[0].slug, "maple");
    assert.equal(list.json[0].unread, 2);
    assert.equal(list.json[0].spend[0].sessions, 1);
    const one = await call("GET", "/api/residents/maple");
    assert.equal(one.json.sessions.length, 1);
    const w = await call("POST", "/api/residents/maple/wake");
    assert.equal(w.status, 202);
    await rt.idle();
    const manual = (await db.query(`SELECT meta FROM runs WHERE id = $1`, [w.json.run_id])).rows[0];
    assert.equal(manual.meta.trigger, "manual");
    assert.equal((await call("POST", "/api/residents/nobody/wake")).status, 404);
    assert.equal((await call("POST", "/api/residents/sync")).status, 503);
    const tokens = await db.query(`SELECT count(*)::int AS n FROM agent_tokens WHERE agent_id = $1 AND revoked_at IS NULL`, [agentId]);
    assert.equal(tokens.rows[0].n, 0);
  });

  test("a provider failure is recorded as such and backs off; recover() interrupts running sessions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "specbook-rt2-"));
    mkdirSync(dir, { recursive: true });
    const fail: HarnessAdapter = {
      name: "claude",
      binary: process.execPath,
      args: () => ["-e", `console.log(JSON.stringify({type:"result",subtype:"error_during_execution",is_error:true,result:"API Error: 503 cbia/claude-opus-5.5: provider"})); process.exit(1)`, "--"],
      parseLine: adapterFor("claude").parseLine,
    };
    const rt = new ResidentRuntime({
      db,
      residentsDir: join(dir, "homes"),
      logsDir: join(dir, "logs"),
      routerBaseUrl: "http://127.0.0.1:1/omni",
      routerApiKey: "k",
      specbookUrl: "http://127.0.0.1:2",
      skillMd: SKILL,
      cliEntry: "/repo/cli.ts",
      adapters: { claude: fail },
      etho: null,
      log: () => {},
    });
    const { run_id } = await rt.wake("maple");
    await rt.idle();
    const run = (await db.query(`SELECT status, meta, summary FROM runs WHERE id = $1`, [run_id])).rows[0];
    assert.equal(run.status, "failed");
    assert.equal(run.meta.failure, "provider");
    const agent = (await db.query(`SELECT * FROM agents WHERE slug = 'maple'`)).rows[0];
    const d = await rt.decision(agent);
    assert.equal(d.status, "backoff");
    assert.equal(d.stuck, false);

    await db.query(`INSERT INTO runs (agent_id, kind, status) VALUES ($1, 'session', 'running')`, [agent.id]);
    await db.query(`INSERT INTO agent_tokens (agent_id, name, token_hash, prefix) VALUES ($1, 'session:x', 'h-leftover', 'sbk_x')`, [agent.id]);
    assert.equal(await rt.recover(), 1);
    const left = await db.query(`SELECT count(*)::int AS n FROM agent_tokens WHERE name LIKE 'session:%' AND revoked_at IS NULL`);
    assert.equal(left.rows[0].n, 0);
    const interrupted = await db.query(`SELECT meta FROM runs WHERE kind = 'session' AND meta->>'failure' = 'interrupted'`);
    assert.equal(interrupted.rows.length, 1);
  });
});

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium, type Browser } from "playwright";
import { claudeAdapter } from "../src/adapters/claude.ts";
import { codexAdapter } from "../src/adapters/codex.ts";
import { buildCleanEnv, CLAUDE_MODEL_ALIASES, prepareHome } from "../src/env.ts";
import { LocalRunner } from "../src/local.ts";
import { groupAlive, runInGroup } from "../src/proc.ts";
import { runQa } from "../src/qa.ts";
import { safeJoin } from "../src/static.ts";
import { acceptanceItems, checkSpecGuard } from "../src/specguard.ts";
import { emptyUsage, type HarnessAdapter } from "../src/types.ts";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `sb-${p}-`));

describe("clean env", () => {
  const host = {
    PATH: "/usr/bin:/bin",
    TZ: "Asia/Shanghai",
    ANTHROPIC_AUTH_TOKEN: "host-secret-token",
    OMNIROUTER_API_KEY: "host-omni",
    AWS_SECRET_ACCESS_KEY: "aws",
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: "123",
    HOME: "/root",
    PASEO_AGENT_ID: "x",
  };
  const base = { isolatedHome: "/runs/s/b/home", routerBaseUrl: "http://127.0.0.1:33036/", routerApiKey: "scoped", buildId: "b1", hostEnv: host };

  test("only allowlisted host keys pass; nothing else leaks", () => {
    const env = buildCleanEnv({ ...base, profile: "vanilla", harness: "claude", model: "claude-opus-5.5" });
    const values = Object.values(env).join("\n");
    for (const s of ["host-secret-token", "host-omni", "aws", "/root", "123"]) assert.ok(!values.includes(s), `leaked ${s}`);
    assert.equal(env.PASEO_AGENT_ID, undefined);
    assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined);
    assert.equal(env.PATH, "/usr/bin:/bin");
    assert.equal(env.TZ, "Asia/Shanghai");
    assert.equal(env.HOME, "/runs/s/b/home");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "scoped");
    assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:33036");
  });

  test("claude pins every model alias and disables nonessential traffic", () => {
    const env = buildCleanEnv({ ...base, profile: "vanilla", harness: "claude", model: "claude-opus-5.5" });
    for (const k of CLAUDE_MODEL_ALIASES) assert.equal(env[k], "claude-opus-5.5", k);
    assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
    assert.equal(env.DISABLE_AUTOUPDATER, "1");
    assert.equal(env.PLAYWRIGHT_CLI_SESSION, "sb-b1");
  });

  test("codex gets its own CODEX_HOME and no Anthropic keys", () => {
    const env = buildCleanEnv({ ...base, profile: "vanilla", harness: "codex", model: "gpt-6-astra" });
    assert.equal(env.CODEX_HOME, "/runs/s/b/home/.codex");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(env.SPECBOOK_ROUTER_KEY, "scoped");
  });

  test("refuses to run without a router key", () => {
    assert.throws(() => buildCleanEnv({ ...base, routerApiKey: "", profile: "vanilla", harness: "claude", model: "m" }), /router API key/);
  });

  test("vanilla HOME is empty; configured copies the template; configured without template fails", () => {
    const v = join(tmp("home"), "h");
    prepareHome({ profile: "vanilla", harness: "claude", isolatedHome: v, routerBaseUrl: "http://x", model: "m" });
    assert.deepEqual(readdirSync(v), ["tmp"]);

    const tpl = tmp("tpl");
    mkdirSync(join(tpl, ".claude"));
    writeFileSync(join(tpl, ".claude", "CLAUDE.md"), "rules");
    const c = join(tmp("home"), "h");
    prepareHome({ profile: "configured", harness: "claude", isolatedHome: c, routerBaseUrl: "http://x", model: "m", configuredTemplate: tpl });
    assert.equal(readFileSync(join(c, ".claude", "CLAUDE.md"), "utf8"), "rules");

    assert.throws(
      () => prepareHome({ profile: "configured", harness: "claude", isolatedHome: join(tmp("home"), "h"), routerBaseUrl: "http://x", model: "m" }),
      /configured profile needs a template/,
    );

    const cx = join(tmp("home"), "h");
    prepareHome({ profile: "vanilla", harness: "codex", isolatedHome: cx, routerBaseUrl: "http://r:1/", model: "gpt-6-astra" });
    const toml = readFileSync(join(cx, ".codex", "config.toml"), "utf8");
    assert.match(toml, /base_url = "http:\/\/r:1\/v1"/);
    assert.doesNotMatch(toml, /scoped/);
  });
});

describe("adapters", () => {
  test("claude stream-json: session id, turns, tokens, cost", () => {
    const u = emptyUsage();
    claudeAdapter.parseLine('{"type":"system","subtype":"init","session_id":"s-1"}', u);
    claudeAdapter.parseLine("not json", u);
    claudeAdapter.parseLine(
      '{"type":"result","subtype":"success","is_error":false,"num_turns":7,"total_cost_usd":0.42,"result":"done","session_id":"s-1","usage":{"input_tokens":10,"cache_read_input_tokens":100,"cache_creation_input_tokens":5,"output_tokens":20}}',
      u,
    );
    assert.deepEqual(u, { sessionId: "s-1", turns: 7, tokens: 135, costUsd: 0.42, isError: false, resultText: "done" });
    // A second result (a background task woke the session) adds turns and tokens; cost is cumulative.
    claudeAdapter.parseLine('{"type":"result","subtype":"success","is_error":false,"num_turns":1,"total_cost_usd":0.5,"result":"late","usage":{"input_tokens":3,"output_tokens":2}}', u);
    assert.deepEqual(u, { sessionId: "s-1", turns: 8, tokens: 140, costUsd: 0.5, isError: false, resultText: "late" });
    const e = emptyUsage();
    claudeAdapter.parseLine('{"type":"result","subtype":"error_max_turns","is_error":false,"num_turns":40}', e);
    assert.equal(e.isError, true);
    assert.ok(claudeAdapter.args({ prompt: "p", model: "m", maxTurns: 40, workspaceDir: "/w" }).includes("--dangerously-skip-permissions"));
  });

  test("codex --json: thread id, turns, tokens, errors", () => {
    const u = emptyUsage();
    codexAdapter.parseLine('{"type":"thread.started","thread_id":"t-9"}', u);
    codexAdapter.parseLine('{"type":"turn.completed","usage":{"input_tokens":100,"output_tokens":5}}', u);
    codexAdapter.parseLine('{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}', u);
    assert.equal(u.sessionId, "t-9");
    assert.equal(u.turns, 1);
    assert.equal(u.tokens, 105);
    assert.equal(u.resultText, "ok");
    codexAdapter.parseLine('{"type":"turn.failed","error":{"message":"boom"}}', u);
    assert.equal(u.isError, true);
  });

  test("codex: retried stream disconnects are not failures", () => {
    const u = emptyUsage();
    codexAdapter.parseLine('{"type":"error","message":"Reconnecting... 1/5 (stream disconnected before completion)"}', u);
    assert.equal(u.isError, false);
    codexAdapter.parseLine('{"type":"error","message":"stream disconnected: gave up"}', u);
    assert.equal(u.isError, true);
    codexAdapter.parseLine('{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}', u);
    assert.equal(u.isError, false);
  });
});

describe("process group", () => {
  test("timeout kills the whole group, including grandchildren", async () => {
    const d = tmp("proc");
    const pidFile = join(d, "grandchild.pid");
    const r = await runInGroup({
      cmd: "sh",
      args: ["-c", `sleep 300 & echo $! > ${pidFile}; wait`],
      cwd: d,
      env: { PATH: process.env.PATH! },
      timeoutMs: 400,
      killGraceMs: 300,
      stdoutPath: join(d, "out"),
      stderrPath: join(d, "err"),
    });
    assert.equal(r.timedOut, true);
    const gpid = Number(readFileSync(pidFile, "utf8"));
    await new Promise((ok) => setTimeout(ok, 500));
    assert.equal(groupAlive(r.pid!), false);
    assert.throws(() => process.kill(gpid, 0), "grandchild survived");
  });

  test("abort signal cancels and kills the group", async () => {
    const d = tmp("proc");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const r = await runInGroup({
      cmd: "sleep",
      args: ["300"],
      cwd: d,
      env: { PATH: process.env.PATH! },
      timeoutMs: 60_000,
      signal: ac.signal,
      killGraceMs: 300,
      stdoutPath: join(d, "out"),
      stderrPath: join(d, "err"),
    });
    assert.equal(r.aborted, true);
    assert.equal(r.timedOut, false);
    assert.equal(groupAlive(r.pid!), false);
  });
});

test("safeJoin blocks traversal", () => {
  assert.equal(safeJoin("/srv/d", "/a/b.js"), "/srv/d/a/b.js");
  assert.equal(safeJoin("/srv/d", "/../etc/passwd"), null);
  assert.equal(safeJoin("/srv/d", "/%2e%2e/%2e%2e/etc/passwd"), null);
  assert.equal(safeJoin("/srv/d", "/a/../b.js"), "/srv/d/b.js");
  assert.equal(safeJoin("/srv/d", "/%00"), null);
});

const VALID = `<!doctype html><html><head><meta name=viewport content="width=device-width"><style>
body{font-family:sans-serif;margin:0;background:#f4f4f5} header{background:#4f46e5;color:#fff;padding:24px}
button{background:#10b981;color:#fff;border:0;padding:12px 20px;font-size:18px;margin:16px}
</style></head><body><header><h1>Counter</h1></header><button id=b>Clicked 0</button>
<script>let n=0;b.onclick=()=>b.textContent='Clicked '+(++n)</script></body></html>`;

describe("QA smoke (falsifiable)", () => {
  let browser: Browser;
  before(async () => {
    browser = await chromium.launch({ headless: true });
  });
  after(async () => {
    await browser?.close();
  });
  const qa = (html: string | null, extra: Record<string, string> = {}) => {
    const d = tmp("dist");
    if (html !== null) writeFileSync(join(d, "index.html"), html);
    for (const [k, v] of Object.entries(extra)) writeFileSync(join(d, k), v);
    return runQa({ distDir: d, outDir: join(tmp("qa"), "qa"), browser, settleMs: 100 });
  };

  test("passes a valid interactive page, with non-blank screenshots for both viewports", async () => {
    const r = await qa(VALID);
    assert.equal(r.pass, true, r.failures.join("; "));
    assert.deepEqual(r.viewports.map((v) => [v.name, v.width, v.height]), [["desktop", 1280, 800], ["mobile", 390, 844]]);
    for (const v of r.viewports) {
      assert.ok(v.pixel_stddev > 3, `${v.name} stddev ${v.pixel_stddev}`);
      assert.equal(v.screenshot, `${v.name}.png`);
    }
  });

  test("fails a blank page", async () => {
    const r = await qa("<!doctype html><html><body></body></html>");
    assert.equal(r.pass, false);
    assert.ok(r.failures.some((f) => /blank render/.test(f)));
    assert.ok(r.failures.some((f) => /empty DOM/.test(f)));
  });

  test("fails a blank canvas even with plenty of elements (the DEG case)", async () => {
    const r = await qa(`<!doctype html><body style="margin:0;background:#fff">${"<div></div>".repeat(20)}<canvas width=800 height=600></canvas></body>`);
    assert.equal(r.pass, false);
    assert.ok(r.failures.some((f) => /blank render/.test(f)), r.failures.join("; "));
  });

  test("fails a good-looking page that logs console.error", async () => {
    const r = await qa(VALID.replace("</body>", "<script>console.error('state not initialised')</script></body>"));
    assert.equal(r.pass, false);
    assert.ok(r.failures.some((f) => /console\.error: state not initialised/.test(f)), r.failures.join("; "));
  });

  test("fails on an uncaught exception, a missing asset, and an external CDN", async () => {
    const thrown = await qa(VALID.replace("</body>", "<script>undefinedFn()</script></body>"));
    assert.equal(thrown.pass, false);
    assert.ok(thrown.failures.some((f) => /uncaught page error/.test(f)));
    const missing = await qa(VALID.replace("</head>", '<script src="app.js"></script></head>'));
    assert.equal(missing.pass, false);
    assert.ok(missing.failures.some((f) => /failed request: 404/.test(f)), missing.failures.join("; "));
    const cdn = await qa(VALID.replace("</head>", '<link rel=stylesheet href="https://cdn.example.com/x.css"></head>'));
    assert.equal(cdn.pass, false);
    assert.ok(cdn.failures.some((f) => /blocked external/.test(f)));
  });

  test("fails when dist/index.html is missing", async () => {
    const r = await qa(null);
    assert.equal(r.pass, false);
    assert.deepEqual(r.failures, ["dist/index.html is missing"]);
  });

  test("LocalRunner end to end with a fake harness: layout, git commit, QA, preview url, audit", async () => {
    const binDir = tmp("bin");
    const fake = join(binDir, "fake-harness");
    // Writes dist/index.html, prints claude-style stream-json, and dumps its env for the leak check.
    writeFileSync(
      fake,
      `#!/bin/sh\nenv > env.dump\nmkdir -p dist\ncat > dist/index.html <<'HTML'\n${VALID}\nHTML\necho '{"type":"system","subtype":"init","session_id":"sess-42"}'\necho '{"type":"result","subtype":"success","is_error":false,"num_turns":3,"total_cost_usd":0.01,"result":"built","usage":{"input_tokens":1,"output_tokens":2}}'\n`,
    );
    chmodSync(fake, 0o755);
    const adapter: HarnessAdapter = { ...claudeAdapter, binary: fake, args: () => [] };
    const runsDir = tmp("runs");
    const runner = new LocalRunner({
      runsDir,
      routerBaseUrl: "http://127.0.0.1:1",
      routerApiKey: "scoped",
      adapters: { claude: adapter },
      qa: { browser, settleMs: 100 },
      hostEnv: { PATH: process.env.PATH, OMNIROUTER_API_KEY: "host-omni" },
    });
    const phases: string[] = [];
    const r = await runner.run(
      { buildId: "b-1", ideaSlug: "counter", ideaTitle: "Counter", specMd: "# Counter", model: "claude-opus-5.5", harness: "claude", profile: "vanilla" },
      { onPhase: (p) => void phases.push(p) },
    );
    assert.equal(r.outcome, "succeeded", r.summary);
    assert.equal(r.live, true);
    assert.deepEqual(phases, ["running", "qa"]);
    assert.equal(r.previewUrl, "/demos/counter/b-1/");
    assert.match(r.gitCommit ?? "", /^[0-9a-f]{40}$/);
    assert.deepEqual(r.usage, { sessionId: "sess-42", turns: 3, tokens: 3, costUsd: 0.01, isError: false, resultText: "built" });
    const dir = join(runsDir, "counter", "b-1");
    for (const f of ["SPEC.md", "run.jsonl", "dist/index.html", "qa/desktop.png", "qa/mobile.png", "qa/qa-report.json", "qa/dom.txt", "workspace/.git"])
      assert.ok(existsSync(join(dir, f)), f);
    const dumped = readFileSync(join(dir, "workspace", "env.dump"), "utf8");
    assert.doesNotMatch(dumped, /host-omni/);
    assert.match(dumped, new RegExp(`^HOME=${join(dir, "home")}$`, "m"));
    assert.match(dumped, /^PLAYWRIGHT_CLI_SESSION=sb-b-1$/m);
  });

  test("LocalRunner: a harness that produces no dist fails QA; unsafe slugs are refused", async () => {
    const binDir = tmp("bin");
    const fake = join(binDir, "noop");
    writeFileSync(fake, "#!/bin/sh\nexit 0\n");
    chmodSync(fake, 0o755);
    const runner = new LocalRunner({
      runsDir: tmp("runs"),
      routerBaseUrl: "http://127.0.0.1:1",
      routerApiKey: "k",
      adapters: { claude: { ...claudeAdapter, binary: fake, args: () => [] } },
      qa: { browser, settleMs: 50 },
    });
    const job = { buildId: "b-2", ideaSlug: "x", ideaTitle: "X", specMd: "", model: "m", harness: "claude", profile: "vanilla" as const };
    const r = await runner.run(job);
    assert.equal(r.outcome, "failed");
    assert.equal(r.live, false);
    assert.match(r.summary, /dist\/index.html is missing/);
    const bad = await runner.run({ ...job, ideaSlug: "../etc" });
    assert.equal(bad.outcome, "failed");
    assert.match(bad.summary, /unsafe run path/);
  });
});

describe("SPEC.md guard", () => {
  const SPEC = `# Pomodoro\n\n## Goal\n- a focused timer\n\n## Acceptance checks\n- Clicking Start begins a 25:00 countdown\n- [ ] Pause keeps the remaining time\n- Works at 390px width without horizontal scroll\n\n## Notes\n- nice to have: sounds\n`;

  test("acceptance items come from the acceptance section only (or every list item without one)", () => {
    assert.deepEqual(acceptanceItems(SPEC), [
      "clicking start begins a 25:00 countdown",
      "pause keeps the remaining time",
      "works at 390px width without horizontal scroll",
    ]);
    assert.deepEqual(acceptanceItems("# X\n- one\n- two\n```\n- not a list item\n```"), ["one", "two"]);
  });

  test("unchanged or extended spec passes; checking boxes and formatting are not a change", () => {
    assert.equal(checkSpecGuard({ contract: SPEC, final: SPEC }).pass, true);
    const extended = SPEC.replace("- [ ] Pause", "- [x] **Pause**").replace("## Notes", "- Reset returns to 25:00\n\n## Notes");
    const r = checkSpecGuard({ contract: SPEC, final: extended });
    assert.equal(r.pass, true, r.failures.join("; "));
    assert.deepEqual(r.added, ["reset returns to 25:00"]);
  });

  test("a removed item fails", () => {
    const r = checkSpecGuard({ contract: SPEC, final: SPEC.replace("- Works at 390px width without horizontal scroll\n", "") });
    assert.equal(r.pass, false);
    assert.deepEqual(r.removed, ["works at 390px width without horizontal scroll"]);
    assert.match(r.failures[0], /acceptance item removed/);
  });

  test("a weakened (reworded) item fails", () => {
    const r = checkSpecGuard({ contract: SPEC, final: SPEC.replace("begins a 25:00 countdown", "begins a countdown") });
    assert.equal(r.pass, false);
    assert.deepEqual(r.weakened, [{ before: "clicking start begins a 25:00 countdown", after: "clicking start begins a countdown" }]);
  });

  test("a deleted SPEC.md fails; a human edit of the idea spec since the parent is reported, not failed", () => {
    assert.equal(checkSpecGuard({ contract: SPEC, final: null }).pass, false);
    const edited = SPEC.replace("- Works at 390px width without horizontal scroll\n", "");
    const r = checkSpecGuard({ contract: edited, final: edited, parent: SPEC });
    assert.equal(r.pass, true);
    assert.deepEqual(r.dropped_by_idea_edit, ["works at 390px width without horizontal scroll"]);
  });
});

describe("LocalRunner rebuilds", () => {
  let browser: Browser;
  before(async () => {
    browser = await chromium.launch({ headless: true });
  });
  after(async () => {
    await browser?.close();
  });
  const SPEC = "# Counter\n\n## Acceptance checks\n- a button counts clicks\n- the count starts at 0\n";
  const harness = (script: string) => {
    const f = join(tmp("bin"), "h");
    writeFileSync(f, `#!/bin/sh\n${script}\n`);
    chmodSync(f, 0o755);
    return f;
  };

  test("a rebuild continues from the parent's commit, gets the rebuild prompt, and the guard catches a weakened SPEC.md", async () => {
    const runsDir = tmp("runs");
    const prompts: string[] = [];
    const mk = (script: string) =>
      new LocalRunner({
        runsDir,
        routerBaseUrl: "http://127.0.0.1:1",
        routerApiKey: "k",
        adapters: { claude: { ...claudeAdapter, binary: harness(script), args: ({ prompt }) => (prompts.push(prompt), []) } },
        qa: { browser, settleMs: 50 },
      });
    const job = { ideaSlug: "counter", ideaTitle: "Counter", specMd: SPEC, model: "m", harness: "claude", profile: "vanilla" as const };
    const first = await mk(`mkdir -p dist && cat > dist/index.html <<'HTML'\n${VALID}\nHTML\necho v1 > notes.txt`).run({ ...job, buildId: "p-1" });
    assert.equal(first.outcome, "succeeded", first.summary);
    assert.ok(first.qa?.spec_guard?.pass);

    // The child sees the parent's files, appends to them, and is told what to fix.
    const child = await mk(`test -f notes.txt || exit 3\necho v2 >> notes.txt`).run({
      ...job,
      buildId: "c-1",
      parent: { buildId: "p-1", gitCommit: first.gitCommit!, feedback: ["review blocker: count resets"], instructions: "add a reset button" },
    });
    assert.equal(child.outcome, "succeeded", child.summary);
    const ws = join(runsDir, "counter", "c-1", "workspace");
    assert.equal(readFileSync(join(ws, "notes.txt"), "utf8"), "v1\nv2\n");
    assert.match(prompts.at(-1)!, /previous build \(p-1/);
    assert.match(prompts.at(-1)!, /review blocker: count resets/);
    assert.match(prompts.at(-1)!, /add a reset button/);
    assert.match(prompts.at(-1)!, /SPEC\.md is the contract and is read-only/);
    // The parent's workspace is untouched.
    assert.equal(readFileSync(join(runsDir, "counter", "p-1", "workspace", "notes.txt"), "utf8"), "v1\n");

    // A rebuild that rewrites an acceptance item fails with a clear reason even though the demo renders.
    const weak = await mk(`sed -i 's/the count starts at 0/the count starts somewhere/' SPEC.md`).run({
      ...job,
      buildId: "c-2",
      parent: { buildId: "c-1", gitCommit: child.gitCommit!, feedback: [], instructions: null },
    });
    assert.equal(weak.outcome, "failed");
    assert.equal(weak.live, false);
    assert.match(weak.summary, /^SPEC\.md guard failed: SPEC\.md guard: acceptance item changed/);
    assert.equal(weak.qa?.spec_guard?.weakened.length, 1);
    const onDisk = JSON.parse(readFileSync(join(runsDir, "counter", "c-2", "qa", "qa-report.json"), "utf8"));
    assert.equal(onDisk.pass, false);
    // The authoritative copy in the run dir keeps the contract.
    assert.equal(readFileSync(join(runsDir, "counter", "c-2", "SPEC.md"), "utf8"), SPEC);

    const gone = await mk(`rm SPEC.md`).run({ ...job, buildId: "c-3", parent: { buildId: "c-1", gitCommit: child.gitCommit!, feedback: [], instructions: null } });
    assert.match(gone.summary, /SPEC\.md was deleted/);
  });

  test("a rebuild whose parent workspace is missing fails before running", async () => {
    const runner = new LocalRunner({ runsDir: tmp("runs"), routerBaseUrl: "http://127.0.0.1:1", routerApiKey: "k", adapters: { claude: { ...claudeAdapter, binary: "/bin/true", args: () => [] } } });
    const r = await runner.run({
      buildId: "c-9",
      ideaSlug: "x",
      ideaTitle: "X",
      specMd: "",
      model: "m",
      harness: "claude",
      profile: "vanilla",
      parent: { buildId: "p-9", gitCommit: "a".repeat(40), feedback: [], instructions: null },
    });
    assert.equal(r.outcome, "failed");
    assert.match(r.summary, /parent workspace is missing/);
  });
});

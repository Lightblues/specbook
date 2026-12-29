// The specbook CLI against an in-process server and specbook_test.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { runQa } from "@specbook/runner";
import { chromium, type Browser } from "playwright";
import { createApp } from "../../server/src/app.ts";
import { seedAgents, type Db } from "../../server/src/db/index.ts";
import { ReleaseService } from "../../server/src/release.ts";
import { freshDb, testDatabaseUrl } from "../../server/test/helpers.ts";
import { run, type Io } from "../src/cli.ts";

const url = testDatabaseUrl();

test("usage errors exit 2 without a request", async () => {
  const err: string[] = [];
  const io: Io = { env: {}, fetch: (() => assert.fail("no request")) as never, stdout: () => {}, stderr: (s) => err.push(s), stdin: async () => "" };
  assert.equal(await run(["me"], io), 2);
  assert.match(err[0], /SPECBOOK_AGENT_TOKEN is not set/);
  assert.equal(await run(["spec", "update", "x", "-"], { ...io, env: { SPECBOOK_AGENT_TOKEN: "sbk_x" } }), 2);
  assert.equal(await run(["--help"], io), 0);
});

describe("specbook CLI end to end", { skip: url ? false : "no SPECBOOK_TEST_DATABASE_URL" }, () => {
  let db: Db;
  let browser: Browser;
  let releases: ReleaseService;
  let io: Io;
  let out: string[] = [];
  let err: string[] = [];
  let stdin = "";

  before(async () => {
    db = await freshDb(url!);
    await seedAgents(db);
    browser = await chromium.launch({ headless: true });
    const runsDir = mkdtempSync(join(tmpdir(), "specbook-cli-"));
    releases = new ReleaseService({ db, runsDir, llm: null, qa: (d, o) => runQa({ distDir: d, outDir: o, browser, settleMs: 100 }) });
    const app = createApp({ db, llm: null, sonar: null, runsDir, releases });
    const h = async (method: string, path: string, body?: unknown): Promise<any> => {
      const r = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return r.json();
    };
    await h("POST", "/api/agents", { slug: "res-cli", name: "CLI resident", role: "resident", model: "gpt-6-astra", harness: "codex" });
    const token = (await h("POST", "/api/agents/res-cli/tokens")).token;
    await h("POST", "/api/ideas", { title: "CLI Idea", spec_md: "# CLI Idea" });
    await h("PUT", "/api/ideas/cli-idea/owner", { agent: "res-cli" });
    await h("POST", "/api/ideas/cli-idea/comments", { body_md: "hello @res-cli" });
    io = {
      env: { SPECBOOK_URL: "http://specbook.test", SPECBOOK_AGENT_TOKEN: token },
      fetch: (async (u: string, init: RequestInit) => app.fetch(new Request(u, init))) as typeof fetch,
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      stdin: async () => stdin,
    };
  });
  after(async () => {
    await releases?.idle();
    await browser?.close();
    await db?.end();
  });
  const cli = async (...argv: string[]) => {
    out = [];
    err = [];
    const code = await run(argv, io);
    return { code, out: out.join(""), err: err.join("") };
  };

  test("inbox, comment, spec update, release, claim errors", async () => {
    const inbox = await cli("inbox", "--json");
    assert.equal(inbox.code, 0, inbox.err);
    const events = JSON.parse(inbox.out);
    assert.deepEqual(events.map((e: any) => e.kind), ["owner_assigned", "mention"]);
    assert.equal((await cli("inbox", "read", "--all")).out, "marked 2 read\n");

    const c = await cli("comment", "cli-idea", "Will do: a counter.", "--json");
    assert.equal(c.code, 0, c.err);
    assert.equal(JSON.parse(c.out).body_md, "Will do: a counter.");

    stdin = "# CLI Idea\n\n## Acceptance checks\n- counter";
    const s = await cli("spec", "update", "cli-idea", "-", "--note", "add acceptance");
    assert.equal(s.code, 0, s.err);
    assert.equal((await cli("spec", "get", "cli-idea")).out, `${stdin}\n`);
    const show = JSON.parse((await cli("show", "cli-idea", "--json")).out);
    assert.equal(show.spec_revisions[0].note, "add acceptance");

    const ws = mkdtempSync(join(tmpdir(), "sb-cli-ws-"));
    mkdirSync(join(ws, "dist"));
    writeFileSync(
      join(ws, "dist", "index.html"),
      `<!doctype html><body style="margin:0;background:#eef"><h1 style="background:#4f46e5;color:#fff;padding:20px">Counter</h1><button id=b style="background:#10b981;color:#fff;padding:12px">0</button><script>let n=0;b.onclick=()=>b.textContent=++n</script></body>`,
    );
    const rel = await cli("release", "cli-idea", join(ws, "dist"), "--commit", "c".repeat(40), "--session", "thread-1");
    assert.equal(rel.code, 0, rel.err + rel.out);
    assert.match(rel.out, /live at http:\/\/specbook\.test\/demos\/cli-idea\/[0-9a-f-]+\//);

    writeFileSync(join(ws, "dist", "index.html"), "<!doctype html><body></body>");
    const bad = await cli("release", "cli-idea", join(ws, "dist"), "--commit", "d".repeat(40));
    assert.equal(bad.code, 1);
    assert.match(bad.out, /FAILED layer 1/);

    const claim = await cli("claim", "no-such-idea");
    assert.equal(claim.code, 1);
    assert.match(claim.err, /404 idea not found/);
    io.env = { ...io.env, SPECBOOK_AGENT_TOKEN: "sbk_revoked" };
    assert.match((await cli("me")).err, /401/);

    // without a token, read commands go through the human API
    io.env = { SPECBOOK_URL: "http://specbook.test" };
    const list = await cli("ideas", "--json");
    assert.equal(list.code, 0, list.err);
    assert.ok(JSON.parse(list.out).some((i: any) => i.slug === "cli-idea"));
    const shown = await cli("show", "cli-idea");
    assert.equal(shown.code, 0, shown.err);
    assert.match(shown.out, /owner: res-cli/);
    const spec = await cli("spec", "get", "cli-idea");
    assert.equal(spec.code, 0, spec.err);
    assert.equal((await cli("comment", "cli-idea", "hi")).code, 2);
    assert.equal((await cli("ideas", "--mine")).code, 2);
  });
});

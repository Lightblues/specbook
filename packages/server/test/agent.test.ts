// specbook-007: agent tokens, inbox fan-out, ownership, spec revisions, proposals and releases.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { runQa } from "@specbook/runner";
import { chromium, type Browser } from "playwright";
import { createApp } from "../src/app.ts";
import { seedAgents, type Db } from "../src/db/index.ts";
import { hashToken, mentionedSlugs } from "../src/platform.ts";
import { ReleaseService, siteRootOf } from "../src/release.ts";
import { fakeLlm, freshDb, testDatabaseUrl } from "./helpers.ts";

const url = testDatabaseUrl();

const VERDICT = (pass: boolean) =>
  JSON.stringify({
    pass,
    summary: pass ? "Looks right." : "The timer never starts.",
    blockers: pass ? [] : ["clicking Start does nothing"],
    majors: [],
    minors: [],
    scores: { spec_coverage: 5, functionality: 3, visual_quality: 6, mobile: 6 },
    checks: [],
    change_request: null,
  });

const GOOD = `<!doctype html><html><head><meta name=viewport content="width=device-width"><style>
body{font-family:sans-serif;margin:0;background:#f4f4f5} header{background:#4f46e5;color:#fff;padding:24px}
button{background:#10b981;color:#fff;border:0;padding:12px 20px;font-size:18px;margin:16px}
</style></head><body><header><h1>Counter</h1></header><button id=b>Clicked 0</button>
<script>let n=0;b.onclick=()=>b.textContent='Clicked '+(++n)</script></body></html>`;

/** Looks fine on load, but its only button throws: only the click-through can catch it. */
const THROWS_ON_CLICK = GOOD.replace("b.onclick=()=>b.textContent='Clicked '+(++n)", "b.onclick=()=>{ state.count++ }");

function tarball(files: Record<string, string>, wrap?: string): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "sb-rel-src-"));
  const root = wrap ? join(dir, wrap) : dir;
  mkdirSync(root, { recursive: true });
  for (const [k, v] of Object.entries(files)) writeFileSync(join(root, k), v);
  const out = join(mkdtempSync(join(tmpdir(), "sb-rel-tgz-")), "dist.tar.gz");
  execFileSync("tar", ["-czf", out, "-C", dir, "."]);
  return new Uint8Array(readFileSync(out));
}

describe("click-through in the deterministic smoke", () => {
  let browser: Browser;
  before(async () => {
    browser = await chromium.launch({ headless: true });
  });
  after(async () => {
    await browser?.close();
  });
  const smoke = (html: string) => {
    const d = mkdtempSync(join(tmpdir(), "sb-ct-"));
    writeFileSync(join(d, "index.html"), html);
    return runQa({ distDir: d, outDir: join(d, "..", `${d.split("/").pop()}-qa`), browser, settleMs: 100 });
  };
  test("a page whose button throws fails; a working one passes and records its clicks", async () => {
    const ok = await smoke(GOOD);
    assert.equal(ok.pass, true, ok.failures.join("; "));
    assert.equal(ok.viewports[0].click_through?.clicked, 1);
    const bad = await smoke(THROWS_ON_CLICK);
    assert.equal(bad.pass, false);
    assert.ok(bad.failures.some((f) => /click-through: 1 control\(s\) raised errors: clicking "Clicked 0"/.test(f)), bad.failures.join("; "));
  });
});

test("mentions and site roots", () => {
  assert.deepEqual(mentionedSlugs("hey @Resident-a and @qa-cross-model, not me@mail.com or @@x"), ["resident-a", "qa-cross-model"]);
  const d = mkdtempSync(join(tmpdir(), "sb-root-"));
  mkdirSync(join(d, "dist"));
  writeFileSync(join(d, "dist", "index.html"), "x");
  assert.equal(siteRootOf(d), join(d, "dist"));
});

describe("agent platform against specbook_test", { skip: url ? false : "no SPECBOOK_TEST_DATABASE_URL" }, () => {
  let db: Db;
  let runsDir: string;
  let browser: Browser;
  let releases: ReleaseService;
  let app: ReturnType<typeof createApp>;
  let reviewReply = VERDICT(true);
  const llm = fakeLlm(() => reviewReply);
  let alice = "";
  let bob = "";
  let aliceTokenId = "";

  const req = async (method: string, path: string, o: { token?: string; body?: unknown; form?: FormData } = {}) => {
    const headers: Record<string, string> = {};
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.body !== undefined) headers["content-type"] = "application/json";
    const res = await app.request(path, { method, headers, body: o.form ?? (o.body === undefined ? undefined : JSON.stringify(o.body)) });
    const text = await res.text();
    let json: any = text;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: res.status, json };
  };
  const human = (method: string, path: string, body?: unknown) => req(method, path, { body });
  const inbox = async (token: string) => (await req("GET", "/api/agent/inbox", { token })).json as any[];
  const newIdea = async (title: string, owner?: string) => {
    const idea = (await human("POST", "/api/ideas", { title, spec_md: `# ${title}\n\n## Acceptance checks\n- a counter goes up on click` })).json;
    if (owner) assert.equal((await human("PUT", `/api/ideas/${idea.slug}/owner`, { agent: owner })).status, 200);
    return idea;
  };
  const release = (token: string, slug: string, archive: Uint8Array, meta: Record<string, unknown> = { git_commit: "a".repeat(40) }) => {
    const form = new FormData();
    form.set("dist", new File([new Uint8Array(archive)], "dist.tar.gz", { type: "application/gzip" }));
    form.set("meta", JSON.stringify(meta));
    return req("POST", `/api/agent/ideas/${slug}/releases`, { token, form });
  };

  before(async () => {
    db = await freshDb(url!);
    await seedAgents(db);
    runsDir = mkdtempSync(join(tmpdir(), "specbook-agent-"));
    browser = await chromium.launch({ headless: true });
    releases = new ReleaseService({ db, runsDir, llm, qa: (d, out) => runQa({ distDir: d, outDir: out, browser, settleMs: 100 }) });
    app = createApp({ db, llm: null, sonar: null, runsDir, releases });
    for (const slug of ["resident-a", "resident-b"])
      assert.equal((await human("POST", "/api/agents", { slug, name: slug, role: "resident", model: "claude-opus-5.5", harness: "claude" })).status, 201);
    const a = await human("POST", "/api/agents/resident-a/tokens", { name: "test" });
    assert.equal(a.status, 201);
    alice = a.json.token;
    aliceTokenId = a.json.id;
    bob = (await human("POST", "/api/agents/resident-b/tokens")).json.token;
  });
  after(async () => {
    await releases?.idle();
    await browser?.close();
    await db?.end();
  });

  test("token auth: only the hash is stored; missing, wrong and revoked tokens are 401", async () => {
    assert.match(alice, /^sbk_[A-Za-z0-9_-]{40,}$/);
    const rows = (await db.query(`SELECT * FROM agent_tokens`)).rows;
    assert.equal(rows.length, 2);
    for (const r of rows) assert.ok(!Object.values(r).some((v) => v === alice || v === bob), "plaintext token stored");
    assert.ok(rows.some((r) => r.token_hash === hashToken(alice)));
    const listed = (await human("GET", "/api/agents/resident-a/tokens")).json;
    assert.equal(listed.length, 1);
    assert.equal(listed[0].token, undefined);
    assert.equal(listed[0].token_hash, undefined);

    const me = await req("GET", "/api/agent/me", { token: alice });
    assert.equal(me.status, 200);
    assert.equal(me.json.agent.slug, "resident-a");
    assert.equal((await req("GET", "/api/agent/me")).status, 401);
    assert.equal((await req("GET", "/api/agent/me", { token: "sbk_wrong" })).status, 401);
    assert.equal((await req("GET", "/api/agent/me", { token: alice.slice(0, -1) + (alice.endsWith("A") ? "B" : "A") })).status, 401);

    const extra = (await human("POST", "/api/agents/resident-a/tokens", { name: "to revoke" })).json;
    assert.equal((await req("GET", "/api/agent/me", { token: extra.token })).status, 200);
    assert.equal((await human("POST", `/api/agent-tokens/${extra.id}/revoke`)).status, 200);
    assert.equal((await req("GET", "/api/agent/me", { token: extra.token })).status, 401);
    // A disabled agent's tokens stop working too.
    await human("PATCH", "/api/agents/resident-b", { enabled: false });
    assert.equal((await req("GET", "/api/agent/me", { token: bob })).status, 401);
    await human("PATCH", "/api/agents/resident-b", { enabled: true });
    assert.equal((await req("GET", "/api/agent/me", { token: bob })).status, 200);
    assert.ok(aliceTokenId);
  });

  test("owner-only spec update writes a revision; others get 403", async () => {
    const idea = await newIdea("Spec Owner", "resident-a");
    const up = await req("PUT", `/api/agent/ideas/${idea.slug}/spec`, { token: alice, body: { body_md: "# v2\n\n- more", note: "tighten scope" } });
    assert.equal(up.status, 201, JSON.stringify(up.json));
    const spec = (await req("GET", `/api/agent/ideas/${idea.slug}/spec`, { token: bob })).json;
    assert.equal(spec.spec_md, "# v2\n\n- more");
    assert.equal(spec.revisions.length, 1);
    assert.equal(spec.revisions[0].note, "tighten scope");
    assert.equal(spec.revisions[0].agent_slug, "resident-a");
    assert.equal((await req("PUT", `/api/agent/ideas/${idea.slug}/spec`, { token: bob, body: { body_md: "x", note: "hijack" } })).status, 403);
    assert.equal((await req("PUT", `/api/agent/ideas/${idea.slug}/spec`, { token: alice, body: { body_md: "x" } })).status, 400, "a note is required");
    // A human spec edit is a revision too.
    await human("PATCH", `/api/ideas/${idea.slug}`, { spec_md: "# v3", note: "human fix" });
    const d = (await req("GET", `/api/agent/ideas/${idea.slug}`, { token: alice })).json;
    assert.equal(d.spec_revisions.length, 2);
    assert.equal(d.spec_revisions[0].author_type, "human");
    assert.equal(d.owner.slug, "resident-a");
    assert.ok(d.timeline.some((e: any) => e.type === "spec_revision" && e.note === "tighten scope"));
    const audit = (await db.query(`SELECT action FROM agent_actions WHERE idea_id = $1`, [idea.id])).rows;
    assert.deepEqual(audit.map((r) => r.action), ["spec_update"]);
    // The web UI reads the history with bodies, newest first (specbook-009).
    const hist = (await human("GET", `/api/ideas/${idea.slug}/spec-revisions`)).json;
    assert.deepEqual(hist.map((r: any) => r.body_md), ["# v3", "# v2\n\n- more"]);
  });

  test("inbox fan-out: human comment, @mention, agent comment, rating; mark read", async () => {
    await req("POST", "/api/agent/inbox/read", { token: alice, body: { all: true } });
    await req("POST", "/api/agent/inbox/read", { token: bob, body: { all: true } });
    const idea = await newIdea("Fan Out", "resident-a");
    let a = await inbox(alice);
    assert.deepEqual(a.map((e) => e.kind), ["owner_assigned"]);

    await human("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "Make it purple" });
    await human("POST", `/api/ideas/${idea.slug}/comments`, { body_md: "@resident-b what do you think? cc @resident-a" });
    const bc = await req("POST", `/api/agent/ideas/${idea.slug}/comments`, { token: bob, body: { body_md: "Purple is fine." } });
    assert.equal(bc.status, 201);
    assert.equal(bc.json.author_type, "agent");
    await human("POST", `/api/entries/${idea.slug}/ratings`, { stars: 2, state: "tried", note: "too slow" });
    // The owner's own comment does not notify the owner.
    await req("POST", `/api/agent/ideas/${idea.slug}/comments`, { token: alice, body: { body_md: "On it.", parent_id: bc.json.id } });

    a = await inbox(alice);
    assert.deepEqual(a.map((e) => e.kind), ["owner_assigned", "comment", "mention", "comment", "rating"]);
    assert.equal(a[3].actor, "resident-b");
    assert.equal(a[4].summary, 'Rated "Fan Out": 2/5 · tried · too slow');
    const b = await inbox(bob);
    assert.deepEqual(b.map((e) => [e.kind, e.idea_slug]), [["mention", idea.slug]]);

    const r = await req("POST", "/api/agent/inbox/read", { token: alice, body: { ids: [a[0].id, a[1].id, b[0].id] } });
    assert.equal(r.json.marked, 2, "another agent's event is not marked");
    assert.equal((await inbox(alice)).length, 3);
    assert.equal((await inbox(bob)).length, 1);
    assert.equal((await req("GET", "/api/agent/inbox?all=1", { token: alice })).json.filter((e: any) => e.idea_id === idea.id).length, 5);
    assert.equal((await req("GET", "/api/agent/me", { token: alice })).json.unread, 3);
  });

  test("proposal -> human approve -> owned idea and proposal_approved", async () => {
    await req("POST", "/api/agent/inbox/read", { token: bob, body: { all: true } });
    const p = await req("POST", "/api/agent/ideas", { token: bob, body: { title: "Bob's Proposal", summary: "a tiny thing", spec_md: "# P", tags: ["x"] } });
    assert.equal(p.status, 201);
    assert.equal(p.json.status, "proposed");
    assert.equal(p.json.owner_agent_id, null);
    assert.equal((await req("POST", `/api/agent/ideas/${p.json.slug}/claim`, { token: alice })).status, 409, "a proposal cannot be claimed");
    // A human comment on a proposal reaches its proposer.
    await human("POST", `/api/ideas/${p.json.slug}/comments`, { body_md: "why?" });
    // A rating is a judgment, not an approval.
    await human("POST", `/api/entries/${p.json.slug}/ratings`, { stars: 4 });
    assert.equal((await human("GET", `/api/ideas/${p.json.slug}`)).json.status, "proposed");
    // Ratings are the human's: an agent token is refused.
    assert.equal((await req("POST", `/api/entries/${p.json.slug}/ratings`, { token: bob, body: { stars: 5 } })).status, 403);
    const up = await human("POST", `/api/entries/${p.json.slug}/approve`, { note: "go" });
    assert.equal(up.status, 200);
    assert.equal((await human("POST", `/api/entries/${p.json.slug}/approve`)).status, 409, "only a proposal can be approved");
    const d = (await human("GET", `/api/ideas/${p.json.slug}`)).json;
    assert.equal(d.status, "captured");
    assert.equal(d.owner.slug, "resident-b");
    assert.equal(d.proposed_by.slug, "resident-b");
    assert.deepEqual((await inbox(bob)).map((e) => e.kind), ["comment", "proposal_approved"]);
    assert.equal((await req("PUT", `/api/agent/ideas/${p.json.slug}/spec`, { token: bob, body: { body_md: "# P2", note: "after approval" } })).status, 201);
  });

  test("claim an unowned idea, refuse a taken one, unclaim with a reason", async () => {
    const idea = await newIdea("Claimable");
    assert.equal((await req("POST", `/api/agent/ideas/${idea.slug}/claim`, { token: alice })).json.owner_agent_id !== null, true);
    assert.equal((await req("POST", `/api/agent/ideas/${idea.slug}/claim`, { token: bob })).status, 409);
    assert.equal((await req("POST", `/api/agent/ideas/${idea.slug}/unclaim`, { token: bob, body: { reason: "x" } })).status, 403);
    assert.equal((await req("POST", `/api/agent/ideas/${idea.slug}/unclaim`, { token: alice, body: { reason: "not my taste" } })).status, 200);
    assert.equal((await req("POST", `/api/agent/ideas/${idea.slug}/claim`, { token: bob })).status, 200);
    const mine = (await req("GET", "/api/agent/ideas?mine=1", { token: bob })).json;
    assert.ok(mine.some((i: any) => i.slug === idea.slug));
    assert.equal(mine[0].spec_md, undefined);
  });

  test("release gate: broken dist fails layer 1 and is not published; non-owner 403", async () => {
    const idea = await newIdea("Release Broken", "resident-a");
    assert.equal((await release(bob, idea.slug, tarball({ "index.html": GOOD }))).status, 403);
    const r = await release(alice, idea.slug, tarball({ "index.html": THROWS_ON_CLICK }));
    assert.equal(r.status, 422, JSON.stringify(r.json));
    assert.equal(r.json.status, "failed");
    assert.equal(r.json.preview_url, null);
    assert.equal(r.json.trigger, "release");
    assert.ok(r.json.qa_report_json.failures.some((f: string) => /click-through/.test(f)));
    assert.equal(r.json.qa_report_json.review.status, "not_run");
    assert.equal(existsSync(join(runsDir, idea.slug, r.json.id, "dist")), false);
    assert.equal((await req("GET", `/demos/${idea.slug}/${r.json.id}/`)).status, 404);
    // Not a tar.gz, and an archive with a symlink, are refused before QA.
    const junk = await release(alice, idea.slug, new TextEncoder().encode("not a tarball"));
    assert.equal(junk.json.status, "failed");
    assert.match(junk.json.qa_report_json.failures[0], /not a readable tar\.gz/);
    const dir = mkdtempSync(join(tmpdir(), "sb-link-"));
    writeFileSync(join(dir, "index.html"), GOOD);
    execFileSync("ln", ["-s", "/etc/passwd", join(dir, "leak")]);
    const tgz = join(dir, "..", `${dir.split("/").pop()}.tgz`);
    execFileSync("tar", ["-czf", tgz, "-C", dir, "."]);
    const link = await release(alice, idea.slug, new Uint8Array(readFileSync(tgz)));
    assert.match(link.json.qa_report_json.failures[0], /only files and directories/);
    assert.equal((await human("GET", `/api/ideas/${idea.slug}`)).json.status, "shortlisted");
  });

  test("release gate: a good dist publishes even when the advisory review says FAIL", async () => {
    await req("POST", "/api/agent/inbox/read", { token: alice, body: { all: true } });
    const idea = await newIdea("Release Good", "resident-a");
    reviewReply = VERDICT(false);
    const r = await release(alice, idea.slug, tarball({ "index.html": GOOD }, "dist"), {
      git_commit: "b".repeat(40),
      etho_session_id: "sess-123",
      tokens: 1000,
      cost_usd: 0.5,
      note: "first cut",
    });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.status, "live");
    assert.equal(r.json.qa_pass, true);
    assert.equal(r.json.preview_url, `/demos/${idea.slug}/${r.json.id}/`);
    assert.equal(r.json.git_commit, "b".repeat(40));
    assert.equal(r.json.etho_session_id, "sess-123");
    const page = await app.request(`/demos/${idea.slug}/${r.json.id}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Counter/);
    await releases.waitForReview(r.json.id);
    const b = (await human("GET", `/api/builds/${r.json.id}`)).json;
    assert.equal(b.status, "live", "the advisory review never unpublishes");
    assert.equal(b.qa_report_json.review.status, "failed");
    assert.equal(b.qa_report_json.review.advisory, true);
    assert.equal(llm.calls.at(-1)!.model, "gpt-6-astra", "reviewed by another family");
    const d = (await human("GET", `/api/ideas/${idea.slug}`)).json;
    assert.equal(d.status, "live");
    const qaComment = d.comments.find((c: any) => c.agent_slug === "qa-cross-model");
    assert.match(qaComment.body_md, /QA review \(advisory\).*FAIL/);
    assert.match(qaComment.body_md, /clicking Start does nothing/);
    const a = await inbox(alice);
    assert.ok(a.some((e) => e.kind === "review" && e.ref === r.json.id && /^FAIL/.test(e.summary)), JSON.stringify(a));
    // Audit: the release is a run of the owner, and an agent action.
    const run = (await db.query(`SELECT * FROM runs WHERE build_id = $1 AND kind = 'release'`, [r.json.id])).rows[0];
    assert.equal(run.status, "succeeded");
    assert.equal(run.model, "claude-opus-5.5");
    assert.equal(run.harness, "claude");
    assert.equal(run.etho_session_id, "sess-123");
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM agent_actions WHERE action = 'release' AND ref = $1`, [r.json.id])).rows[0].n, 1);
    // Lineage: the next release points at this one.
    reviewReply = VERDICT(true);
    const r2 = await release(alice, idea.slug, tarball({ "index.html": GOOD }));
    assert.equal(r2.json.parent_build_id, r.json.id);
    await releases.waitForReview(r2.json.id);
  });
});

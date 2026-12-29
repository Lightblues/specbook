import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { localBlobs } from "../src/assets.ts";
import { defaultLinks, type BatonProject } from "../src/baton-sync.ts";
import { seedAgents, type Db } from "../src/db/index.ts";
import { normalizeTags, tagCounts, tagMatches, withArea } from "../src/entries.ts";
import { applyMigration, formatPlan, loadSeedRows, planMigration, readPrototype } from "../src/migrate-entries.ts";
import { client, freshDb, testDatabaseUrl } from "./helpers.ts";

const url = testDatabaseUrl();

test("tags: syntax, one area, nested matching and counts", () => {
  assert.deepEqual(normalizeTags([" Agent/Harness ", "agent/harness", "open source", "中文/标签"]), ["agent/harness", "open-source", "中文/标签"]);
  for (const bad of ["/x", "x/", "a//b", "-x", "a/b c!"]) assert.throws(() => normalizeTags([bad]), /bad tag/, bad);
  assert.deepEqual(withArea(["x"]), ["area/unsorted", "x"]);
  assert.deepEqual(withArea(["area/apps", "x"]), ["area/apps", "x"]);
  assert.throws(() => withArea(["area/apps", "area/eval"]), /exactly one area/);
  assert.throws(() => withArea(["area/apps/sub"]), /one level/);
  assert.equal(tagMatches(["agent/harness/claude"], "agent"), true);
  assert.equal(tagMatches(["agent/harness"], "agent/harness"), true);
  assert.equal(tagMatches(["agents"], "agent"), false);
  assert.deepEqual(tagCounts([{ tags: ["agent/harness"] }, { tags: ["agent", "agent/sdk"] }]), { agent: 2, "agent/harness": 1, "agent/sdk": 1 });
});

test("baton default links: served URL and GitHub repo", () => {
  const links = defaultLinks({ name: "sonar", repo: "Lightblues/sonar", serves: [{ url: "https://sonar.easonsi.site/health" }] });
  assert.deepEqual(
    links.map((l) => [l.kind, l.url]),
    [
      ["try", "https://sonar.easonsi.site/"],
      ["repo", "https://github.com/Lightblues/sonar"],
    ],
  );
});

describe("entries against specbook_test", { skip: url ? false : "no SPECBOOK_TEST_DATABASE_URL" }, () => {
  let db: Db;
  let call: ReturnType<typeof client>["call"];
  let projects: BatonProject[];
  before(async () => {
    db = await freshDb(url!);
    await seedAgents(db);
    projects = [
      { name: "alpha", summary: "Alpha does a", status: "active", area: "agent-infra", scope: "personal", origin: "own", layer: "tool", uses: [{ project: "beta", via: "api" }, { project: "caddy", via: "infra" }], repo: "Lightblues/alpha", live: { forge: { counts: { done: 3, todo: 1 }, open: 1 } } },
      { name: "beta", summary: "Beta does b", status: "retired", area: "knowledge", scope: "personal", origin: "own", layer: "app" },
      { name: "teamrepo", summary: "a work repo", status: "active", scope: "work", origin: "team", layer: "tool" },
    ];
    ({ call } = client({ db, llm: null, sonar: null, baton: async () => projects, blobs: localBlobs(mkdtempSync(join(tmpdir(), "sb-assets-"))) }));
  });
  after(async () => {
    await db?.end();
  });

  test("an entry needs one area tag; nested tag filter on the list", async () => {
    assert.equal((await call("POST", "/api/entries", { title: "Two areas", tags: ["area/a", "area/b"] })).status, 400);
    const e = await call("POST", "/api/entries", { title: "Nested", kind: "external", tags: ["area/dev-tools", "agent/harness"], pitch: "one line" });
    assert.equal(e.status, 201);
    assert.equal(e.json.kind, "external");
    assert.equal(e.json.status, "active");
    const d = await call("POST", "/api/entries", { title: "No area" });
    assert.deepEqual(d.json.tags, ["area/unsorted"]);
    const hits = (await call("GET", "/api/entries?tag=agent")).json;
    assert.deepEqual(hits.map((r: any) => r.slug), ["nested"]);
    assert.equal((await call("GET", "/api/entries?tag=agent/harness&kind=external")).json.length, 1);
    assert.equal((await call("GET", "/api/entries?tag=agent&kind=idea")).json.length, 0);
    assert.equal((await call("GET", "/api/entries?q=one%20line")).json[0].slug, "nested");
    assert.equal((await call("PATCH", "/api/entries/nested", { tags: ["bad tag!"] })).status, 400);
  });

  test("relations read from both ends with the inverse label; an unknown target is 'no entry yet'", async () => {
    await call("POST", "/api/entries", { title: "Base Thing", slug: "base-thing", kind: "project" });
    await call("POST", "/api/entries", { title: "Child", slug: "child", relations: [{ relation: "extends", to: "base-thing" }, { relation: "similar", to: "ghost" }] });
    const out = (await call("GET", "/api/entries/child/related")).json;
    assert.deepEqual(out.map((r: any) => [r.direction, r.label, r.slug, r.title]), [
      ["out", "extends", "base-thing", "Base Thing"],
      ["out", "similar to", "ghost", null],
    ]);
    const inn = (await call("GET", "/api/entries/base-thing/related")).json;
    assert.deepEqual(inn.map((r: any) => [r.direction, r.label, r.slug]), [["in", "extended by", "child"]]);
    assert.equal((await call("POST", "/api/entries/child/relations", { relation: "extends", to: "child" })).status, 400);
    assert.equal((await call("POST", "/api/entries/child/relations", { relation: "likes", to: "x1" })).status, 400);
    // Renaming the target keeps the edge (former_slugs).
    await call("PATCH", "/api/entries/base-thing", { slug: "base-thing-2" });
    assert.equal((await call("GET", "/api/entries/child/related")).json[0].slug, "base-thing-2");
    assert.equal((await call("GET", "/api/entries/base-thing")).json.slug, "base-thing-2", "the old slug still resolves");
    assert.equal((await call("GET", "/api/entries/base-thing-2/related")).json.length, 1);
    assert.equal((await call("DELETE", "/api/entries/child/relations", { relation: "similar", to: "ghost" })).status, 200);
  });

  test("ratings are an appended history; the newest is current", async () => {
    await call("POST", "/api/entries", { title: "Rated", slug: "rated" });
    assert.equal((await call("POST", "/api/entries/rated/ratings", {})).status, 400);
    assert.equal((await call("POST", "/api/entries/rated/ratings", { stars: 6 })).status, 400);
    assert.equal((await call("POST", "/api/entries/rated/ratings", { state: "loved" })).status, 400);
    await call("POST", "/api/entries/rated/ratings", { stars: 5, state: "want", note: "first" });
    await call("POST", "/api/entries/rated/ratings", { stars: 3, state: "tried", note: "second" });
    const hist = (await call("GET", "/api/entries/rated/ratings")).json;
    assert.deepEqual(hist.map((r: any) => r.note), ["second", "first"]);
    const d = (await call("GET", "/api/entries/rated")).json;
    assert.equal(d.rating.stars, 3);
    assert.equal(d.rating.state, "tried");
    assert.equal(d.ratings.length, 2);
    assert.ok(d.timeline.filter((e: any) => e.type === "rating").length === 2);
    const list = (await call("GET", "/api/entries?min_stars=3&state=tried")).json;
    assert.ok(list.some((r: any) => r.slug === "rated" && r.rating.stars === 3));
    assert.equal((await call("GET", "/api/entries?min_stars=4")).json.some((r: any) => r.slug === "rated"), false);
    const sorted = (await call("GET", "/api/entries?sort=stars")).json;
    assert.equal(sorted[0].slug, "rated");
  });

  test("docs: index is the main doc, topic docs have their own revisions", async () => {
    await call("POST", "/api/entries", { title: "Docs", slug: "docs-entry", spec_md: "# Main" });
    assert.equal((await call("PUT", "/api/entries/docs-entry/docs/protocol", { body_md: "# P1", title: "Protocol", note: "first" })).status, 201);
    await call("PUT", "/api/entries/docs-entry/docs/protocol", { body_md: "# P2", note: "second" });
    assert.equal((await call("PUT", "/api/entries/docs-entry/docs/Bad Path", { body_md: "x", note: "n" })).status, 400);
    const docs = (await call("GET", "/api/entries/docs-entry/docs")).json;
    assert.deepEqual(docs.map((d: any) => [d.path, d.title]), [
      ["index", "Overview"],
      ["protocol", "Protocol"],
    ]);
    assert.equal((await call("GET", "/api/entries/docs-entry/docs/protocol")).json.body_md, "# P2");
    assert.equal((await call("GET", "/api/entries/docs-entry/docs/index")).json.body_md, "# Main");
    const revs = (await call("GET", "/api/entries/docs-entry")).json.timeline.filter((e: any) => e.type === "spec_revision");
    assert.deepEqual(revs.map((r: any) => r.doc), ["protocol", "protocol"]);
  });

  test("assets upload locally and are served back", async () => {
    const { app } = client({ db, llm: null, sonar: null, blobs: localBlobs(mkdtempSync(join(tmpdir(), "sb-assets-"))) });
    const form = new FormData();
    form.append("file", new File([new Uint8Array([137, 80, 78, 71])], "diagram.png", { type: "image/png" }));
    const up = await app.request("/api/entries/docs-entry/assets", { method: "POST", body: form });
    assert.equal(up.status, 201);
    const row = (await up.json()) as any;
    assert.equal(row.ref, "assets/diagram.png");
    const got = await app.request("/api/entries/docs-entry/assets/diagram.png");
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("content-type"), "image/png");
    assert.equal((await call("GET", "/api/entries/docs-entry")).json.assets.length, 1);
  });

  test("topics resolve with a resolution; replies attach to the top-level topic", async () => {
    await call("POST", "/api/entries", { title: "Topics", slug: "topics" });
    const t = (await call("POST", "/api/entries/topics/comments", { body_md: "Should it be offline?" })).json;
    const r1 = (await call("POST", "/api/entries/topics/comments", { body_md: "yes", parent_id: t.id })).json;
    const r2 = (await call("POST", "/api/entries/topics/comments", { body_md: "reply to reply", parent_id: r1.id })).json;
    assert.equal(r2.parent_id, t.id);
    assert.equal((await call("POST", `/api/entries/topics/comments/${r1.id}/resolve`, {})).status, 404, "a reply is not a topic");
    const res = await call("POST", `/api/entries/topics/comments/${t.id}/resolve`, { resolution: "offline first" });
    assert.equal(res.json.topic_state, "resolved");
    assert.equal(res.json.resolution, "offline first");
    assert.equal((await call("POST", `/api/entries/topics/comments/${t.id}/reopen`, {})).json.topic_state, "open");
  });

  test("baton sync is idempotent and never overwrites human fields", async () => {
    const r1 = (await call("POST", "/api/sync/baton")).json;
    assert.deepEqual(r1.created.sort(), ["alpha", "beta"]);
    assert.equal(r1.relations.added, 1, "infra edges are not relations");
    const a = (await call("GET", "/api/entries/alpha")).json;
    assert.equal(a.kind, "project");
    assert.equal(a.source, "baton:alpha");
    assert.deepEqual(a.tags, ["area/agent-infra"]);
    assert.equal(a.synced.forge.done, 3);
    assert.equal(a.links[0].url, "https://github.com/Lightblues/alpha");
    assert.equal((await call("GET", "/api/entries/beta")).json.status, "retired");
    assert.deepEqual((await call("GET", "/api/entries/beta/related")).json.map((r: any) => [r.label, r.slug]), [["used by", "alpha"]]);

    const r2 = (await call("POST", "/api/sync/baton")).json;
    assert.deepEqual([r2.created, r2.updated, r2.unchanged, r2.relations], [[], [], 2, { added: 0, removed: 0 }]);

    // The user edits human fields; baton changes its own.
    await call("PATCH", "/api/entries/alpha", { title: "Alpha (mine)", pitch: "my pitch", tags: ["area/apps", "x"], spec_md: "# mine", note: "edit" });
    await call("POST", "/api/entries/alpha/relations", { relation: "uses", to: "gamma" });
    projects[0] = { ...projects[0], summary: "Alpha does A now", status: "parked", uses: [] };
    const r3 = (await call("POST", "/api/sync/baton")).json;
    assert.deepEqual(r3.updated.sort(), ["alpha", "beta"], "beta: its used_by changed");
    assert.equal(r3.relations.removed, 1);
    const a2 = (await call("GET", "/api/entries/alpha")).json;
    assert.equal(a2.title, "Alpha (mine)");
    assert.equal(a2.pitch, "my pitch");
    assert.deepEqual(a2.tags, ["area/apps", "x"]);
    assert.equal(a2.spec_md, "# mine");
    assert.equal(a2.status, "parked");
    assert.equal(a2.synced.summary, "Alpha does A now");
    assert.deepEqual(a2.related.map((r: any) => [r.origin, r.slug]), [["human", "gamma"]]);

    // Out of scope (work, third-party, infra…): never created; an entry synced earlier is hidden, not deleted.
    assert.equal((await call("GET", "/api/entries/teamrepo")).status, 404);
    projects[1] = { ...projects[1], scope: "work" };
    await call("POST", "/api/sync/baton");
    const list = (await call("GET", "/api/entries?kind=project")).json.map((e: any) => e.slug);
    assert.ok(list.includes("alpha") && !list.includes("beta"));
    assert.ok((await call("GET", "/api/entries?kind=project&hidden=1")).json.some((e: any) => e.slug === "beta"));
    assert.equal((await call("GET", "/api/entries/beta")).status, 200);
    projects[1] = { ...projects[1], scope: "personal" };
    await call("POST", "/api/sync/baton");
    assert.ok((await call("GET", "/api/entries?kind=project")).json.some((e: any) => e.slug === "beta"), "back in scope: shown again");
  });

  test("migration: a dry-run plan on a fixture, then applying it releases owners and loads the prototype", async () => {
    // Fixture: two seeded ideas (one project-like, owned by a resident; one life idea) and a two-entry prototype.
    const owner = (await db.query<{ id: string }>(`INSERT INTO agents (slug, name, role) VALUES ('res-mig', 'Res', 'resident') RETURNING id`)).rows[0].id;
    await db.query(`INSERT INTO ideas (slug, title, spec_md, tags, owner_agent_id) VALUES ('agent-kiln', 'Kiln seed', '# seed spec', '{agent,active}', $1)`, [owner]);
    await db.query(`INSERT INTO ideas (slug, title, tags) VALUES ('travel-handbook', 'Travel', '{life,travel,active}')`);
    const dir = mkdtempSync(join(tmpdir(), "sb-proto-"));
    mkdirSync(join(dir, "kiln"));
    writeFileSync(
      join(dir, "kiln", "index.md"),
      "---\nkind: project\nslug: kiln\ntitle: kiln\npitch: long agent runs\nstatus: active\nsource: baton:kiln\nadded: 2026-11-01\nratings:\n  - {at: 2026-11-02, state: using}\n  - {at: 2026-10-01, stars: 4, state: want, sample: true}\ntags: [area/agent-infra, experiments]\nlinks:\n  - {label: Repo, url: \"https://github.com/Lightblues/kiln\", kind: repo}\nrelations:\n  - {relation: uses, to: forge}\n---\n\n## 有意思在哪\n\n- body\n",
    );
    writeFileSync(join(dir, "kiln", "loop.md"), "---\ntitle: The loop\n---\n\n# loop\n");
    mkdirSync(join(dir, "folo"));
    writeFileSync(join(dir, "folo", "index.md"), "---\nkind: external\nslug: folo\ntitle: Folo\npitch: rss\nstatus: active\nadded: 2026-08-12\ntags: [area/reading]\nrelations:\n  - {relation: used_by, to: kiln}\n---\n\nbody\n");
    const proto = readPrototype(dir);
    assert.deepEqual(proto.map((p) => p.slug), ["folo", "kiln"]);
    assert.equal(proto[1].ratings[0].at, "2026-11-02");
    assert.equal(proto[1].docs[0].title, "The loop");

    const rows = (await loadSeedRows(db)).filter((r) => ["agent-kiln", "travel-handbook"].includes(r.slug));
    const baton = new Map([["kiln", { status: "active", area: "agent-infra" }]]);
    const plan = planMigration(rows, proto, baton);
    assert.deepEqual(
      plan.map((s) => [s.action, s.slug, s.kind, s.rename ?? null, s.release ?? null, s.tags[0]]),
      [
        ["update", "agent-kiln", "project", "kiln", "res-mig", "area/agent-infra"],
        ["update", "travel-handbook", "idea", null, null, "area/life"],
        ["create", "folo", "external", null, null, "area/reading"],
      ],
    );
    assert.match(formatPlan(plan), /3 entries: 1 project, 1 idea, 1 external; 1 to create, 1 renames, 1 owners released/);
    // A dry run writes nothing.
    assert.equal((await db.query(`SELECT 1 FROM ideas WHERE slug = 'kiln'`)).rowCount, 0);

    await applyMigration(db, plan, proto);
    const k = (await call("GET", "/api/entries/agent-kiln")).json;
    assert.equal(k.slug, "kiln");
    assert.equal(k.kind, "project");
    assert.equal(k.owner, null);
    assert.equal(k.pitch, "long agent runs");
    assert.match(k.spec_md, /有意思在哪/);
    assert.equal(k.added, "2026-11-01");
    assert.deepEqual(k.ratings.map((r: any) => [r.state, r.sample]), [
      ["using", false],
      ["want", true],
    ]);
    assert.deepEqual(k.docs.map((d: any) => d.path), ["index", "loop"]);
    assert.deepEqual(k.related.filter((r: any) => r.direction === "out").map((r: any) => [r.relation, r.slug]).sort(), [["uses", "folo"], ["uses", "forge"]], "used_by on folo becomes kiln uses folo");
    assert.ok(k.timeline.some((e: any) => e.type === "owner_released"));
    const hist = (await call("GET", "/api/ideas/kiln/spec-revisions")).json;
    assert.deepEqual(hist.map((r: any) => r.body_md.trim()), ["## 有意思在哪\n\n- body", "# seed spec"], "the seed spec stays an earlier revision");
    const ev = (await db.query(`SELECT kind FROM inbox_events WHERE agent_id = $1`, [owner])).rows.map((r) => r.kind);
    assert.ok(ev.includes("owner_released"));
    assert.deepEqual((await call("GET", "/api/entries/travel-handbook")).json.tags, ["area/life", "life", "travel"]);
    assert.equal((await call("GET", "/api/entries/folo")).json.kind, "external");
    // Second run: nothing left to do.
    const again = planMigration((await loadSeedRows(db)).filter((r) => ["kiln", "travel-handbook", "folo"].includes(r.slug)), proto, baton);
    assert.equal(again.filter((s) => s.action === "create" || s.rename || s.release).length, 0);
    assert.equal(again.find((s) => s.slug === "travel-handbook")!.action, "unchanged");
    await applyMigration(db, again, proto);
    assert.equal((await call("GET", "/api/entries/kiln")).json.ratings.length, 2, "re-applying does not duplicate ratings");
  });
});

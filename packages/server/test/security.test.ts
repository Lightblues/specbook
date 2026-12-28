import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createApp } from "../src/app.ts";
import type { Db } from "../src/db/index.ts";
import { DEMO_SANDBOX_CSP } from "../src/security.ts";

// A synthetic gate key; the real one is pinned in the unit's env (GATE_ASSERTION_PUBKEY), never here.
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pubX = (publicKey.export({ format: "jwk" }) as { x: string }).x;
const other = generateKeyPairSync("ed25519").privateKey;

const APP = "specbook.easonsi.site";
const DEMO = "specbook-demos.easonsi.site";
const now = () => Math.floor(Date.now() / 1000);

function assertion(claims: Record<string, unknown> = {}, key: KeyObject = privateKey): string {
  const t = now();
  const p = Buffer.from(JSON.stringify({ v: 1, kid: "test", host: APP, owner: "eason", device: "mac", iat: t, exp: t + 60, ...claims })).toString("base64url");
  return `${p}.${sign(null, Buffer.from(p, "ascii"), key).toString("base64url")}`;
}

// No query reaches Postgres in these tests except /health's SELECT 1.
const db = { query: async () => ({ rows: [] }) } as unknown as Db;

const runsDir = mkdtempSync(join(tmpdir(), "specbook-sec-"));
mkdirSync(join(runsDir, "toy", "b1", "dist"), { recursive: true });
mkdirSync(join(runsDir, "toy", "b1", "qa"), { recursive: true });
writeFileSync(join(runsDir, "toy", "b1", "dist", "index.html"), "<h1>demo</h1>");
writeFileSync(join(runsDir, "toy", "b1", "qa", "desktop.png"), "png");
const webDist = mkdtempSync(join(tmpdir(), "specbook-sec-web-"));
writeFileSync(join(webDist, "index.html"), "<div id=root></div>");
writeFileSync(join(webDist, "manifest.webmanifest"), "{}");
writeFileSync(join(webDist, "version.json"), JSON.stringify({ id: "abc", commit: "1234567" }));

function make(security: Parameters<typeof createApp>[0]["security"]) {
  const app = createApp({ db, llm: null, sonar: null, runsDir, webDist, security, server: { version: "0.1.0", commit: "1234567", startedAt: "2026-12-28T00:00:00Z" } });
  return (path: string, headers: Record<string, string> = {}, method = "GET") => app.request(path, { method, headers });
}

const proxied = (host = APP, extra: Record<string, string> = {}) => ({ host, "x-forwarded-for": "203.0.113.9", ...extra });

describe("gate assertion auth", () => {
  const call = make({ gatePublicKey: pubX, demoOrigin: `https://${DEMO}` });

  test("plain loopback without gate headers is trusted (local tools)", async () => {
    assert.equal((await call("/api/meta", { host: "127.0.0.1:33049" })).status, 200);
  });

  test("a valid assertion through the gate is accepted", async () => {
    const r = await call("/api/meta", proxied(APP, { "x-gate-assertion": assertion() }));
    assert.equal(r.status, 200);
  });

  test("proxied without an assertion: 401", async () => {
    const r = await call("/api/meta", proxied());
    assert.equal(r.status, 401);
    assert.match((await r.json()).error, /assertion/);
  });

  test("a gate header alone marks the request proxied (X-Gate-Owner proves nothing)", async () => {
    assert.equal((await call("/api/meta", { host: APP, "x-gate-owner": "eason" })).status, 401);
  });

  test("bad signature, expired, wrong host, unknown owner: 401", async () => {
    const t = now();
    for (const [name, a] of [
      ["bad signature", assertion({}, other)],
      ["garbage", "not.an-assertion"],
      ["expired", assertion({ iat: t - 600, exp: t - 300 })],
      ["future", assertion({ iat: t + 600, exp: t + 660 })],
      ["wrong host", assertion({ host: "baton.easonsi.site" })],
      ["demo host assertion on the app host", assertion({ host: DEMO })],
      ["unknown owner", assertion({ owner: "mallory" })],
    ] as const)
      assert.equal((await call("/api/meta", proxied(APP, { "x-gate-assertion": a }))).status, 401, name);
  });

  test("two assertion headers are refused", async () => {
    const r = await call("/api/meta", proxied(APP, { "x-gate-assertion": `${assertion()}, ${assertion()}` }));
    assert.equal(r.status, 401);
  });

  test("fails closed without a pinned key", async () => {
    const noKey = make({ gatePublicKey: null });
    assert.equal((await noKey("/api/meta", proxied(APP, { "x-gate-assertion": assertion() }))).status, 401);
    assert.equal((await noKey("/ideas/x", proxied(APP, { "x-gate-assertion": assertion() }))).status, 401);
    assert.equal((await noKey("/api/meta", { host: "127.0.0.1" })).status, 200);
  });

  test("pages, demos and unknown hosts need the assertion too", async () => {
    assert.equal((await call("/ideas/x", proxied())).status, 401);
    assert.equal((await call("/demos/toy/b1/", proxied(DEMO))).status, 401);
    assert.equal((await call("/api/meta", proxied("evil.example", { "x-gate-assertion": assertion({ host: "evil.example" }) }))).status, 401);
  });

  test("public paths stay public; /health says no more than ok, db, commit", async () => {
    for (const p of ["/manifest.webmanifest", "/version.json"]) assert.equal((await call(p, proxied())).status, 200, p);
    const h = await call("/health", proxied());
    assert.equal(h.status, 200);
    assert.deepEqual(Object.keys(await h.json()).sort(), ["commit", "db", "ok"]);
    assert.equal((await call("/health", proxied(DEMO))).status, 200);
  });

  test("cross-site and same-site /api calls are refused even with a valid assertion", async () => {
    for (const site of ["same-site", "cross-site"])
      assert.equal((await call("/api/ideas", proxied(APP, { "x-gate-assertion": assertion(), "sec-fetch-site": site }), "POST")).status, 401, site);
    assert.equal((await call("/api/meta", proxied(APP, { "x-gate-assertion": assertion(), "sec-fetch-site": "same-origin" }))).status, 200);
    // on loopback too: a sandboxed demo or the QA smoke's static server is cross-origin to the API
    assert.equal((await call("/api/ideas", { host: "127.0.0.1:33049", "sec-fetch-site": "cross-site" }, "POST")).status, 401);
    assert.equal((await call("/api/ideas", { host: "127.0.0.1:33049", "sec-fetch-site": "same-site" }, "POST")).status, 401);
  });
});

describe("demo isolation", () => {
  const withDemoHost = make({ gatePublicKey: pubX, demoOrigin: `https://${DEMO}` });
  const sameOrigin = make({ gatePublicKey: pubX, demoOrigin: null });

  test("on the app host, a demo page redirects to the demo origin", async () => {
    const r = await withDemoHost("/demos/toy/b1/?x=1", proxied(APP, { "x-gate-assertion": assertion() }));
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), `https://${DEMO}/demos/toy/b1/?x=1`);
  });

  test("the demo host serves the demo with its own assertion, and nothing of the app", async () => {
    const demo = proxied(DEMO, { "x-gate-assertion": assertion({ host: DEMO }) });
    const r = await withDemoHost("/demos/toy/b1/", demo);
    assert.equal(r.status, 200);
    assert.match(await r.text(), /demo/);
    assert.equal(r.headers.get("content-security-policy"), null); // origin separation; see architecture.md §3F
    for (const p of ["/api/meta", "/", "/ideas/x", "/manifest.webmanifest", "/version.json"]) assert.equal((await withDemoHost(p, demo)).status, 404, p);
    // an app-host assertion does not open the demo host
    assert.equal((await withDemoHost("/demos/toy/b1/", proxied(DEMO, { "x-gate-assertion": assertion() }))).status, 401);
  });

  test("same-origin demos (no demo origin, and loopback) run in an opaque sandbox", async () => {
    const r = await sameOrigin("/demos/toy/b1/", proxied(APP, { "x-gate-assertion": assertion() }));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-security-policy"), DEMO_SANDBOX_CSP);
    assert.doesNotMatch(DEMO_SANDBOX_CSP, /allow-same-origin/);
    const local = await withDemoHost("/demos/toy/b1/", { host: "127.0.0.1:33049" });
    assert.equal(local.status, 200);
    assert.equal(local.headers.get("content-security-policy"), DEMO_SANDBOX_CSP);
  });

  test("QA artifacts stay on the app host, as inert data", async () => {
    const r = await withDemoHost("/demos/toy/b1/__qa/desktop.png", proxied(APP, { "x-gate-assertion": assertion() }));
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-security-policy") ?? "", /default-src 'none'.*sandbox/);
  });
});

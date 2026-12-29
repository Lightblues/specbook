// specbook-009: the reading-first pages at a 390px phone width, in a real browser against the real server
// (specbook_test). Builds the web app into a temp dir, serves it with createApp, and checks that nothing
// overflows sideways and that the human-only controls are what the page offers.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { serve } from "@hono/node-server";
import { chromium, type Browser, type Page } from "playwright";
import { build } from "vite";
import { createApp } from "../../server/src/app.ts";
import type { Db } from "../../server/src/db/index.ts";
import { freshDb, testDatabaseUrl } from "../../server/test/helpers.ts";
import { diffLines, diffStat } from "../src/lib/diff.ts";

const url = testDatabaseUrl();
const webRoot = fileURLToPath(new URL("..", import.meta.url));

test("diffLines keeps common lines and marks changes", () => {
  const d = diffLines("# A\n- one\n- two\nend", "# A\n- one\n- three\n- four\nend");
  assert.deepEqual(
    d.map((l) => l.op + l.text),
    ["=# A", "=- one", "-- two", "+- three", "+- four", "=end"],
  );
  assert.deepEqual(diffStat(d), { added: 2, removed: 1 });
  assert.deepEqual(diffLines("", "x").filter((l) => l.op !== "="), [{ op: "+", text: "x" }]);
});

const LONG = "一个非常长的中文标题用来检查手机布局不会被撑开也不会把右侧的内容挤出屏幕之外的情况";

describe("phone layout at 390px", { skip: url ? false : "no SPECBOOK_TEST_DATABASE_URL" }, () => {
  let db: Db;
  let browser: Browser;
  let server: ReturnType<typeof serve>;
  let base: string;
  let slug: string;
  let proposalSlug: string;

  before(async () => {
    db = await freshDb(url!);
    const outDir = mkdtempSync(join(tmpdir(), "specbook-web-phone-"));
    await build({ root: webRoot, configFile: join(webRoot, "vite.config.ts"), logLevel: "error", build: { outDir, emptyOutDir: true } });
    const app = createApp({ db, llm: null, sonar: null, webDist: outDir });
    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      assert.ok(res.ok, `${method} ${path}: ${res.status} ${await res.clone().text()}`);
      return res.json() as Promise<any>;
    };
    await call("POST", "/api/agents", { slug: "res-opus", name: "Opus Resident With A Long Name", role: "resident", model: "claude-opus-5.5", harness: "claude", system_prompt: "Taste: small, playful, finished." });
    const idea = await call("POST", "/api/ideas", { title: LONG, summary: `${LONG}。${LONG}`, tags: ["phone", "layout-check-with-a-long-tag"], spec_md: "# Spec\n\n- one\n- two" });
    slug = idea.slug;
    await call("PUT", `/api/ideas/${slug}/owner`, { agent: "res-opus" });
    await call("PATCH", `/api/ideas/${slug}`, { spec_md: "# Spec\n\n- one\n- three, a much longer acceptance line that has to wrap on a phone screen without widening the page", note: "human tweak" });
    await call("POST", `/api/ideas/${slug}/comments`, { body_md: `@res-opus please look at this: ${"https://example.com/".repeat(6)}` });
    await call("POST", `/api/entries/${slug}/ratings`, { stars: 2, state: "tried", note: "too wide on my phone" });
    await call("PUT", `/api/entries/${slug}/docs/design`, { title: "Design", body_md: "# Design\n\n```mermaid\ngraph LR\n  A[reader] --> B[cursor]\n```\n\nSee [the overview](index.md).", note: "first design" });
    const prop = await call("POST", "/api/ideas", { title: "A proposal waiting for approval", status: "proposed" });
    proposalSlug = prop.slug;
    browser = await chromium.launch({ headless: true });
  });
  after(async () => {
    await browser?.close();
    server?.close();
    await db?.end();
  });

  const open = async (path: string, ready: string): Promise<Page> => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + path);
    await page.getByText(ready, { exact: false }).first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(200);
    assert.deepEqual(errors, [], `page errors on ${path}`);
    return page;
  };
  const noSideways = async (page: Page, what: string) => {
    const { scroll, client } = await page.evaluate(() => {
      const s = document.getElementById("scroller") ?? document.documentElement;
      return { scroll: Math.max(s.scrollWidth, document.documentElement.scrollWidth), client: document.documentElement.clientWidth };
    });
    assert.ok(scroll <= client, `${what}: content is ${scroll}px wide in a ${client}px viewport`);
  };

  test("entry list: proposals on top, facets, no sideways scroll", async () => {
    const page = await open("/", "Waiting for your approval");
    await noSideways(page, "entry list");
    const sections = await page.locator("main section[aria-label]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    assert.deepEqual(sections.slice(0, 2), ["Proposals waiting for approval", "Entries"]);
    assert.ok(await page.locator("main li").getByText("too wide on my phone").first().isVisible(), "the rating note is on the card");
    await page.selectOption('select[aria-label="Rating state"]', "tried");
    await page.waitForURL(/state=tried/);
    assert.equal(await page.locator("main li a[href^='/e/']").count(), 1);
    await page.getByRole("button", { name: "List" }).click();
    await page.waitForURL(/view=list/);
    await noSideways(page, "entry list (list view)");
    await page.close();
  });

  test("entry page: header, rating, threads, docs, human-only actions, no sideways scroll", async () => {
    const page = await open(`/ideas/${slug}`, "too wide on my phone");
    assert.match(page.url(), new RegExp(`/e/${slug}$`), "the old address redirects");
    await noSideways(page, "entry page");
    assert.ok(await page.getByText("claude-opus-5.5 × claude").first().isVisible());
    for (const gone of ["Run Debate Round", "Build Demo", "Queue Build", "Rebuild", "Edit", "Upvote", "Downvote"])
      assert.equal(await page.getByRole("button", { name: gone, exact: true }).count(), 0, `no "${gone}" button`);
    for (const kept of ["Comment", "@res-opus", "Archive", "Reply", "Resolve"]) assert.equal(await page.getByRole("button", { name: kept, exact: true }).count(), 1, kept);
    assert.equal(await page.locator("textarea").count(), 1, "only the comment box");
    await page.getByRole("tab", { name: "Design" }).click();
    await page.locator(".md-mermaid svg").first().waitFor({ timeout: 15_000 });
    await noSideways(page, "design doc with a diagram");
    await page.getByRole("tab", { name: "Overview" }).click();
    await page.getByRole("button", { name: /History/ }).click();
    await page.locator('section[aria-label="Docs"]').getByText("human tweak").click();
    await page.getByLabel("Doc diff").waitFor();
    assert.ok(await page.locator('[aria-label="Doc diff"] div').filter({ hasText: "three, a much longer" }).count());
    await noSideways(page, "doc diff");
    await page.getByRole("button", { name: "★ Rate" }).first().click();
    await page.getByRole("radio", { name: "4 stars" }).click();
    await page.getByRole("radio", { name: "Using" }).click();
    await page.getByLabel("Why (one line)").fill("better now");
    await page.getByRole("button", { name: "Save Rating" }).click();
    await page.getByText("My judgment over time (2)").waitFor();
    await page.close();
  });

  test("proposal page offers approval; resident page shows persona and owned ideas", async () => {
    const p = await open(`/e/${proposalSlug}`, "Approve Proposal");
    await noSideways(p, "proposal");
    await p.close();
    const page = await open("/agents/res-opus", "Owned ideas");
    await noSideways(page, "resident page");
    assert.ok(await page.getByText("Taste: small, playful, finished.").isVisible());
    assert.ok(await page.getByText("Daily spend").isVisible());
    assert.equal(await page.locator(`main a[href="/e/${slug}"]`).count(), 1);
    await page.close();
  });
});

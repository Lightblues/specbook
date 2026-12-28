// Deterministic, zero-LLM QA smoke for a static dist/. Every check here must be able to fail:
// a blank page, a page that throws, a page that logs console.error, or a missing asset fails it.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { decodePng, pixelStats } from "./png.ts";
import { serveDir } from "./static.ts";
import type { QaReport, QaViewport } from "./types.ts";

export const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 },
] as const;

export interface QaOptions {
  distDir: string;
  /** Screenshots and qa-report.json go here (created). */
  outDir: string;
  /** Grayscale stddev below this is a blank render. A plain white page is 0. */
  minPixelStddev?: number;
  minDistinctColors?: number;
  /** Time after `load` for client-side rendering to settle. */
  settleMs?: number;
  /** Reuse a browser (tests); otherwise one is launched and closed. */
  browser?: Browser;
}

/**
 * Compact text view of the rendered page for the cross-model reviewer: title, an outline of
 * headings and interactive controls (with their visible labels and state), then the visible text.
 * Runs in the page; kept as a string so the bundle does not depend on DOM typings.
 */
const DOM_SUMMARY = `(() => {
  const out = [];
  const clip = (s, n) => { s = String(s || "").replace(/\\s+/g, " ").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };
  out.push("title: " + clip(document.title, 200));
  const sel = "h1,h2,h3,h4,button,a[href],input,select,textarea,canvas,svg,[role=button],[role=tab],[role=slider],[contenteditable=true],label";
  const els = Array.from(document.querySelectorAll(sel)).slice(0, 300);
  out.push("outline (" + els.length + " elements):");
  for (const e of els) {
    const r = e.getBoundingClientRect();
    const vis = r.width > 0 && r.height > 0 ? "" : " [hidden]";
    const tag = e.tagName.toLowerCase();
    const attrs = [];
    for (const a of ["id", "type", "name", "placeholder", "aria-label", "role", "value", "href", "disabled", "checked"]) {
      const v = a === "value" ? e.value : e.getAttribute(a);
      if (v !== null && v !== undefined && v !== "") attrs.push(a + "=" + clip(v, 60));
    }
    const size = tag === "canvas" || tag === "svg" ? " " + Math.round(r.width) + "x" + Math.round(r.height) : "";
    out.push("- <" + tag + (attrs.length ? " " + attrs.join(" ") : "") + ">" + size + vis + " " + clip(e.innerText || e.textContent || "", 120));
  }
  out.push("", "visible text:", clip(document.body ? document.body.innerText : "", 6000));
  return out.join("\\n");
})()`;

export async function runQa(opts: QaOptions): Promise<QaReport> {
  const minStd = opts.minPixelStddev ?? 3;
  const minColors = opts.minDistinctColors ?? 3;
  const settle = opts.settleMs ?? 800;
  mkdirSync(opts.outDir, { recursive: true });
  const report: QaReport = { pass: false, checked_at: new Date().toISOString(), dist_dir: opts.distDir, failures: [], viewports: [] };
  const finish = () => {
    report.pass = report.failures.length === 0;
    writeFileSync(join(opts.outDir, "qa-report.json"), JSON.stringify(report, null, 2));
    return report;
  };

  if (!existsSync(join(opts.distDir, "index.html"))) {
    report.failures.push("dist/index.html is missing");
    return finish();
  }

  const srv = await serveDir(opts.distDir);
  const origin = new URL(srv.url).origin;
  const browser = opts.browser ?? (await chromium.launch({ headless: true }));
  try {
    for (const vp of VIEWPORTS) {
      const v: QaViewport = {
        name: vp.name,
        width: vp.width,
        height: vp.height,
        status: null,
        text_length: 0,
        element_count: 0,
        pixel_stddev: 0,
        distinct_colors: 0,
        screenshot: null,
        console_errors: [],
        page_errors: [],
        failed_requests: [],
      };
      report.viewports.push(v);
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: vp.name === "mobile", hasTouch: vp.name === "mobile" });
      // A demo must be self-contained: anything off the loopback origin is blocked so the result
      // does not depend on a CDN being reachable today.
      await ctx.route("**/*", (route) => {
        const u = route.request().url();
        if (u.startsWith(origin) || u.startsWith("data:") || u.startsWith("blob:")) return route.continue();
        v.failed_requests.push(`blocked external: ${u.slice(0, 200)}`);
        return route.abort("blockedbyclient");
      });
      const page = await ctx.newPage();
      page.on("console", (m) => {
        if (m.type() === "error") v.console_errors.push(m.text().slice(0, 500));
      });
      page.on("pageerror", (e) => v.page_errors.push(String(e?.message ?? e).slice(0, 500)));
      page.on("response", (r) => {
        if (r.url().startsWith(origin) && r.status() >= 400) v.failed_requests.push(`${r.status()} ${r.url().slice(origin.length)}`);
      });
      try {
        const res = await page.goto(srv.url, { waitUntil: "load", timeout: 30_000 });
        v.status = res?.status() ?? null;
        await page.waitForTimeout(settle);
        const dom = await page.evaluate(() => ({
          text: (document.body?.innerText ?? "").trim().length,
          elements: document.body ? document.body.querySelectorAll("*").length : 0,
        }));
        v.text_length = dom.text;
        v.element_count = dom.elements;
        if (vp.name === "desktop") {
          writeFileSync(join(opts.outDir, "dom.txt"), await page.evaluate(DOM_SUMMARY));
          report.dom_file = "dom.txt";
        }
        const file = join(opts.outDir, `${vp.name}.png`);
        const png = await page.screenshot({ path: file, fullPage: false });
        v.screenshot = `${vp.name}.png`;
        const stats = pixelStats(decodePng(png));
        v.pixel_stddev = Math.round(stats.stddev * 100) / 100;
        v.distinct_colors = stats.distinctColors;
      } catch (e) {
        report.failures.push(`${vp.name}: load failed: ${(e as Error).message.split("\n")[0]}`);
      } finally {
        await ctx.close();
      }
      const f = (msg: string) => report.failures.push(`${vp.name}: ${msg}`);
      if (v.status !== 200) f(`HTTP status ${v.status ?? "none"} (want 200)`);
      if (v.console_errors.length) f(`${v.console_errors.length} console.error: ${v.console_errors[0]}`);
      if (v.page_errors.length) f(`${v.page_errors.length} uncaught page error: ${v.page_errors[0]}`);
      if (v.failed_requests.length) f(`${v.failed_requests.length} failed request: ${v.failed_requests[0]}`);
      if (v.text_length === 0 && v.element_count < 3) f("empty DOM (no text and fewer than 3 elements)");
      if (v.pixel_stddev < minStd || v.distinct_colors < minColors)
        f(`blank render (pixel stddev ${v.pixel_stddev} < ${minStd} or ${v.distinct_colors} colors < ${minColors})`);
    }
  } finally {
    if (!opts.browser) await browser.close();
    await srv.close();
  }
  return finish();
}

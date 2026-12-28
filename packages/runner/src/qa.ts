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

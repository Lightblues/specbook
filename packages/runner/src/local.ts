// LocalRunner: runs one build on this machine under <runsDir>/<slug>/<buildId>/.
//   SPEC.md        the spec as given
//   workspace/     git repo the harness works in (cwd); its dist/ is the deliverable
//   home/          isolated HOME (vanilla: empty but routing; configured: template copied in)
//   run.jsonl      harness stdout (stream-json / codex --json)
//   run.stderr.log harness stderr
//   dist/          copy of workspace/dist served at /demos/<slug>/<buildId>/
//   qa/            desktop.png, mobile.png, qa-report.json
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { adapterFor } from "./adapters/index.ts";
import { buildCleanEnv, prepareHome } from "./env.ts";
import { runInGroup } from "./proc.ts";
import { runQa, type QaOptions } from "./qa.ts";
import { emptyUsage, type BuildJob, type BuildResult, type HarnessAdapter, type HarnessName, type RunHooks, type RunnerBackend } from "./types.ts";

export interface LocalRunnerOptions {
  runsDir: string;
  routerBaseUrl: string;
  routerApiKey: string;
  configuredTemplate?: string;
  defaultTimeoutMs?: number;
  defaultMaxTurns?: number;
  /** Override adapters (tests use a fake harness). */
  adapters?: Record<string, HarnessAdapter>;
  qa?: Partial<Omit<QaOptions, "distDir" | "outDir">>;
  hostEnv?: NodeJS.ProcessEnv;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function buildPrompt(job: BuildJob): string {
  return [
    `Build the web demo specified in SPEC.md (in the current directory) for the idea "${job.ideaTitle}".`,
    "",
    "Deliverable and hard requirements:",
    "- The finished demo is a static site in ./dist/ with ./dist/index.html as the entry point.",
    "- It must be fully self-contained: no CDN or other network requests (all JS/CSS/assets inside dist/). External requests are blocked when it is checked.",
    "- It must load with zero console errors and zero uncaught exceptions, render visible content immediately, and work at 1280x800 desktop and 390x844 mobile.",
    "- If you use a build tool, run the build so ./dist/ holds the output; plain HTML/CSS/JS written directly into ./dist/ is fine.",
    "- Implement the spec's core interaction for real. Do not weaken, drop or reinterpret requirements in SPEC.md.",
    "- Do not leave servers or watchers running when you finish.",
    "",
    "Work autonomously; nobody will answer questions. Finish with a short summary of what you built.",
    job.systemPrompt ? `\nBuilder notes:\n${job.systemPrompt}` : "",
  ].join("\n");
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-c", "user.name=specbook-runner", "-c", "user.email=runner@specbook.local", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export class LocalRunner implements RunnerBackend {
  readonly name = "local";
  private opts: LocalRunnerOptions;
  constructor(opts: LocalRunnerOptions) {
    this.opts = opts;
  }

  runDir(slug: string, buildId: string): string {
    if (!SEGMENT.test(slug) || !SEGMENT.test(buildId)) throw new Error(`unsafe run path segment: ${slug}/${buildId}`);
    return join(resolve(this.opts.runsDir), slug, buildId);
  }

  async run(job: BuildJob, hooks: RunHooks = {}): Promise<BuildResult> {
    const started = Date.now();
    let dir: string;
    try {
      dir = this.runDir(job.ideaSlug, job.buildId);
    } catch (e) {
      const u = emptyUsage();
      return { outcome: "failed", live: false, exitCode: null, summary: (e as Error).message, workspaceDir: "", logPath: "", gitCommit: null, previewUrl: null, qa: null, usage: u, durationMs: 0 };
    }
    const ws = join(dir, "workspace");
    const home = join(dir, "home");
    const qaDir = join(dir, "qa");
    const logPath = join(dir, "run.jsonl");
    const usage = emptyUsage();
    const result = (r: Partial<BuildResult> & Pick<BuildResult, "outcome" | "summary">): BuildResult => ({
      live: false,
      exitCode: null,
      workspaceDir: ws,
      logPath,
      gitCommit: null,
      previewUrl: null,
      qa: null,
      usage,
      durationMs: Date.now() - started,
      ...r,
    });

    try {
      const adapter = (this.opts.adapters ?? {})[job.harness] ?? adapterFor(job.harness);
      mkdirSync(ws, { recursive: true });
      mkdirSync(qaDir, { recursive: true });
      writeFileSync(join(dir, "SPEC.md"), job.specMd);
      writeFileSync(join(ws, "SPEC.md"), job.specMd);
      writeFileSync(join(ws, ".gitignore"), "node_modules/\n.cache/\n");
      git(ws, ["init", "-q", "-b", "main"]);
      git(ws, ["add", "-A"]);
      git(ws, ["commit", "-q", "-m", "spec"]);
      prepareHome({
        profile: job.profile,
        harness: adapter.name as HarnessName,
        isolatedHome: home,
        routerBaseUrl: this.opts.routerBaseUrl,
        model: job.model,
        configuredTemplate: this.opts.configuredTemplate,
      });
      const env = buildCleanEnv({
        profile: job.profile,
        isolatedHome: home,
        harness: adapter.name as HarnessName,
        model: job.model,
        routerBaseUrl: this.opts.routerBaseUrl,
        routerApiKey: this.opts.routerApiKey,
        buildId: job.buildId,
        hostEnv: this.opts.hostEnv,
      });
      const maxTurns = job.maxTurns ?? this.opts.defaultMaxTurns ?? 40;
      const timeoutMs = job.timeoutMs ?? this.opts.defaultTimeoutMs ?? 15 * 60_000;

      await hooks.onPhase?.("running");
      const proc = await runInGroup({
        cmd: adapter.binary,
        args: adapter.args({ prompt: buildPrompt(job), model: job.model, maxTurns, workspaceDir: ws }),
        cwd: ws,
        env,
        timeoutMs,
        signal: hooks.signal,
        stdoutPath: logPath,
        stderrPath: join(dir, "run.stderr.log"),
        onLine: (l) => adapter.parseLine(l, usage),
      });

      let gitCommit: string | null = null;
      try {
        git(ws, ["add", "-A"]);
        git(ws, ["commit", "-q", "--allow-empty", "-m", `build ${job.buildId} (${job.harness} ${job.model} ${job.profile})`]);
        gitCommit = git(ws, ["rev-parse", "HEAD"]);
      } catch {
        gitCommit = null;
      }

      if (proc.aborted) return result({ outcome: "stopped", exitCode: proc.exitCode, gitCommit, summary: "cancelled; process group killed" });
      if (proc.timedOut)
        return result({ outcome: "timeout", exitCode: proc.exitCode, gitCommit, summary: `timed out after ${Math.round(timeoutMs / 1000)}s; process group killed` });
      if (proc.exitCode !== 0 || usage.isError)
        return result({
          outcome: "failed",
          exitCode: proc.exitCode,
          gitCommit,
          summary: `harness exited ${proc.exitCode ?? proc.signal}${usage.resultText ? `: ${usage.resultText.slice(0, 300)}` : ""}`,
        });

      // Deliverable: workspace/dist/index.html, else a root-level static site.
      const distOut = join(dir, "dist");
      rmSync(distOut, { recursive: true, force: true });
      if (existsSync(join(ws, "dist", "index.html"))) cpSync(join(ws, "dist"), distOut, { recursive: true });
      else if (existsSync(join(ws, "index.html")))
        cpSync(ws, distOut, { recursive: true, filter: (src) => !/[/\\](\.git|node_modules|SPEC\.md)$/.test(src) });

      await hooks.onPhase?.("qa");
      const qa = await runQa({ ...this.opts.qa, distDir: distOut, outDir: qaDir });
      const previewUrl = existsSync(join(distOut, "index.html")) ? `/demos/${job.ideaSlug}/${job.buildId}/` : null;
      return result({
        outcome: qa.pass ? "succeeded" : "failed",
        live: qa.pass,
        exitCode: proc.exitCode,
        gitCommit,
        previewUrl,
        qa,
        summary: qa.pass ? (usage.resultText ?? "built; QA smoke passed").slice(0, 1000) : `QA smoke failed: ${qa.failures.slice(0, 3).join("; ")}`,
      });
    } catch (e) {
      return result({ outcome: "failed", summary: `runner error: ${(e as Error).message}` });
    }
  }
}

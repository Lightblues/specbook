// LocalRunner: runs one build on this machine under <runsDir>/<slug>/<buildId>/.
//   SPEC.md        the spec as given
//   workspace/     git repo the harness works in (cwd); its dist/ is the deliverable
//   home/          isolated HOME (vanilla: empty but routing; configured: template copied in)
//   run.jsonl      harness stdout (stream-json / codex --json)
//   run.stderr.log harness stderr
//   dist/          copy of workspace/dist served at /demos/<slug>/<buildId>/
//   qa/            desktop.png, mobile.png, dom.txt, qa-report.json
// A rebuild (job.parent) clones the parent build's workspace at its git_commit, so the harness
// continues from the previous deliverable instead of starting from an empty repo.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { adapterFor } from "./adapters/index.ts";
import { buildCleanEnv, prepareHome } from "./env.ts";
import { runInGroup } from "./proc.ts";
import { runQa, type QaOptions } from "./qa.ts";
import { checkSpecGuard } from "./specguard.ts";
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

/** Prompt for an incremental rebuild: the parent's deliverable is in the workspace already. */
export function buildRebuildPrompt(job: BuildJob): string {
  const p = job.parent!;
  const feedback = p.feedback.length ? p.feedback.map((f) => `- ${f.replace(/\s+/g, " ").slice(0, 500)}`).join("\n") : "- (none recorded)";
  return [
    `This workspace holds a previous build (${p.buildId.slice(0, 8)}, commit ${p.gitCommit.slice(0, 12)}) of the web demo specified in SPEC.md for the idea "${job.ideaTitle}".`,
    "Improve it in place; do not start over unless the existing code cannot be fixed.",
    "",
    "Problems the reviewers found in the previous build:",
    feedback,
    "",
    "Change request from the reviewer:",
    p.instructions?.trim() ? p.instructions.trim().slice(0, 4000) : "(none; fix the problems above)",
    "",
    "Rules:",
    "- SPEC.md is the contract and is read-only for you. Do not edit, drop, weaken or reword any of its acceptance checks; the change request does not override it. After you finish, SPEC.md is diffed and the build fails if an acceptance item was removed or changed.",
    "- The finished demo is a static site in ./dist/ with ./dist/index.html as the entry point, fully self-contained (no CDN or network requests).",
    "- It must load with zero console errors and zero uncaught exceptions, render visible content immediately, and work at 1280x800 desktop and 390x844 mobile.",
    "- If you use a build tool, run the build again so ./dist/ holds the new output.",
    "- Do not leave servers or watchers running when you finish.",
    "",
    "Work autonomously; nobody will answer questions. Finish with a short summary of what you changed.",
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
      return { outcome: "failed", live: false, exitCode: null, summary: (e as Error).message, runDir: "", workspaceDir: "", logPath: "", gitCommit: null, previewUrl: null, qa: null, usage: u, durationMs: 0 };
    }
    const ws = join(dir, "workspace");
    const home = join(dir, "home");
    const qaDir = join(dir, "qa");
    const logPath = join(dir, "run.jsonl");
    const usage = emptyUsage();
    const result = (r: Partial<BuildResult> & Pick<BuildResult, "outcome" | "summary">): BuildResult => ({
      live: false,
      exitCode: null,
      runDir: dir,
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
      mkdirSync(qaDir, { recursive: true });
      writeFileSync(join(dir, "SPEC.md"), job.specMd);
      let parentSpec: string | null = null;
      if (job.parent) {
        // Continue from the parent's workspace at its recorded commit (a local clone; the parent stays untouched).
        if (!/^[0-9a-f]{7,64}$/.test(job.parent.gitCommit)) throw new Error(`parent build has no valid git_commit: ${job.parent.gitCommit}`);
        const parentDir = this.runDir(job.ideaSlug, job.parent.buildId);
        const parentWs = join(parentDir, "workspace");
        if (!existsSync(join(parentWs, ".git"))) throw new Error(`parent workspace is missing: ${parentWs}`);
        rmSync(ws, { recursive: true, force: true });
        execFileSync("git", ["clone", "-q", "--no-hardlinks", parentWs, ws], { stdio: ["ignore", "pipe", "pipe"] });
        git(ws, ["checkout", "-q", "-B", "main", job.parent.gitCommit]);
        git(ws, ["remote", "remove", "origin"]);
        if (existsSync(join(parentDir, "SPEC.md"))) parentSpec = readFileSync(join(parentDir, "SPEC.md"), "utf8");
        writeFileSync(join(ws, "SPEC.md"), job.specMd);
        git(ws, ["add", "-A"]);
        git(ws, ["commit", "-q", "--allow-empty", "-m", `spec for rebuild of ${job.parent.buildId}`]);
      } else {
        mkdirSync(ws, { recursive: true });
        writeFileSync(join(ws, "SPEC.md"), job.specMd);
        writeFileSync(join(ws, ".gitignore"), "node_modules/\n.cache/\n");
        git(ws, ["init", "-q", "-b", "main"]);
        git(ws, ["add", "-A"]);
        git(ws, ["commit", "-q", "-m", "spec"]);
      }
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
        args: adapter.args({ prompt: job.parent ? buildRebuildPrompt(job) : buildPrompt(job), model: job.model, maxTurns, workspaceDir: ws }),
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

      // The builder may extend SPEC.md but never drop or reword an acceptance item.
      const wsSpec = join(ws, "SPEC.md");
      const guard = checkSpecGuard({ contract: job.specMd, final: existsSync(wsSpec) ? readFileSync(wsSpec, "utf8") : null, parent: parentSpec });

      await hooks.onPhase?.("qa");
      const qa = await runQa({ ...this.opts.qa, distDir: distOut, outDir: qaDir });
      if (!guard.pass) {
        qa.failures.unshift(...guard.failures);
        qa.pass = false;
      }
      qa.spec_guard = guard;
      writeFileSync(join(qaDir, "qa-report.json"), JSON.stringify(qa, null, 2));
      const previewUrl = existsSync(join(distOut, "index.html")) ? `/demos/${job.ideaSlug}/${job.buildId}/` : null;
      return result({
        outcome: qa.pass ? "succeeded" : "failed",
        live: qa.pass,
        exitCode: proc.exitCode,
        gitCommit,
        previewUrl,
        qa,
        summary: qa.pass
          ? (usage.resultText ?? "built; QA smoke passed").slice(0, 1000)
          : `${guard.pass ? "QA smoke failed" : "SPEC.md guard failed"}: ${qa.failures.slice(0, 3).join("; ")}`,
      });
    } catch (e) {
      return result({ outcome: "failed", summary: `runner error: ${(e as Error).message}` });
    }
  }
}

// Child processes in their own process group, killed only by -pgid (never pkill).
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { createInterface } from "node:readline";

export interface GroupRunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  aborted: boolean;
  pid: number | null;
}

export interface GroupRunOptions {
  cmd: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  stdoutPath: string;
  stderrPath: string;
  onLine?: (line: string) => void;
  /** Grace between SIGTERM and SIGKILL to the group. */
  killGraceMs?: number;
}

/** Signals the whole group; ignores a group that is already gone. */
export function killGroup(pid: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, sig);
    return true;
  } catch {
    return false;
  }
}

export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function runInGroup(o: GroupRunOptions): Promise<GroupRunResult> {
  return new Promise((resolve) => {
    const out = createWriteStream(o.stdoutPath, { flags: "a" });
    const err = createWriteStream(o.stderrPath, { flags: "a" });
    let timedOut = false;
    let aborted = false;
    const child = spawn(o.cmd, o.args, { cwd: o.cwd, env: o.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const pid = child.pid ?? null;
    const grace = o.killGraceMs ?? 5000;
    let killTimer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (pid === null) return;
      killGroup(pid, "SIGTERM");
      killTimer ??= setTimeout(() => killGroup(pid, "SIGKILL"), grace);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, o.timeoutMs);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    if (o.signal?.aborted) onAbort();
    else o.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.pipe(out);
    child.stderr.pipe(err);
    if (o.onLine) createInterface({ input: child.stdout }).on("line", o.onLine);

    let settled = false;
    const done = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      // The leader exited; take down anything it left behind in its group (dev servers, browsers).
      if (pid !== null && groupAlive(pid)) {
        killGroup(pid, "SIGTERM");
        setTimeout(() => killGroup(pid, "SIGKILL"), grace).unref();
      }
      if (killTimer) killTimer.unref();
      out.end();
      err.end();
      resolve({ exitCode, signal, timedOut, aborted, pid });
    };
    child.on("error", (e) => {
      err.write(`spawn error: ${e.message}\n`);
      done(null, null);
    });
    child.on("close", (code, sig) => done(code, sig));
  });
}

// Contracts between the server (queue + Postgres) and a runner backend (local now, hangar sandbox later).

export type RunnerProfile = "vanilla" | "configured";
export type HarnessName = "claude" | "codex";

export interface BuildJob {
  buildId: string;
  ideaSlug: string;
  ideaTitle: string;
  specMd: string;
  model: string;
  harness: string;
  profile: RunnerProfile;
  /** Builder agent's instructions, appended to the prompt (optional). */
  systemPrompt?: string;
  maxTurns?: number;
  timeoutMs?: number;
}

export type BuildPhase = "running" | "qa";

export interface QaViewport {
  name: "desktop" | "mobile";
  width: number;
  height: number;
  status: number | null;
  text_length: number;
  element_count: number;
  /** Standard deviation of grayscale pixel values over the screenshot; ~0 means a blank page. */
  pixel_stddev: number;
  distinct_colors: number;
  screenshot: string | null;
  console_errors: string[];
  page_errors: string[];
  failed_requests: string[];
}

export interface QaReport {
  pass: boolean;
  checked_at: string;
  dist_dir: string;
  failures: string[];
  viewports: QaViewport[];
}

export interface HarnessUsage {
  sessionId: string | null;
  turns: number | null;
  tokens: number | null;
  costUsd: number | null;
  isError: boolean;
  resultText: string | null;
}

export type BuildOutcome = "succeeded" | "failed" | "timeout" | "stopped";

export interface BuildResult {
  outcome: BuildOutcome;
  /** true only when the harness finished and the deterministic QA smoke passed. */
  live: boolean;
  exitCode: number | null;
  summary: string;
  workspaceDir: string;
  logPath: string;
  gitCommit: string | null;
  previewUrl: string | null;
  qa: QaReport | null;
  usage: HarnessUsage;
  durationMs: number;
}

export interface RunHooks {
  onPhase?: (phase: BuildPhase) => void | Promise<void>;
  signal?: AbortSignal;
}

export interface RunnerBackend {
  readonly name: string;
  run(job: BuildJob, hooks?: RunHooks): Promise<BuildResult>;
}

/** Builds the CLI invocation for one harness and parses its JSONL output. */
export interface HarnessAdapter {
  readonly name: HarnessName;
  readonly binary: string;
  args(input: { prompt: string; model: string; maxTurns: number; workspaceDir: string }): string[];
  /** Folds one stdout line into the usage so far (lines that are not JSON are ignored). */
  parseLine(line: string, usage: HarnessUsage): void;
}

export function emptyUsage(): HarnessUsage {
  return { sessionId: null, turns: null, tokens: null, costUsd: null, isError: false, resultText: null };
}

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
  /** Incremental rebuild: start from the parent build's workspace commit instead of an empty repo. */
  parent?: RebuildParent;
}

export interface RebuildParent {
  buildId: string;
  gitCommit: string;
  /** Why the parent was not good enough: its QA failures, blockers and majors. */
  feedback: string[];
  /** The reviewer's change request (comment body or the Rebuild form's instructions). */
  instructions: string | null;
}

export interface SpecGuardResult {
  pass: boolean;
  contract_items: number;
  final_items: number;
  removed: string[];
  weakened: { before: string; after: string }[];
  added: string[];
  /** Items of the parent build's SPEC.md that the idea's current spec no longer has (a human edit, not a failure). */
  dropped_by_idea_edit: string[];
  failures: string[];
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
  /** Click-through of the primary controls (desktop only); errors raised by a click are in the lists above too. */
  click_through?: ClickThrough;
}

export interface ClickThrough {
  /** Visible, enabled controls found (buttons, role=button/tab, in-page links, checkboxes, radios, selects). */
  found: number;
  clicked: number;
  /** Controls Playwright could not click (covered, detached); not a failure by itself. */
  skipped: string[];
  /** Console errors and uncaught exceptions that appeared during the click-through, with the control that caused them. */
  errors: string[];
}

export interface QaReport {
  pass: boolean;
  checked_at: string;
  dist_dir: string;
  failures: string[];
  viewports: QaViewport[];
  /** Text dump of the desktop DOM for the cross-model reviewer (file name inside qa/). */
  dom_file?: string | null;
  /** Workspace SPEC.md compared with the build's contract (absent when the harness never ran). */
  spec_guard?: SpecGuardResult;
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
  /** true only when the harness finished, the SPEC.md guard and the deterministic QA smoke passed (layer 1). */
  live: boolean;
  exitCode: number | null;
  summary: string;
  /** <runsDir>/<slug>/<buildId>/ (SPEC.md, qa/, dist/); empty when the run never started. */
  runDir: string;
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

export type IdeaStatus = "proposed" | "captured" | "debating" | "shortlisted" | "building" | "live" | "graduated" | "archived";

export interface Idea {
  id: string;
  slug: string;
  title: string;
  summary: string;
  source_url: string | null;
  source_kind: string;
  spec_md: string;
  status: IdeaStatus;
  score: number;
  tags: string[];
  created_at: string;
  updated_at: string;
  owner_agent_id?: string | null;
  proposed_by_agent_id?: string | null;
  comment_count?: number;
  build_count?: number;
}

export interface Comment {
  id: string;
  author_type: "human" | "agent";
  agent_id: string | null;
  agent_slug: string | null;
  agent_name: string | null;
  agent_role: string | null;
  parent_id: string | null;
  body_md: string;
  round: number;
  created_at: string;
}

export interface Build {
  id: string;
  idea_id: string;
  idea_slug?: string;
  idea_title?: string;
  agent_slug?: string | null;
  model: string;
  harness: string;
  profile: string;
  status: string;
  preview_url: string | null;
  qa_pass: boolean | null;
  qa_report_json: QaReport | null;
  git_commit: string | null;
  etho_session_id: string | null;
  turns: number | null;
  tokens: string | null;
  cost_usd: string | null;
  duration_ms: string | null;
  created_at: string;
  finished_at: string | null;
  parent_build_id?: string | null;
  trigger_comment_id?: string | null;
  rebuild_instructions?: string | null;
  trigger?: "manual" | "rebuild" | "comment" | "agent" | "release";
}

export interface QaViewport {
  name: string;
  width: number;
  height: number;
  status: number | null;
  text_length: number;
  element_count: number;
  pixel_stddev: number;
  distinct_colors: number;
  screenshot: string | null;
  console_errors: string[];
  page_errors: string[];
  failed_requests: string[];
}

export interface SpecGuard {
  pass: boolean;
  removed: string[];
  weakened: { before: string; after: string }[];
  added: string[];
  dropped_by_idea_edit: string[];
}

/** Layer 1: deterministic smoke (+ SPEC.md guard). Builds before specbook-003 store only this shape. */
export interface SmokeReport {
  pass: boolean;
  failures: string[];
  viewports?: QaViewport[];
  checked_at?: string;
  spec_guard?: SpecGuard;
}

export interface ReviewVerdict {
  pass: boolean;
  summary: string;
  blockers: string[];
  majors: string[];
  minors: string[];
  scores: Record<string, number>;
  checks: { item: string; status: string; note: string }[];
  change_request: string | null;
}

/** Layer 2: cross-model review. */
export interface ReviewReport {
  status: "passed" | "failed" | "error" | "skipped" | "not_run";
  pass?: boolean | null;
  reason: string | null;
  model?: string | null;
  builder_model?: string;
  model_choice?: { model: string; fallback: boolean; reason: string } | null;
  verdict?: ReviewVerdict | null;
  tokens?: number | null;
  cost_usd?: number | null;
  duration_ms?: number;
}

/** builds.qa_report_json: the gate (pass = both layers) with `smoke` and `review` sections. */
export interface QaReport extends SmokeReport {
  gate?: "smoke+review" | "smoke_only" | "none";
  smoke?: SmokeReport | null;
  review?: ReviewReport;
}

export const ACTIVE_BUILD = ["queued", "running", "qa"];

export interface Run {
  id: string;
  exit_code?: number | null;
  finished_at?: string | null;
  kind: string;
  status: string;
  agent_slug: string | null;
  agent_role: string | null;
  idea_slug: string | null;
  idea_title: string | null;
  model: string | null;
  harness: string | null;
  profile: string | null;
  summary: string | null;
  etho_session_id: string | null;
  tokens: string | null;
  cost_usd: string | null;
  duration_ms: string | null;
  started_at: string;
}

export interface IdeaDetail extends Idea {
  comments: Comment[];
  feedback: { up: number; down: number; recent: { id: string; vote: number; reason: string; created_at: string }[] };
  builds: Build[];
  runs: Run[];
  round: { current: number; last_human_round: number; agent_rounds_since_human: number };
  owner: OwnerRef | null;
  proposed_by: { id: string; slug: string } | null;
  spec_revisions: SpecRevision[];
  timeline: TimelineEntry[];
}

export interface OwnerRef {
  id: string;
  slug: string;
  name: string;
  model: string;
  harness: string;
}

export interface SpecRevision {
  id: string;
  author_type: "human" | "agent";
  agent_id: string | null;
  agent_slug: string | null;
  note: string;
  created_at: string;
  length: number;
  /** Only from `/api/ideas/:id/spec-revisions`. */
  body_md?: string;
}

interface BuildEntry {
  at: string;
  id: string;
  status: string;
  qa_pass: boolean | null;
  preview_url: string | null;
  git_commit: string | null;
}

/** One entry of the idea's merged timeline (`GET /api/ideas/:id`), oldest first. */
export type TimelineEntry =
  | { type: "comment"; at: string; id: string; author: string; parent_id: string | null; body_md: string }
  | { type: "spec_revision"; at: string; id: string; author: string | null; note: string }
  | ({ type: "release" } & BuildEntry)
  | ({ type: "build" } & BuildEntry)
  | { type: "feedback"; at: string; id: string; author: "human"; vote: number; reason: string };

export interface Agent {
  id: string;
  slug: string;
  name: string;
  role: string;
  system_prompt: string;
  memory_md: string;
  model: string;
  harness: string;
  profile: string;
  enabled: boolean;
  updated_at: string;
  /** Set by the resident runtime (specbook-008) when repeated sessions fail; absent before it ships. */
  stuck?: boolean | null;
  stuck_reason?: string | null;
}

export interface Meta {
  statuses: IdeaStatus[];
  source_kinds: string[];
  roles: string[];
  harnesses: string[];
  profiles: string[];
  llm: boolean;
  sonar: boolean;
  runner: string | null;
  demo_origin?: string | null;
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data as T;
}

export const ETHO_URL = "https://etho.easonsi.site";

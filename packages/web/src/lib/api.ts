export type IdeaStatus = "captured" | "debating" | "shortlisted" | "building" | "live" | "graduated" | "archived";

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

export interface QaReport {
  pass: boolean;
  failures: string[];
  viewports?: QaViewport[];
  checked_at?: string;
}

export const ACTIVE_BUILD = ["queued", "running", "qa"];

export interface Run {
  id: string;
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
}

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

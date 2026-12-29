// The Agora loop: Scout (REFLECT → GATHER → SYNTHESIZE → PUBLISH) and bounded Critic/Architect debate.
// Every agent step writes a `runs` row with its model, harness, profile, tokens and duration.
import type { Db } from "./db/index.ts";
import type { Llm } from "./llm.ts";
import { fanOutComment } from "./platform.ts";
import type { Sonar, SonarHit } from "./sonar.ts";
import {
  addComment,
  createIdea,
  finishRun,
  findIdea,
  ideaDetail,
  nextDebateRound,
  recentRatings,
  roundState,
  startRun,
  updateAgent,
  type Agent,
  type Idea,
} from "./store.ts";
import { extractJson, HttpError } from "./util.ts";

export interface AgoraDeps {
  db: Db;
  llm: Llm | null;
  sonar: Sonar | null;
}

export const DEFAULT_MAX_ROUNDS = 2;

async function agentByRole(db: Db, role: Agent["role"], slug?: string): Promise<Agent> {
  const { rows } = await db.query<Agent>(
    slug ? `SELECT * FROM agents WHERE slug = $1 AND enabled` : `SELECT * FROM agents WHERE role = $1 AND enabled ORDER BY created_at LIMIT 1`,
    [slug ?? role],
  );
  if (!rows[0]) throw new HttpError(400, `no enabled ${slug ?? role} agent`);
  return rows[0];
}

function requireLlm(deps: AgoraDeps): Llm {
  if (!deps.llm) throw new HttpError(503, "model access is not configured (OMNIROUTER_API_KEY)");
  return deps.llm;
}

/** Runs one agent step inside a `runs` row; failures are recorded before they propagate. */
async function step<T>(
  db: Db,
  agent: Agent,
  kind: "reflect" | "gather" | "debate",
  ideaId: string | null,
  fn: () => Promise<{ value: T; summary: string; tokens?: number | null; model?: string }>,
): Promise<{ value: T; run_id: string }> {
  const started = Date.now();
  const runId = await startRun(db, { agent, kind, idea_id: ideaId });
  try {
    const r = await fn();
    await finishRun(db, runId, { status: "succeeded", summary: r.summary, tokens: r.tokens, model: r.model, started });
    return { value: r.value, run_id: runId };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await finishRun(db, runId, { status: "failed", summary: msg.slice(0, 1000), started });
    throw err;
  }
}

// ---------- Scout ----------

export interface ScoutResult {
  reflected: boolean;
  hits: number;
  created: Idea[];
  skipped: { title: string; reason: string }[];
  run_ids: string[];
}

interface DraftIdea {
  title?: unknown;
  summary?: unknown;
  source_url?: unknown;
  spec_md?: unknown;
  tags?: unknown;
}

function sourceKindOf(url: string): string {
  if (/github\.com/i.test(url)) return "github";
  if (/producthunt\.com/i.test(url)) return "ph";
  if (/ycombinator\.com\/companies|news\.ycombinator\.com/i.test(url)) return "yc";
  if (/reddit\.com/i.test(url)) return "reddit";
  return "web";
}

export async function scoutCapture(deps: AgoraDeps, input: { query: string; num?: number; max_ideas?: number }): Promise<ScoutResult> {
  const llm = requireLlm(deps);
  if (!deps.sonar) throw new HttpError(503, "sonar is not configured (SONAR_KEY)");
  const sonar = deps.sonar;
  const { db } = deps;
  let scout = await agentByRole(db, "scout");
  const runIds: string[] = [];

  // REFLECT: fold the user's recent ratings into the Scout's persistent taste.
  const feedback = await recentRatings(db, 30);
  let reflected = false;
  if (feedback.length) {
    const r = await step(db, scout, "reflect", null, async () => {
      const out = await llm.complete({
        model: scout.model,
        system: scout.system_prompt,
        user: [
          "REFLECT. Update your taste memory from the human's recent ratings of entries.",
          "Current memory (markdown):",
          scout.memory_md || "(empty)",
          "",
          "Recent ratings (stars 1-5; state want/tried/using/dropped):",
          ...feedback.map((f) => `- ${[f.stars ? `${f.stars}/5` : null, f.state].filter(Boolean).join(" ")} ${f.title}${f.note ? ` — ${f.note}` : ""}`),
          "",
          "Reply with the full new memory as concise markdown bullets (at most 20), nothing else.",
        ].join("\n"),
        maxTokens: 1200,
      });
      return { value: out.text.trim(), summary: "memory updated", tokens: out.tokens, model: out.model };
    });
    scout = await updateAgent(db, scout.id, { memory_md: r.value });
    runIds.push(r.run_id);
    reflected = true;
  }

  // GATHER + SYNTHESIZE + PUBLISH in one recorded run.
  const maxIdeas = Math.min(Math.max(input.max_ideas ?? 3, 1), 10);
  const created: Idea[] = [];
  const skipped: { title: string; reason: string }[] = [];
  let hits: SonarHit[] = [];
  const r = await step(db, scout, "gather", null, async () => {
    hits = await sonar.search(input.query, Math.min(Math.max(input.num ?? 8, 1), 20));
    if (!hits.length) return { value: null, summary: `no sonar results for "${input.query}"` };
    const { rows: existing } = await db.query<{ title: string }>(`SELECT title FROM ideas ORDER BY created_at DESC LIMIT 100`);
    const out = await llm.complete({
      model: scout.model,
      system: scout.system_prompt,
      user: [
        `SYNTHESIZE at most ${maxIdeas} demo-able ideas from these search results for "${input.query}".`,
        "Your taste memory:",
        scout.memory_md || "(empty)",
        "",
        "Existing idea titles (do not duplicate):",
        ...existing.map((e) => `- ${e.title}`),
        "",
        "Search results:",
        ...hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.link}\n   ${h.snippet}`),
        "",
        'Reply with JSON only: {"ideas":[{"title":"...","summary":"one sentence","source_url":"one of the result links","tags":["..."],"spec_md":"## Goal\\n...\\n## Core interaction\\n...\\n## Acceptance checks\\n- ..."}]}',
      ].join("\n"),
      maxTokens: 4000,
    });
    const parsed = extractJson(out.text) as { ideas?: DraftIdea[] } | DraftIdea[];
    const drafts = (Array.isArray(parsed) ? parsed : (parsed.ideas ?? [])).slice(0, maxIdeas);
    for (const d of drafts) {
      const title = typeof d.title === "string" ? d.title.trim() : "";
      if (!title) continue;
      const url = typeof d.source_url === "string" && /^https?:\/\//.test(d.source_url) ? d.source_url : null;
      try {
        created.push(
          await createIdea(db, {
            title: title.slice(0, 200),
            summary: typeof d.summary === "string" ? d.summary : "",
            source_url: url,
            source_kind: url ? sourceKindOf(url) : "web",
            spec_md: typeof d.spec_md === "string" ? d.spec_md : "",
            tags: Array.isArray(d.tags) ? d.tags.filter((t): t is string => typeof t === "string").slice(0, 8) : [],
          }),
        );
      } catch (err) {
        if (err instanceof HttpError && err.status === 409) skipped.push({ title, reason: err.message });
        else throw err;
      }
    }
    return {
      value: null,
      summary: `query "${input.query}": ${hits.length} hits, ${created.length} ideas published, ${skipped.length} duplicates`,
      tokens: out.tokens,
      model: out.model,
    };
  });
  runIds.push(r.run_id);
  return { reflected, hits: hits.length, created, skipped, run_ids: runIds };
}

// ---------- Debate ----------

export interface DebateResult {
  status: "debated" | "capped";
  round: number | null;
  comments: unknown[];
  run_ids: string[];
}

function threadText(detail: Awaited<ReturnType<typeof ideaDetail>>): string {
  if (!detail.comments.length) return "(no comments yet)";
  return detail.comments
    .map((c: { round: number; author_type: string; agent_name?: string; body_md: string }) =>
      `[round ${c.round}] ${c.author_type === "human" ? "Human" : (c.agent_name ?? "Agent")}: ${c.body_md}`,
    )
    .join("\n\n");
}

/** One bounded debate pass: Critic challenges, Architect answers (as a reply), both in the same round. */
export async function debate(deps: AgoraDeps, idOrSlug: string, opts: { max_rounds?: number } = {}): Promise<DebateResult> {
  const { db } = deps;
  const idea = await findIdea(db, idOrSlug);
  const maxRounds = opts.max_rounds ?? DEFAULT_MAX_ROUNDS;
  const round = nextDebateRound(await roundState(db, idea.id), maxRounds);
  if (round === null) return { status: "capped", round: null, comments: [], run_ids: [] };
  const llm = requireLlm(deps);
  const critic = await agentByRole(db, "critic");
  const architect = await agentByRole(db, "architect");
  if (idea.status === "captured") await db.query(`UPDATE ideas SET status = 'debating', updated_at = now() WHERE id = $1`, [idea.id]);

  const speak = async (agent: Agent, instruction: string, parentId: string | null) => {
    const detail = await ideaDetail(db, idea.id);
    const r = await step(db, agent, "debate", idea.id, async () => {
      const out = await llm.complete({
        model: agent.model,
        system: agent.system_prompt,
        user: [
          `Idea: ${detail.title}`,
          detail.summary,
          detail.source_url ? `Source: ${detail.source_url}` : "",
          "",
          "Spec:",
          detail.spec_md || "(no spec yet)",
          "",
          `Human rating: ${detail.rating ? [detail.rating.stars ? `${detail.rating.stars}/5` : null, detail.rating.state, detail.rating.note || null].filter(Boolean).join(" · ") : "none yet"}`,
          "",
          "Thread so far:",
          threadText(detail),
          "",
          agent.memory_md ? `Your memory:\n${agent.memory_md}\n` : "",
          instruction,
          "Reply in markdown, under 200 words, no preamble.",
        ].join("\n"),
        maxTokens: 1200,
      });
      const comment = await addComment(db, idea, { author_type: "agent", agent_id: agent.id, parent_id: parentId, body_md: out.text.trim(), round });
      await fanOutComment(db, idea, comment);
      return { value: comment, summary: `round ${round} comment`, tokens: out.tokens, model: out.model };
    });
    return r;
  };

  const c1 = await speak(critic, `Round ${round}: challenge the weakest point of this idea that is not already raised.`, null);
  const c2 = await speak(architect, `Round ${round}: answer the Critic's latest point with the smallest buildable scope.`, c1.value.id);
  return { status: "debated", round, comments: [c1.value, c2.value], run_ids: [c1.run_id, c2.run_id] };
}

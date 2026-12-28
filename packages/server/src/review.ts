// Layer 2 of the QA gate: an independent reviewer on a model of a different family than the builder
// reads the build's SPEC.md (the run directory copy, which the builder cannot edit), the desktop and
// mobile screenshots and a text dump of the live DOM, and returns a strict JSON verdict.
// Every failure path is closed: a call error, an unparseable reply or a missing artifact fails the build.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { QaReport } from "@specbook/runner";
import type { Llm } from "./llm.ts";
import { extractJson } from "./util.ts";

/** Default fallbacks when the QA agent's model shares the builder's family. Both accept image input via OmniRoute. */
export const DEFAULT_QA_FALLBACKS = ["gpt-6-astra", "claude-sonnet-5.5"];

/** Vendor family of a model id (`cbi/` and other provider prefixes are ignored). */
export function modelFamily(model: string): string {
  const m = model.toLowerCase().split("/").pop()!.trim();
  if (m.startsWith("claude")) return "anthropic";
  if (/^(gpt|o\d|codex|chatgpt)/.test(m)) return "openai";
  if (m.startsWith("gemini") || m.startsWith("gemma")) return "google";
  if (m.startsWith("deepseek")) return "deepseek";
  if (m.startsWith("grok")) return "xai";
  if (m.startsWith("qwen")) return "qwen";
  if (m.startsWith("glm")) return "zhipu";
  if (m.startsWith("kimi")) return "moonshot";
  return m.split(/[-_.:]/)[0] || m;
}

export interface QaModelChoice {
  model: string;
  configured: string | null;
  fallback: boolean;
  reason: string;
}

/**
 * The different-model rule: the reviewer is never the builder's model and never the builder's family.
 * Uses the QA agent's model when it qualifies, else the first fallback of another family; throws when
 * none qualifies (the gate then fails closed).
 */
export function chooseQaModel(builderModel: string, configured: string | null, fallbacks: string[] = DEFAULT_QA_FALLBACKS): QaModelChoice {
  const fam = modelFamily(builderModel);
  const ok = (m: string) => m.trim() !== "" && m.toLowerCase() !== builderModel.toLowerCase() && modelFamily(m) !== fam;
  if (configured && ok(configured)) return { model: configured, configured, fallback: false, reason: `QA agent model (${modelFamily(configured)}) differs from builder (${fam})` };
  const fb = fallbacks.find(ok);
  if (!fb)
    throw new Error(`no QA model outside the builder's family (${fam}): configured ${configured || "none"}, fallbacks ${fallbacks.join(", ") || "none"}`);
  return {
    model: fb,
    configured,
    fallback: true,
    reason: configured ? `QA agent model ${configured} is in the builder's family (${fam}); fell back to ${fb}` : `no QA agent model; fell back to ${fb}`,
  };
}

export interface ReviewVerdict {
  pass: boolean;
  summary: string;
  blockers: string[];
  majors: string[];
  minors: string[];
  scores: Record<string, number>;
  checks: { item: string; status: "met" | "partial" | "unmet" | "unverifiable"; note: string }[];
  change_request: "addressed" | "partial" | "not_addressed" | null;
}

const SCORE_KEYS = ["spec_coverage", "functionality", "visual_quality", "mobile"] as const;
const CHECK_STATUS = ["met", "partial", "unmet", "unverifiable"] as const;
const CR_STATUS = ["addressed", "partial", "not_addressed"] as const;

function strList(v: unknown, key: string): string[] {
  if (!Array.isArray(v)) throw new Error(`verdict.${key} must be an array`);
  return v.map((x, i) => {
    if (typeof x === "string" && x.trim()) return x.trim().slice(0, 1000);
    // Tolerate {issue|requirement, evidence} objects; anything else is a schema error.
    if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      const head = o.issue ?? o.requirement ?? o.item ?? o.title;
      if (typeof head === "string" && head.trim()) return `${head.trim()}${typeof o.evidence === "string" && o.evidence ? ` (${o.evidence.trim()})` : ""}`.slice(0, 1000);
    }
    throw new Error(`verdict.${key}[${i}] must be a non-empty string`);
  });
}

/** Strict parse of the reviewer's reply. Throws on anything that is not a complete verdict. */
export function parseVerdict(text: string): ReviewVerdict {
  const raw = extractJson(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("verdict must be a JSON object");
  const j = raw as Record<string, unknown>;
  if (typeof j.pass !== "boolean") throw new Error("verdict.pass must be a boolean");
  const blockers = strList(j.blockers, "blockers");
  const majors = strList(j.majors, "majors");
  const minors = j.minors === undefined ? [] : strList(j.minors, "minors");
  if (!j.scores || typeof j.scores !== "object" || Array.isArray(j.scores)) throw new Error("verdict.scores must be an object");
  const scores: Record<string, number> = {};
  for (const [k, v] of Object.entries(j.scores as Record<string, unknown>)) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 10) throw new Error(`verdict.scores.${k} must be a number 0..10`);
    scores[k] = v;
  }
  for (const k of SCORE_KEYS) if (!(k in scores)) throw new Error(`verdict.scores.${k} is missing`);
  const checks: ReviewVerdict["checks"] = [];
  if (j.checks !== undefined) {
    if (!Array.isArray(j.checks)) throw new Error("verdict.checks must be an array");
    for (const c of j.checks) {
      const o = (c ?? {}) as Record<string, unknown>;
      if (typeof o.item !== "string" || !CHECK_STATUS.includes(o.status as never)) throw new Error("verdict.checks entries need item and status");
      checks.push({ item: o.item.slice(0, 500), status: o.status as ReviewVerdict["checks"][number]["status"], note: typeof o.note === "string" ? o.note.slice(0, 500) : "" });
    }
  }
  const cr = j.change_request;
  if (cr !== undefined && cr !== null && !CR_STATUS.includes(cr as never)) throw new Error("verdict.change_request must be addressed, partial, not_addressed or null");
  return {
    pass: j.pass,
    summary: typeof j.summary === "string" ? j.summary.slice(0, 2000) : "",
    blockers,
    majors,
    minors,
    scores,
    checks,
    change_request: (cr as ReviewVerdict["change_request"]) ?? null,
  };
}

/** The gate's decision on a parsed verdict: the reviewer must say pass AND list no blocker. */
export function verdictPasses(v: ReviewVerdict): boolean {
  return v.pass && v.blockers.length === 0;
}

export type ReviewStatus = "passed" | "failed" | "error" | "skipped" | "not_run";

export interface ReviewReport {
  status: ReviewStatus;
  pass: boolean | null;
  reason: string | null;
  qa_agent: string | null;
  model: string | null;
  model_choice: QaModelChoice | null;
  builder_model: string;
  verdict: ReviewVerdict | null;
  raw_reply: string | null;
  tokens: number | null;
  cost_usd: number | null;
  request_id: string | null;
  duration_ms: number;
  checked_at: string;
}

export const REVIEW_SYSTEM = `You are an independent QA reviewer for a web demo that another AI model built. You did not build it and you owe it nothing.
You get SPEC.md (the contract), two screenshots of the running demo (desktop 1280x800 and mobile 390x844, both taken right after load) and a text dump of the desktop DOM (title, an outline of headings and controls, and the visible text).
Judge only against SPEC.md. Never weaken, reinterpret or drop a requirement; never invent requirements that SPEC.md does not state.
For each acceptance check or core requirement in SPEC.md, decide met / partial / unmet / unverifiable from the evidence. Interactions you cannot see happen are "unverifiable" when the controls for them exist and look wired, and "unmet" when the controls are missing.
A blocker is a core requirement that is clearly missing or broken, a page that is unusable on desktop or mobile, or content that contradicts the spec. A major is a clear defect that does not make the demo useless. Minors are polish.
pass is true only when there is no blocker.
Reply with one JSON object and nothing else:
{"pass": boolean, "summary": "two sentences", "blockers": ["..."], "majors": ["..."], "minors": ["..."], "scores": {"spec_coverage": 0-10, "functionality": 0-10, "visual_quality": 0-10, "mobile": 0-10}, "checks": [{"item": "requirement", "status": "met|partial|unmet|unverifiable", "note": "evidence"}], "change_request": "addressed|partial|not_addressed|null"}`;

export function reviewUserPrompt(input: { specMd: string; dom: string; smoke: QaReport; changeRequest: string | null }): string {
  const vp = input.smoke.viewports
    .map((v) => `${v.name} ${v.width}x${v.height}: HTTP ${v.status}, ${v.element_count} elements, ${v.text_length} chars of text, ${v.console_errors.length} console errors`)
    .join("\n");
  return [
    "## SPEC.md",
    input.specMd.slice(0, 30_000),
    "",
    "## Deterministic smoke (already passed)",
    vp,
    "",
    "## Desktop DOM dump",
    input.dom.slice(0, 20_000),
    "",
    "## Change request for this rebuild",
    input.changeRequest?.trim()
      ? `${input.changeRequest.trim().slice(0, 4000)}\n(Set change_request to whether the demo now does this. It is not a SPEC.md requirement: never a blocker by itself.)`
      : "(none; set change_request to null)",
    "",
    "The first image is the desktop screenshot, the second the mobile one.",
  ].join("\n");
}

export interface ReviewInput {
  llm: Llm | null;
  qaAgent: { slug: string; model: string; system_prompt: string } | null;
  builderModel: string;
  /** <runsDir>/<slug>/<buildId>/ */
  runDir: string;
  smoke: QaReport;
  changeRequest: string | null;
  fallbacks?: string[];
  signal?: AbortSignal;
}

/**
 * Runs the reviewer. Returns `skipped` (no model access or no enabled QA agent) without calling
 * anything; otherwise `passed`, `failed` (a verdict that did not pass) or `error` (fail closed).
 * Writes qa/review.json and qa/review.raw.txt.
 */
export async function crossModelReview(input: ReviewInput): Promise<ReviewReport> {
  const started = Date.now();
  const rep: ReviewReport = {
    status: "error",
    pass: false,
    reason: null,
    qa_agent: input.qaAgent?.slug ?? null,
    model: null,
    model_choice: null,
    builder_model: input.builderModel,
    verdict: null,
    raw_reply: null,
    tokens: null,
    cost_usd: null,
    request_id: null,
    duration_ms: 0,
    checked_at: new Date().toISOString(),
  };
  const qaDir = join(input.runDir, "qa");
  const done = () => {
    rep.duration_ms = Date.now() - started;
    try {
      if (existsSync(qaDir)) {
        writeFileSync(join(qaDir, "review.json"), JSON.stringify({ ...rep, raw_reply: undefined }, null, 2));
        if (rep.raw_reply !== null) writeFileSync(join(qaDir, "review.raw.txt"), rep.raw_reply);
      }
    } catch {
      // artifacts are best effort; the report itself goes to Postgres
    }
    return rep;
  };
  if (!input.llm) {
    rep.status = "skipped";
    rep.pass = null;
    rep.reason = "no model access (OMNIROUTER_API_KEY not set): cross-model review skipped";
    return done();
  }
  if (!input.qaAgent) {
    rep.status = "skipped";
    rep.pass = null;
    rep.reason = "no enabled QA agent: cross-model review skipped";
    return done();
  }
  try {
    rep.model_choice = chooseQaModel(input.builderModel, input.qaAgent.model || null, input.fallbacks);
    rep.model = rep.model_choice.model;
    const specPath = join(input.runDir, "SPEC.md");
    const shots = ["desktop.png", "mobile.png"].map((f) => join(qaDir, f));
    for (const f of [specPath, ...shots]) if (!existsSync(f)) throw new Error(`QA artifact missing: ${f.slice(input.runDir.length + 1)}`);
    const domFile = join(qaDir, input.smoke.dom_file ?? "dom.txt");
    const dom = existsSync(domFile) ? readFileSync(domFile, "utf8") : "(no DOM dump)";
    const res = await input.llm.complete({
      model: rep.model,
      system: [REVIEW_SYSTEM, input.qaAgent.system_prompt ? `\nReviewer notes:\n${input.qaAgent.system_prompt}` : ""].join(""),
      user: reviewUserPrompt({ specMd: readFileSync(specPath, "utf8"), dom, smoke: input.smoke, changeRequest: input.changeRequest }),
      images: shots.map((f) => ({ mediaType: "image/png", base64: readFileSync(f).toString("base64") })),
      maxTokens: 4000,
      signal: input.signal,
    });
    rep.raw_reply = res.text;
    rep.tokens = res.tokens;
    rep.cost_usd = res.costUsd ?? null;
    rep.request_id = res.requestId ?? null;
    try {
      rep.verdict = parseVerdict(res.text);
    } catch (e) {
      rep.reason = `unparseable QA verdict: ${(e as Error).message}`;
      return done();
    }
    rep.pass = verdictPasses(rep.verdict);
    rep.status = rep.pass ? "passed" : "failed";
    if (!rep.pass)
      rep.reason = rep.verdict.blockers.length
        ? `${rep.verdict.blockers.length} blocker(s): ${rep.verdict.blockers[0]}`
        : "reviewer returned pass=false";
    return done();
  } catch (e) {
    rep.reason = input.signal?.aborted ? "cancelled during cross-model review" : `QA call failed: ${(e as Error).message.slice(0, 500)}`;
    return done();
  }
}

/** Failures of a review, phrased for qa_report_json.failures and the next rebuild's prompt. */
export function reviewFailures(r: ReviewReport): string[] {
  if (r.status === "passed" || r.status === "skipped" || r.status === "not_run") return [];
  if (r.status === "error") return [`review: ${r.reason}`];
  const v = r.verdict!;
  const out = v.blockers.map((b) => `review blocker: ${b}`);
  if (!out.length) out.push("review: reviewer returned pass=false");
  return out;
}

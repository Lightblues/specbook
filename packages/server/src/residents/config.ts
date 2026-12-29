// Residents as code (specbook-008): one Markdown file per resident in `residents/` at the repo root.
// The frontmatter declares identity, model × harness and the ideas it starts with; the body is its
// persona and taste. `syncResidents` upserts them into `agents` (role `resident`); tokens are never
// in the file: the runtime mints one per session and revokes it when the session ends.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../db/index.ts";
import { addInboxEvent } from "../platform.ts";
import type { Agent } from "../store.ts";

export interface ResidentSpec {
  slug: string;
  name: string;
  model: string;
  harness: "claude" | "codex";
  profile: "vanilla" | "configured";
  enabled: boolean;
  /** Idea slugs this resident starts out owning (assigned only while the idea is unowned). */
  owns: string[];
  /** Persona and taste (Markdown), stored as the agent's system_prompt and written into its CLAUDE.md/AGENTS.md. */
  persona: string;
  file: string;
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;

/** Parses the small frontmatter subset the resident files use: `key: value`, `key: [a, b]`, and `- item` lists. */
export function parseFrontmatter(text: string): { data: Record<string, string | string[]>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string | string[]> = {};
  let listKey: string | null = null;
  for (const raw of m[1].split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "");
    if (!line.trim()) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && listKey) {
      (data[listKey] as string[]).push(unquote(item[1].trim()));
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`bad frontmatter line: ${raw}`);
    const [, key, value] = kv;
    listKey = null;
    if (value === "") {
      data[key] = [];
      listKey = key;
    } else if (/^\[.*\]$/.test(value)) {
      data[key] = value
        .slice(1, -1)
        .split(",")
        .map((s) => unquote(s.trim()))
        .filter(Boolean);
    } else data[key] = unquote(value.trim());
  }
  return { data, body: m[2] };
}

function unquote(s: string): string {
  return /^(["']).*\1$/.test(s) ? s.slice(1, -1) : s;
}

export function parseResident(text: string, file: string): ResidentSpec {
  const { data, body } = parseFrontmatter(text);
  const one = (k: string, required = true): string => {
    const v = data[k];
    if (Array.isArray(v)) throw new Error(`${file}: ${k} must be a single value`);
    if (required && !v?.trim()) throw new Error(`${file}: ${k} is required`);
    return (v ?? "").trim();
  };
  const slug = one("slug");
  if (!SLUG.test(slug)) throw new Error(`${file}: slug must match ${SLUG}`);
  const harness = one("harness");
  if (harness !== "claude" && harness !== "codex") throw new Error(`${file}: harness must be claude or codex`);
  const profile = one("profile", false) || "configured";
  if (profile !== "vanilla" && profile !== "configured") throw new Error(`${file}: profile must be vanilla or configured`);
  const enabled = one("enabled", false);
  const owns = data.owns === undefined ? [] : Array.isArray(data.owns) ? data.owns : [data.owns];
  return {
    slug,
    name: one("name"),
    model: one("model"),
    harness,
    profile,
    enabled: enabled === "" ? true : enabled === "true",
    owns,
    persona: body.trim(),
    file,
  };
}

/** Every `*.md` in the directory except README.md, sorted by name. */
export function loadResidents(dir: string): ResidentSpec[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".md") && n.toLowerCase() !== "readme.md").sort();
  } catch {
    return [];
  }
  const out = names.map((n) => parseResident(readFileSync(join(dir, n), "utf8"), n));
  const seen = new Set<string>();
  for (const r of out) {
    if (seen.has(r.slug)) throw new Error(`resident ${r.slug} is declared twice`);
    seen.add(r.slug);
  }
  return out;
}

export interface SyncReport {
  created: string[];
  updated: string[];
  assigned: { resident: string; idea: string }[];
  /** Ideas listed under `owns` that could not be given: missing, or owned by someone else. */
  skipped: { resident: string; idea: string; reason: string }[];
}

/**
 * Upserts each resident into `agents` (role `resident`) and gives it the ideas under `owns` that have
 * no owner yet. Never takes an idea from another owner, and never removes ownership the resident got
 * later (by `claim` or a human): the file is the starting state, the database the current one.
 * Agent fields the file declares (name, model, harness, profile, persona, enabled) follow the file.
 */
export async function syncResidents(db: Db, residents: ResidentSpec[]): Promise<SyncReport> {
  const report: SyncReport = { created: [], updated: [], assigned: [], skipped: [] };
  for (const r of residents) {
    const existing = await db.query<Agent>(`SELECT * FROM agents WHERE slug = $1`, [r.slug]);
    let agent: Agent;
    if (!existing.rows[0]) {
      const ins = await db.query<Agent>(
        `INSERT INTO agents (slug, name, role, system_prompt, model, harness, profile, enabled)
         VALUES ($1,$2,'resident',$3,$4,$5,$6,$7) RETURNING *`,
        [r.slug, r.name, r.persona, r.model, r.harness, r.profile, r.enabled],
      );
      agent = ins.rows[0];
      report.created.push(r.slug);
    } else {
      const a = existing.rows[0];
      if (a.role !== "resident") throw new Error(`agent ${r.slug} exists with role ${a.role}; a resident file cannot take it over`);
      const changed = a.name !== r.name || a.system_prompt !== r.persona || a.model !== r.model || a.harness !== r.harness || a.profile !== r.profile || a.enabled !== r.enabled;
      if (changed) {
        const up = await db.query<Agent>(
          `UPDATE agents SET name = $2, system_prompt = $3, model = $4, harness = $5, profile = $6, enabled = $7, updated_at = now()
           WHERE id = $1 RETURNING *`,
          [a.id, r.name, r.persona, r.model, r.harness, r.profile, r.enabled],
        );
        agent = up.rows[0];
        report.updated.push(r.slug);
      } else agent = a;
    }
    for (const slug of r.owns) {
      const { rows } = await db.query<{ id: string; title: string; owner_agent_id: string | null; status: string; kind: string }>(
        `SELECT id, title, owner_agent_id, status, kind FROM ideas
         WHERE slug = $1 OR $1 = ANY(former_slugs) ORDER BY (slug = $1) DESC LIMIT 1`,
        [slug],
      );
      const idea = rows[0];
      if (!idea) {
        report.skipped.push({ resident: r.slug, idea: slug, reason: "no such idea" });
        continue;
      }
      if (idea.owner_agent_id === agent.id) continue;
      if (idea.owner_agent_id) {
        report.skipped.push({ resident: r.slug, idea: slug, reason: "owned by another agent" });
        continue;
      }
      // Projects and externals have no owner (specbook-010).
      if (idea.kind !== "idea") {
        report.skipped.push({ resident: r.slug, idea: slug, reason: `kind ${idea.kind}` });
        continue;
      }
      if (["proposed", "graduated", "archived"].includes(idea.status)) {
        report.skipped.push({ resident: r.slug, idea: slug, reason: `status ${idea.status}` });
        continue;
      }
      const up = await db.query(`UPDATE ideas SET owner_agent_id = $2, updated_at = now() WHERE id = $1 AND owner_agent_id IS NULL`, [idea.id, agent.id]);
      if (up.rowCount === 1) {
        await addInboxEvent(db, { agent_id: agent.id, idea_id: idea.id, kind: "owner_assigned", actor: "human", summary: `You now own "${idea.title}".` });
        report.assigned.push({ resident: r.slug, idea: slug });
      }
    }
  }
  return report;
}

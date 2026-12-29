// specbook-010 data migration: seeded ideas → entries. The project-like seeds become `project` entries (renamed
// to their baton name, the old slug kept in `former_slugs`), their owners are released, the 15 prototype entries
// (.ea/docs/prototype/entries) are loaded as written, and every entry gets exactly one `area/` tag.
//
//   node packages/server/src/migrate-entries.ts            # dry run: prints the plan, writes nothing
//   node packages/server/src/migrate-entries.ts --apply    # pg_dump backup to /data/specbook/backups, then apply
//
// The plan is computed from the database as it is, so a second run plans nothing new (idempotent).
import { execFile } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import type { Db } from "./db/index.ts";
import { AREA_PREFIX, addRating, addRelation, normalizeLinks, normalizeTags, putDoc, type Kind, type RatingState, type Relation } from "./entries.ts";
import { addInboxEvent, addSpecRevision } from "./platform.ts";
import { createIdea, type Idea, type IdeaStatus } from "./store.ts";
import { slugify } from "./util.ts";

// ---------- the prototype ----------

export interface ProtoEntry {
  kind: Kind;
  slug: string;
  title: string;
  pitch: string;
  status: IdeaStatus;
  source: string | null;
  added: string;
  ratings: { at: string; stars?: number; state?: RatingState; note?: string; sample?: boolean }[];
  tags: string[];
  links: { label: string; url: string; kind?: string; private?: boolean }[];
  relations: { relation: Relation; to: string }[];
  body: string;
  docs: { path: string; title: string; body: string }[];
}

function frontmatter(src: string): { data: Record<string, unknown>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  if (!m) return { data: {}, body: src };
  return { data: (parseYaml(m[1]) ?? {}) as Record<string, unknown>, body: src.slice(m[0].length).replace(/^\n+/, "") };
}

const isoDate = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

/** Reads `<dir>/<slug>/index.md` (+ topic docs `<path>.md`) for every entry directory. */
export function readPrototype(dir: string): ProtoEntry[] {
  const out: ProtoEntry[] = [];
  for (const slug of readdirSync(dir).sort()) {
    const index = join(dir, slug, "index.md");
    if (!existsSync(index)) continue;
    const { data, body } = frontmatter(readFileSync(index, "utf8"));
    const docs = readdirSync(join(dir, slug))
      .filter((f) => f.endsWith(".md") && f !== "index.md")
      .sort()
      .map((f) => {
        const d = frontmatter(readFileSync(join(dir, slug, f), "utf8"));
        const path = f.slice(0, -3);
        return { path, title: String(d.data.title ?? path), body: d.body };
      });
    out.push({
      kind: data.kind as Kind,
      slug: String(data.slug ?? slug),
      title: String(data.title ?? slug),
      pitch: String(data.pitch ?? ""),
      status: String(data.status ?? "active") as IdeaStatus,
      source: data.source ? String(data.source) : null,
      added: isoDate(data.added ?? new Date()),
      ratings: ((data.ratings as Record<string, unknown>[] | undefined) ?? []).map((r) => ({ ...r, at: isoDate(r.at) })) as ProtoEntry["ratings"],
      tags: (data.tags as string[] | undefined) ?? [],
      links: (data.links as ProtoEntry["links"] | undefined) ?? [],
      relations: (data.relations as ProtoEntry["relations"] | undefined) ?? [],
      body,
      docs,
    });
  }
  return out;
}

// ---------- the seed mapping ----------

/**
 * What each seeded idea (scripts/seed-ideas) becomes. `to`: the baton name when it differs from the seed slug.
 * Sub-features of a project and the life ideas stay `idea` with a relation or an area.
 */
export const SEED_MAP: Record<string, { kind: Kind; to?: string; area?: string; relation?: { relation: Relation; to: string } }> = {
  "agent-kiln": { kind: "project", to: "kiln" },
  agora: { kind: "project", area: "agent-infra" },
  "ai-lemma": { kind: "project", to: "lemma" },
  "app-vibeu": { kind: "project", to: "vibeu" },
  assay: { kind: "project" },
  baton: { kind: "project" },
  clu: { kind: "project" },
  "coding-agent-harness-etho": { kind: "project", to: "etho" },
  erudite: { kind: "project" },
  graphmind: { kind: "project", area: "knowledge" },
  "harness-hooks": { kind: "project", to: "cc-plugin" },
  hone: { kind: "project" },
  intake: { kind: "project" },
  iris: { kind: "project" },
  "issue-coding-agent-forge": { kind: "project", to: "forge" },
  jig: { kind: "project" },
  loupe: { kind: "project" },
  ludus: { kind: "project" },
  lumen: { kind: "project" },
  nexus: { kind: "project" },
  "paseo-plugins": { kind: "project" },
  "pdl-pgl": { kind: "project", area: "agent-infra" },
  "puzzle-jam": { kind: "project" },
  skills: { kind: "project" },
  sonar: { kind: "project" },
  thesis: { kind: "project" },
  // stay ideas
  taki: { kind: "idea", area: "knowledge", relation: { relation: "extends", to: "intake" } },
  "ui-ai-emma": { kind: "idea", area: "learning", relation: { relation: "extends", to: "lemma" } },
  "vibeu-build-room": { kind: "idea", area: "apps", relation: { relation: "extends", to: "vibeu" } },
  "retired-project-cards": { kind: "idea", area: "knowledge" },
  "inbox-to-page-turn-an-email-into-a-clean-shareable-web-page": { kind: "idea", area: "apps" },
  "travel-handbook": { kind: "idea", area: "life" },
  "photo-to-figurine": { kind: "idea", area: "life" },
  "parametric-home-parts": { kind: "idea", area: "life" },
  "talk-verification-moat": { kind: "idea", area: "research" },
  "e2e-tap-counter-specbook-007-test": { kind: "idea", area: "test" },
};

/** Seed tags that were really statuses; the status column carries them now. */
const STATUS_TAGS = new Set(["active", "retired", "ref"]);

export interface BatonInfo {
  status: string;
  area: string | null;
}

export interface SeedRow {
  id: string;
  slug: string;
  kind: Kind;
  title: string;
  status: IdeaStatus;
  tags: string[];
  owner_slug: string | null;
  owner_agent_id: string | null;
  source: string | null;
}

export interface PlanStep {
  /** The entry's slug now (or the prototype slug for a new entry). */
  slug: string;
  action: "update" | "create" | "unchanged";
  rename?: string;
  kind: Kind;
  status: IdeaStatus;
  tags: string[];
  source: string | null;
  /** The resident whose ownership ends (the entry became a project). */
  release?: string;
  /** Loaded from the prototype: body, links, ratings, relations, docs. */
  prototype?: boolean;
  relation?: { relation: Relation; to: string };
  note?: string;
}

function projectStatus(baton: BatonInfo | undefined): IdeaStatus {
  if (!baton) return "retired";
  return baton.status === "parked" ? "parked" : baton.status === "retired" ? "retired" : "active";
}

/** The migration as data: one step per existing entry and per prototype entry. Pure, so tests can run it. */
export function planMigration(rows: SeedRow[], proto: ProtoEntry[], baton: Map<string, BatonInfo>): PlanStep[] {
  const steps: PlanStep[] = [];
  const protoBySlug = new Map(proto.map((p) => [p.slug, p]));
  const taken = new Set(rows.map((r) => r.slug));
  for (const r of rows) {
    const m = SEED_MAP[r.slug];
    const target = m?.to && !taken.has(m.to) ? m.to : r.slug;
    const p = protoBySlug.get(target);
    const kind: Kind = p?.kind ?? m?.kind ?? r.kind;
    const b = baton.get(target);
    let status: IdeaStatus = r.status;
    if (p) status = p.status;
    else if (kind === "project" && r.kind !== "project") status = projectStatus(b);
    let tags = p ? normalizeTags(p.tags) : normalizeTags(r.tags.filter((t) => !STATUS_TAGS.has(t)));
    if (!tags.some((t) => t.startsWith(AREA_PREFIX))) {
      const area = m?.area ?? b?.area ?? null;
      tags = [`${AREA_PREFIX}${area ? slugify(area) : "unsorted"}`, ...tags];
    }
    const source = p?.source ?? (kind === "project" && b ? `baton:${target}` : r.source);
    const step: PlanStep = {
      slug: r.slug,
      action: "update",
      kind,
      status,
      tags,
      source,
      ...(target !== r.slug ? { rename: target } : {}),
      ...(kind !== "idea" && r.owner_slug ? { release: r.owner_slug } : {}),
      ...(p ? { prototype: true } : {}),
      ...(m?.relation ? { relation: m.relation } : {}),
    };
    if (!m && !p) step.note = "not in the seed map: kind kept";
    const same =
      !step.rename && !step.release && !step.prototype && kind === r.kind && status === r.status && source === r.source && tags.join() === r.tags.join();
    if (same) step.action = "unchanged";
    steps.push(step);
    protoBySlug.delete(target);
  }
  for (const p of protoBySlug.values())
    steps.push({ slug: p.slug, action: "create", kind: p.kind, status: p.status, tags: normalizeTags(p.tags), source: p.source, prototype: true });
  return steps;
}

export function formatPlan(steps: PlanStep[]): string {
  const lines = steps.map((s) => {
    const bits = [
      s.action.padEnd(9),
      s.slug.padEnd(30),
      s.kind.padEnd(8),
      s.status.padEnd(9),
      s.rename ? `→ ${s.rename}` : "",
      s.release ? `release ${s.release}` : "",
      s.prototype ? "prototype" : "",
      s.relation ? `${s.relation.relation} ${s.relation.to}` : "",
      s.tags.find((t) => t.startsWith(AREA_PREFIX)) ?? "",
      s.note ?? "",
    ];
    return bits.filter(Boolean).join("  ");
  });
  const count = (f: (s: PlanStep) => boolean) => steps.filter(f).length;
  lines.push(
    `\n${steps.length} entries: ${count((s) => s.kind === "project")} project, ${count((s) => s.kind === "idea")} idea, ${count((s) => s.kind === "external")} external; ` +
      `${count((s) => s.action === "create")} to create, ${count((s) => !!s.rename)} renames, ${count((s) => !!s.release)} owners released, ${count((s) => s.action === "unchanged")} unchanged`,
  );
  return lines.join("\n");
}

// ---------- applying ----------

/** Works on a database the specbook-010 schema has not reached yet (the dry run does not migrate). */
export async function loadSeedRows(db: Db): Promise<SeedRow[]> {
  const cols = await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ideas' AND column_name = 'kind'`);
  const extra = cols.rows[0] ? "i.kind, i.source" : "'idea'::text AS kind, NULL::text AS source";
  const { rows } = await db.query<SeedRow>(
    `SELECT i.id, i.slug, ${extra}, i.title, i.status, i.tags, i.owner_agent_id, a.slug AS owner_slug
       FROM ideas i LEFT JOIN agents a ON a.id = i.owner_agent_id ORDER BY i.slug`,
  );
  return rows;
}

/** Prototype files may write a relation from the other side (`used_by: sonar` on forge = sonar uses forge). */
const INVERSE_KEYS: Record<string, Relation> = {
  used_by: "uses",
  extended_by: "extends",
  borrowed_by: "borrows",
  revived_by: "revives",
  inspired_by: "inspired",
  graduated_from: "graduated_to",
};

type Pending = { from: string; relation: Relation; to: string };

async function loadProto(db: Db, idea: Idea, p: ProtoEntry, pending: Pending[]) {
  await db.query(`UPDATE ideas SET title = $2, pitch = $3, links = $4, added = $5::date, summary = CASE WHEN summary = '' THEN $3 ELSE summary END WHERE id = $1`, [
    idea.id,
    p.title,
    p.pitch,
    JSON.stringify(normalizeLinks(p.links)),
    p.added,
  ]);
  if (idea.spec_md.trim() !== p.body.trim()) {
    // The seed spec stays as the earlier revision; the prototype body becomes the index doc.
    const prev = await db.query(`SELECT 1 FROM spec_revisions WHERE idea_id = $1 AND doc_path = 'index' LIMIT 1`, [idea.id]);
    if (!prev.rows[0] && idea.spec_md.trim())
      await addSpecRevision(db, idea.id, { author_type: "human", body_md: idea.spec_md, note: "seed spec (before specbook-010)", at: new Date(idea.created_at).toISOString() });
    await putDoc(db, idea, "index", { body_md: p.body, note: "prototype entry (specbook-010)", author_type: "human" });
  }
  for (const d of p.docs) {
    const cur = await db.query<{ body_md: string }>(`SELECT body_md FROM entry_docs WHERE idea_id = $1 AND path = $2`, [idea.id, d.path]);
    if (cur.rows[0]?.body_md.trim() !== d.body.trim()) await putDoc(db, idea, d.path, { body_md: d.body, title: d.title, note: "prototype topic (specbook-010)", author_type: "human" });
  }
  for (const r of p.ratings) {
    const dup = await db.query(
      `SELECT 1 FROM ratings WHERE idea_id = $1 AND at::date = $2::date AND stars IS NOT DISTINCT FROM $3 AND state IS NOT DISTINCT FROM $4`,
      [idea.id, r.at, r.stars ?? null, r.state ?? null],
    );
    if (!dup.rows[0]) await addRating(db, { ...idea, owner_agent_id: null }, { stars: r.stars ?? null, state: r.state ?? null, note: r.note, at: r.at, sample: r.sample });
  }
  for (const rel of p.relations) {
    const inv = INVERSE_KEYS[rel.relation as string];
    if (inv) pending.push({ from: rel.to, relation: inv, to: idea.slug });
    else await addRelation(db, idea, { relation: rel.relation, to: rel.to, note: "" }, "human");
  }
}

/** Inverse relations go on their subject once every entry exists; a subject with no entry is reported and skipped. */
async function applyPending(db: Db, pending: Pending[]) {
  for (const r of pending) {
    const { rows } = await db.query<Idea>(`SELECT * FROM ideas WHERE slug = $1 OR $1 = ANY(former_slugs) ORDER BY (slug = $1) DESC LIMIT 1`, [r.from]);
    if (!rows[0]) {
      console.warn(`skipped: ${r.from} ${r.relation} ${r.to} (no entry ${r.from})`);
      continue;
    }
    await addRelation(db, rows[0], { relation: r.relation, to: r.to, note: "" }, "human");
  }
}

/** Applies a plan in one transaction. Returns the slugs touched. */
export async function applyMigration(db: Db, steps: PlanStep[], proto: ProtoEntry[]): Promise<string[]> {
  const protoBySlug = new Map(proto.map((p) => [p.slug, p]));
  const client = await db.connect();
  const touched: string[] = [];
  const pending: Pending[] = [];
  try {
    await client.query("BEGIN");
    const q = client as unknown as Db;
    for (const s of steps) {
      if (s.action === "unchanged") continue;
      let idea: Idea;
      if (s.action === "create") {
        const p = protoBySlug.get(s.slug)!;
        idea = await createIdea(q, { title: p.title, slug: p.slug, kind: p.kind, pitch: p.pitch, summary: p.pitch, status: p.status, tags: s.tags, source: p.source, added: p.added });
      } else {
        const final = s.rename ?? s.slug;
        const { rows } = await client.query<Idea>(
          `UPDATE ideas SET slug = $2, former_slugs = CASE WHEN $2 <> slug AND NOT (slug = ANY(former_slugs)) THEN former_slugs || slug ELSE former_slugs END,
                  kind = $3, status = $4, tags = $5, source = $6, updated_at = now()
            WHERE slug = $1 RETURNING *`,
          [s.slug, final, s.kind, s.status, s.tags, s.source],
        );
        idea = rows[0];
        if (s.release && idea.owner_agent_id) {
          const agentId = idea.owner_agent_id;
          await client.query(`UPDATE ideas SET owner_agent_id = NULL WHERE id = $1`, [idea.id]);
          await addInboxEvent(q, {
            agent_id: agentId,
            idea_id: idea.id,
            kind: "owner_released",
            actor: "human",
            summary: `"${idea.title}" is now a ${s.kind} entry (synced from baton); you no longer own it. Its builds and demos stay.`,
          });
          await client.query(`INSERT INTO agent_actions (agent_id, idea_id, action, detail) VALUES ($1, $2, 'owner_released', $3)`, [
            agentId,
            idea.id,
            JSON.stringify({ reason: `became a ${s.kind} entry (specbook-010)`, by: "migration" }),
          ]);
          idea.owner_agent_id = null;
        }
      }
      if (s.prototype) await loadProto(q, idea, protoBySlug.get(idea.slug)!, pending);
      if (s.relation) await addRelation(q, idea, { ...s.relation, note: "" }, "human");
      touched.push(idea.slug);
    }
    await applyPending(q, pending);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  return touched;
}

/** Tables a backup covers: the entry table and everything that hangs off it. */
export const BACKUP_TABLES = ["ideas", "comments", "spec_revisions", "builds", "inbox_events", "agent_actions", "feedback", "entry_docs", "entry_relations", "ratings", "entry_assets"];

/** pg_dump (custom format) of BACKUP_TABLES through the Postgres container, so the client matches the server. */
export function backup(databaseUrl: string, dir: string, container = "deploy-postgres-1"): Promise<string> {
  const u = new URL(databaseUrl);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `entries-${new Date().toISOString().replace(/[:.]/g, "-")}.dump`);
  const args = ["exec", "-i", "-e", "PGPASSWORD", container, "pg_dump", "-h", "127.0.0.1", "-p", u.port || "5432", "-U", decodeURIComponent(u.username), "-d", u.pathname.slice(1), "-Fc"];
  for (const t of BACKUP_TABLES) args.push("-t", t);
  return new Promise((resolve, reject) => {
    const out = createWriteStream(file, { mode: 0o600 });
    const p = execFile("docker", args, { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }, encoding: "buffer", maxBuffer: 1 << 30 }, (err) => {
      if (err) reject(new Error(`pg_dump failed: ${err.message.split("\n")[0]}`));
    });
    p.stdout!.pipe(out);
    out.on("finish", () => resolve(file));
  });
}

// ---------- CLI ----------

async function main() {
  const { openDb, migrate } = await import("./db/index.ts");
  const { batonCli } = await import("./baton-sync.ts");
  const apply = process.argv.includes("--apply");
  const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
  const proto = readPrototype(join(repoRoot, ".ea/docs/prototype/entries"));
  const url = process.env.SPECBOOK_DATABASE_URL;
  if (!url) throw new Error("SPECBOOK_DATABASE_URL is not set");
  const db = openDb(url);
  try {
    if (apply) await migrate(db);
    const baton = new Map((await batonCli()()).map((p) => [p.name, { status: p.status ?? "active", area: p.area ?? null }]));
    const steps = planMigration(await loadSeedRows(db), proto, baton);
    console.log(formatPlan(steps));
    if (!apply) {
      console.log("\ndry run: nothing written (pass --apply)");
      return;
    }
    const file = await backup(url, process.env.SPECBOOK_BACKUP_DIR ?? "/data/specbook/backups");
    console.log(`\nbackup: ${file} (restore: pg_restore --clean -t <table> …)`);
    const touched = await applyMigration(db, steps, proto);
    console.log(`applied: ${touched.length} entries`);
  } finally {
    await db.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();

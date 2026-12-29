// baton sync (specbook-010): every baton project is a `project` entry. Read-only from baton (`baton projects
// --json`); specbook never writes to baton. The sync owns `synced`, `status` and the relations it created
// (origin 'baton'); title, pitch, tags, links, body and ratings are the user's and are only filled in when an
// entry is created (or the area tag when it has none).
import { execFile } from "node:child_process";
import type { Db } from "./db/index.ts";
import { AREA_PREFIX, DEFAULT_AREA, type Link } from "./entries.ts";
import { slugify } from "./util.ts";

export interface BatonProject {
  name: string;
  summary?: string | null;
  status?: string | null;
  area?: string | null;
  layer?: string | null;
  role?: string | null;
  origin?: string | null;
  scope?: string | null;
  parent?: string | null;
  uses?: { project: string; via?: string | null; note?: string | null }[];
  replaces?: string[];
  repo?: string | null;
  serves?: { url?: string | null }[];
  ships?: string[];
  page?: string | null;
  live?: { forge?: { counts?: Record<string, number>; open?: number } | null } | null;
}

/** Where the project list comes from: the baton CLI in production, a fixture in tests. */
export type BatonSource = () => Promise<BatonProject[]>;

export function batonCli(bin = "baton", timeoutMs = 60_000): BatonSource {
  return () =>
    new Promise((resolve, reject) => {
      execFile(bin, ["projects", "--json"], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(new Error(`baton projects --json failed: ${err.message}`));
        try {
          const j = JSON.parse(stdout) as { projects?: BatonProject[] };
          if (!Array.isArray(j.projects)) throw new Error("no projects array");
          resolve(j.projects);
        } catch (e) {
          reject(new Error(`baton projects --json: bad output (${(e as Error).message})`));
        }
      });
    });
}

/** Which baton projects become entries: the user's own personal projects that are things one can use or learn
 *  from (apps, tools, platforms, services). Work repos, third-party services, forks, machines, infra and
 *  output (blogs, notes) stay out (user, 2026-12-29). */
export const ENTRY_LAYERS = new Set(["app", "tool", "platform", "service"]);
export function inScope(p: BatonProject & { layer?: string | null }): boolean {
  return p.scope === "personal" && p.origin === "own" && ENTRY_LAYERS.has(p.layer ?? "");
}

/** baton's project statuses → entry status (content.md: active | parked | retired). */
export function entryStatus(batonStatus: string | null | undefined): "active" | "parked" | "retired" {
  if (batonStatus === "parked") return "parked";
  if (batonStatus === "retired") return "retired";
  return "active"; // active, maintain
}

/** The entry slug for a baton name (`utu_sglang` → `utu-sglang`). */
export function batonSlug(name: string): string {
  return slugify(name);
}

/** Default links from baton: the GitHub repo and each served site (health paths stripped). */
export function defaultLinks(p: BatonProject): Link[] {
  const out: Link[] = [];
  for (const s of p.serves ?? []) {
    if (!s.url || !/^https?:\/\//.test(s.url)) continue;
    let u: URL;
    try {
      u = new URL(s.url);
    } catch {
      continue;
    }
    const url = /^\/(?:api\/)?healthz?$|^\/_gate\/login$|^\/?$/.test(u.pathname) ? `${u.origin}/` : u.href;
    if (!out.some((l) => l.url === url)) out.push({ label: out.length ? u.host + (u.pathname === "/" ? "" : u.pathname) : "Open", url, kind: "try" });
  }
  const repo = p.repo?.trim();
  const gh = repo && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}` : repo && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+/.test(repo) ? repo.replace(/\.git$/, "") : null;
  if (gh) out.push({ label: "Repo", url: gh, kind: "repo" });
  return out;
}

/** Edges that say something about the project (data, api, cli, lib); `infra` (postgres, caddy) is left out. */
const RELATION_VIA = new Set(["data", "api", "cli", "lib"]);

export function syncedFields(p: BatonProject, all: BatonProject[]) {
  const usedBy = all.filter((o) => o.name !== p.name && (o.uses ?? []).some((u) => u.project === p.name)).map((o) => o.name);
  const forge = p.live?.forge ?? null;
  return {
    name: p.name,
    summary: p.summary ?? "",
    status: p.status ?? null,
    layer: p.layer ?? null,
    area: p.area ?? null,
    role: p.role ?? null,
    origin: p.origin ?? null,
    scope: p.scope ?? null,
    parent: p.parent ?? null,
    uses: (p.uses ?? []).map((u) => ({ project: u.project, via: u.via ?? null, note: u.note ?? null })),
    used_by: usedBy,
    replaces: p.replaces ?? [],
    ships: p.ships ?? [],
    page: p.page ?? null,
    forge: forge ? { done: forge.counts?.done ?? 0, todo: forge.counts?.todo ?? 0, open: forge.open ?? 0 } : null,
    links: defaultLinks(p),
  };
}

export interface BatonSyncReport {
  projects: number;
  created: string[];
  updated: string[];
  unchanged: number;
  relations: { added: number; removed: number };
  at: string;
}

/** JSON with sorted keys: jsonb does not keep key order, so a plain stringify never compares equal. */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

/**
 * Upserts one `project` entry per baton project. Matching: `source = 'baton:<name>'`, else a `project` entry
 * with that slug (or former slug) and no source. Idempotent: an unchanged project writes nothing.
 */
export async function syncBaton(db: Db, projects: BatonProject[]): Promise<BatonSyncReport> {
  const report: BatonSyncReport = { projects: projects.length, created: [], updated: [], unchanged: 0, relations: { added: 0, removed: 0 }, at: new Date().toISOString() };
  const slugOf = new Map(projects.map((p) => [p.name, batonSlug(p.name)]));
  // Out-of-scope projects: an entry synced earlier is hidden (kept, never deleted); none is created.
  const out = projects.filter((p) => p?.name && !inScope(p)).map((p) => `baton:${p.name}`);
  if (out.length)
    await db.query(`UPDATE ideas SET hidden = true WHERE kind = 'project' AND source = ANY($1) AND NOT hidden`, [out]);
  const scoped = new Set(projects.filter((p) => p?.name && inScope(p)).map((p) => p.name));
  await db.query(`UPDATE ideas SET hidden = false WHERE kind = 'project' AND source = ANY($1) AND hidden`, [[...scoped].map((n) => `baton:${n}`)]);
  for (const p of projects) {
    if (!p?.name || !scoped.has(p.name)) continue;
    const source = `baton:${p.name}`;
    const slug = slugOf.get(p.name)!;
    const synced = syncedFields(p, projects);
    const status = entryStatus(p.status);
    let { rows } = await db.query<{ id: string; slug: string; title: string; synced: Record<string, unknown> | null; status: string; tags: string[]; source: string | null; pitch: string }>(
      `SELECT id, slug, title, synced, status, tags, source, pitch FROM ideas WHERE source = $1`,
      [source],
    );
    if (!rows[0])
      ({ rows } = await db.query(
        `SELECT id, slug, title, synced, status, tags, source, pitch FROM ideas WHERE kind = 'project' AND source IS NULL AND (slug = $1 OR $1 = ANY(former_slugs)) LIMIT 1`,
        [slug],
      ));
    const area = `${AREA_PREFIX}${p.area ? slugify(p.area) : DEFAULT_AREA.slice(AREA_PREFIX.length)}`;
    let id: string;
    if (!rows[0]) {
      // A slug held by another entry (an idea or external with the same name) gets a suffix.
      const taken = await db.query(`SELECT 1 FROM ideas WHERE slug = $1 OR $1 = ANY(former_slugs)`, [slug]);
      const finalSlug = taken.rows[0] ? `${slug}-project` : slug;
      const ins = await db.query<{ id: string }>(
        `INSERT INTO ideas (slug, title, summary, pitch, kind, status, source, synced, tags, links, source_kind)
         VALUES ($1,$2,$3,$3,'project',$4,$5,$6,$7,$8,'human') RETURNING id`,
        [finalSlug, p.name, p.summary ?? "", status, source, stable(synced), [area], stable(defaultLinks(p))],
      );
      id = ins.rows[0].id;
      report.created.push(finalSlug);
    } else {
      const e = rows[0];
      id = e.id;
      const sets: string[] = [];
      const args: unknown[] = [id];
      if (e.source !== source) sets.push(`source = $${args.push(source)}`);
      if (stable(e.synced) !== stable(synced)) sets.push(`synced = $${args.push(stable(synced))}`);
      if (e.status !== status) sets.push(`status = $${args.push(status)}`);
      if (!e.tags.some((t) => t.startsWith(AREA_PREFIX))) sets.push(`tags = $${args.push([area, ...e.tags])}`);
      if (!e.pitch && p.summary) sets.push(`pitch = $${args.push(p.summary)}`);
      if (sets.length) {
        await db.query(`UPDATE ideas SET ${sets.join(", ")} WHERE id = $1`, args);
        report.updated.push(e.slug);
      } else report.unchanged++;
    }
    // Relations: replace this entry's baton-made `uses` edges with baton's current ones; human edges stay.
    const want = new Set((p.uses ?? []).filter((u) => RELATION_VIA.has(u.via ?? "") && u.project !== p.name && scoped.has(u.project)).map((u) => slugOf.get(u.project) ?? batonSlug(u.project)));
    const have = await db.query<{ to_slug: string }>(`SELECT to_slug FROM entry_relations WHERE idea_id = $1 AND origin = 'baton' AND relation = 'uses'`, [id]);
    const haveSet = new Set(have.rows.map((r) => r.to_slug));
    for (const t of haveSet)
      if (!want.has(t)) {
        await db.query(`DELETE FROM entry_relations WHERE idea_id = $1 AND origin = 'baton' AND relation = 'uses' AND to_slug = $2`, [id, t]);
        report.relations.removed++;
      }
    for (const t of want)
      if (!haveSet.has(t)) {
        const r = await db.query(
          `INSERT INTO entry_relations (idea_id, relation, to_slug, origin) VALUES ($1, 'uses', $2, 'baton') ON CONFLICT (idea_id, relation, to_slug) DO NOTHING`,
          [id, t],
        );
        report.relations.added += r.rowCount ?? 0;
      }
  }
  return report;
}

/** Runs the sync now and every `everyMs` (default 6 h); failures are logged and retried at the next tick. */
export function startBatonSync(
  db: Db,
  source: BatonSource,
  o: { everyMs?: number; log?: (m: string) => void; onReport?: (r: BatonSyncReport) => void } = {},
) {
  const log = o.log ?? console.log;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await syncBaton(db, await source());
      o.onReport?.(r);
      if (r.created.length || r.updated.length || r.relations.added || r.relations.removed)
        log(`baton sync: ${r.projects} projects, created ${r.created.length}, updated ${r.updated.length}, relations +${r.relations.added}/-${r.relations.removed}`);
    } catch (e) {
      log(`baton sync failed: ${(e as Error).message}`);
    } finally {
      running = false;
    }
  };
  void tick();
  const t = setInterval(() => void tick(), o.everyMs ?? 6 * 3600_000);
  t.unref();
  return () => clearInterval(t);
}

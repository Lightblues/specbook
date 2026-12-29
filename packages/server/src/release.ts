// Releases (§1A, specbook-007): an owner uploads a built dist/ as a tar.gz; the platform runs the QA gate and
// publishes it as a `builds` row (trigger `release`) with lineage to the idea's previous build.
//   Layer 1, the deterministic smoke plus a click-through of the primary controls, is the hard gate:
//            a release that fails it is recorded `failed` and its files are never served.
//   Layer 2, the cross-model review, runs after a passing layer 1 and is advisory: its verdict is posted on
//            the idea's timeline as the QA agent's comment and lands in the owner's inbox as `review`.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { runQa, type QaReport } from "@specbook/runner";
import type { Db } from "./db/index.ts";
import { reviewBuild, setIdeaStatusAfterBuild } from "./executor.ts";
import type { Llm } from "./llm.ts";
import { addInboxEvent, recordAction, requireOwner, type AgentPrincipal } from "./platform.ts";
import type { ReviewReport } from "./review.ts";
import { addComment, findIdea } from "./store.ts";
import { HttpError } from "./util.ts";

const run = promisify(execFile);

export const MAX_RELEASE_BYTES = 50 * 1024 * 1024;
export const MAX_RELEASE_UNPACKED_BYTES = 200 * 1024 * 1024;
export const MAX_RELEASE_FILES = 5000;

/** What the owner reports about the session that produced the release (all optional except git_commit). */
export interface ReleaseMeta {
  git_commit: string;
  note?: string;
  etho_session_id?: string | null;
  workspace_dir?: string | null;
  turns?: number | null;
  tokens?: number | null;
  cost_usd?: number | null;
  duration_ms?: number | null;
}

export interface ReleaseServiceOptions {
  db: Db;
  runsDir: string;
  llm?: Llm | null;
  qaFallbacks?: string[];
  /** Layer 1; defaults to the runner's smoke. Tests may pass their own browser through it. */
  qa?: (distDir: string, outDir: string) => Promise<QaReport>;
  log?: (msg: string) => void;
}

/** qa_report_json of a release: the gate is layer 1; the review is recorded beside it, never as a failure. */
export interface ReleaseReport {
  pass: boolean;
  gate: "smoke";
  failures: string[];
  smoke: QaReport | null;
  review: (ReviewReport & { advisory: true }) | { status: "not_run" | "pending"; reason: string; advisory: true };
  checked_at: string;
}

/** Lists a tar.gz and refuses anything but regular files and directories inside the archive root. */
export async function inspectTarball(file: string): Promise<{ files: number; bytes: number }> {
  let out: string;
  try {
    ({ stdout: out } = await run("tar", ["-tzvf", file], { maxBuffer: 64 * 1024 * 1024 }));
  } catch (e) {
    throw new HttpError(400, `not a readable tar.gz: ${(e as Error).message.split("\n")[0].slice(0, 200)}`);
  }
  let files = 0;
  let bytes = 0;
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const type = line[0];
    if (type !== "-" && type !== "d") throw new HttpError(400, `release archives may hold only files and directories: ${line.slice(0, 200)}`);
    // `-rw-r--r-- user/group  1234 2026-12-29 10:00 ./path`
    const m = /^\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.+)$/.exec(line);
    if (!m) throw new HttpError(400, `unexpected archive entry: ${line.slice(0, 200)}`);
    const name = m[2];
    if (name.startsWith("/") || name.split("/").includes("..")) throw new HttpError(400, `unsafe path in archive: ${name.slice(0, 200)}`);
    if (type === "-") {
      files++;
      bytes += Number(m[1]);
    }
  }
  if (files > MAX_RELEASE_FILES) throw new HttpError(413, `archive holds ${files} files (max ${MAX_RELEASE_FILES})`);
  if (bytes > MAX_RELEASE_UNPACKED_BYTES) throw new HttpError(413, `archive unpacks to ${bytes} bytes (max ${MAX_RELEASE_UNPACKED_BYTES})`);
  return { files, bytes };
}

/** The site root inside an unpacked archive: itself, or its only top-level directory when that holds index.html. */
export function siteRootOf(dir: string): string {
  if (existsSync(join(dir, "index.html"))) return dir;
  const entries = readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));
  if (entries.length === 1 && entries[0].isDirectory() && existsSync(join(dir, entries[0].name, "index.html"))) return join(dir, entries[0].name);
  return dir;
}

export class ReleaseService {
  private o: ReleaseServiceOptions;
  private reviews = new Map<string, Promise<void>>();

  constructor(o: ReleaseServiceOptions) {
    this.o = o;
  }

  /** Resolves when the advisory review of a release has been posted (or immediately). */
  waitForReview(buildId: string): Promise<void> {
    return this.reviews.get(buildId) ?? Promise.resolve();
  }

  async idle() {
    await Promise.all([...this.reviews.values()]);
  }

  /**
   * Owner-only. Unpacks the archive, runs layer 1 synchronously and answers with the build row; when layer 1
   * passed, the release is live before layer 2 starts.
   */
  async release(p: AgentPrincipal, ideaIdOrSlug: string, archive: Uint8Array, meta: ReleaseMeta) {
    const { db } = this.o;
    const idea = await findIdea(db, ideaIdOrSlug);
    requireOwner(idea, p, "release a demo");
    if (archive.byteLength > MAX_RELEASE_BYTES) throw new HttpError(413, `archive is larger than ${MAX_RELEASE_BYTES} bytes`);
    const started = Date.now();
    const agent = p.agent;
    const prev = await db.query<{ id: string }>(`SELECT id FROM builds WHERE idea_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [idea.id]);
    const ins = await db.query<{ id: string }>(
      `INSERT INTO builds (idea_id, agent_id, model, harness, profile, status, trigger, parent_build_id, rebuild_instructions,
         git_commit, etho_session_id, workspace_dir, turns, tokens, cost_usd, duration_ms)
       VALUES ($1,$2,$3,$4,$5,'qa','release',$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [
        idea.id,
        agent.id,
        agent.model || "unknown",
        (["claude", "codex", "antigravity", "grok", "script"] as const).includes(agent.harness as never) ? agent.harness : "script",
        agent.profile === "configured" ? "configured" : "vanilla",
        prev.rows[0]?.id ?? null,
        meta.note ?? null,
        meta.git_commit,
        meta.etho_session_id ?? null,
        meta.workspace_dir ?? null,
        meta.turns ?? null,
        meta.tokens ?? null,
        meta.cost_usd ?? null,
        meta.duration_ms ?? null,
      ],
    );
    const buildId = ins.rows[0].id;
    // The release itself is a run of the owner (audit: model, harness, profile, session, tokens, cost).
    const runRow = await db.query<{ id: string }>(
      `INSERT INTO runs (agent_id, idea_id, build_id, kind, status, model, harness, profile, etho_session_id, tokens, cost_usd)
       VALUES ($1,$2,$3,'release','running',$4,$5,$6,$7,$8,$9) RETURNING id`,
      [agent.id, idea.id, buildId, agent.model, agent.harness, agent.profile, meta.etho_session_id ?? null, meta.tokens ?? null, meta.cost_usd ?? null],
    );
    await db.query(`UPDATE ideas SET status = 'building', updated_at = now() WHERE id = $1 AND status NOT IN ('graduated','archived')`, [idea.id]);
    await recordAction(db, p, "release", { idea_id: idea.id, ref: buildId, detail: { git_commit: meta.git_commit, bytes: archive.byteLength } });

    const runDir = join(resolve(this.o.runsDir), idea.slug, buildId);
    const upload = join(runDir, "upload");
    const dist = join(runDir, "dist");
    let smoke: QaReport | null = null;
    let siteRoot = upload;
    let failures: string[] = [];
    try {
      mkdirSync(upload, { recursive: true });
      writeFileSync(join(runDir, "SPEC.md"), idea.spec_md.trim() ? idea.spec_md : `# ${idea.title}\n\n${idea.summary}`);
      writeFileSync(join(runDir, "release.json"), JSON.stringify({ agent: agent.slug, ...meta, received_at: new Date().toISOString() }, null, 2));
      const tgz = join(runDir, "release.tar.gz");
      writeFileSync(tgz, archive);
      await inspectTarball(tgz);
      await run("tar", ["-xzf", tgz, "-C", upload, "--no-same-owner", "--no-same-permissions"]);
      rmSync(tgz);
      siteRoot = siteRootOf(upload);
      smoke = await (this.o.qa ?? ((d, out) => runQa({ distDir: d, outDir: out })))(siteRoot, join(runDir, "qa"));
      failures = [...smoke.failures];
    } catch (e) {
      failures = [e instanceof HttpError ? e.message : `release failed before QA: ${(e as Error).message.slice(0, 500)}`];
    }
    const pass = Boolean(smoke?.pass) && failures.length === 0;
    // Only a release that passed layer 1 gets a dist/ the demo route will serve.
    if (pass) {
      renameSync(siteRoot, dist);
      if (siteRoot !== upload) rmSync(upload, { recursive: true, force: true });
    }
    else rmSync(upload, { recursive: true, force: true });
    const report: ReleaseReport = {
      pass,
      gate: "smoke",
      failures,
      smoke,
      review: pass ? { status: "pending", reason: "advisory review queued", advisory: true } : { status: "not_run", reason: "layer 1 failed", advisory: true },
      checked_at: new Date().toISOString(),
    };
    const previewUrl = pass ? `/demos/${idea.slug}/${buildId}/` : null;
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE builds SET status = $2, qa_pass = $3, qa_report_json = $4, preview_url = $5, finished_at = now() WHERE id = $1`,
        [buildId, pass ? "live" : "failed", smoke ? pass : false, JSON.stringify(report), previewUrl],
      );
      await client.query(
        `UPDATE runs SET status = $2, log_path = $3, summary = $4, duration_ms = $5, finished_at = now() WHERE id = $1`,
        [runRow.rows[0].id, pass ? "succeeded" : "failed", join(runDir, "release.json"), pass ? `released ${previewUrl}` : `layer 1 failed: ${failures[0] ?? "no report"}`.slice(0, 2000), Date.now() - started],
      );
      await setIdeaStatusAfterBuild(client, idea.id);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (pass && smoke) {
      const job = this.review({ ideaId: idea.id, buildId, runDir, smoke, report, ownerId: agent.id, builderModel: agent.model || "unknown" })
        .catch((e) => this.o.log?.(`release ${buildId}: review error: ${(e as Error).message}`))
        .finally(() => this.reviews.delete(buildId));
      this.reviews.set(buildId, job);
    }
    this.o.log?.(`release ${buildId} (${idea.slug}) by ${agent.slug}: ${pass ? "live" : "failed"}`);
    const { rows } = await db.query(`SELECT * FROM builds WHERE id = $1`, [buildId]);
    return rows[0] as { id: string; status: string; preview_url: string | null; qa_pass: boolean; qa_report_json: ReleaseReport };
  }

  /** Layer 2, advisory: never changes the build's status. */
  private async review(i: { ideaId: string; buildId: string; runDir: string; smoke: QaReport; report: ReleaseReport; ownerId: string; builderModel: string }) {
    const { db } = this.o;
    const rep = await reviewBuild(db, {
      llm: this.o.llm ?? null,
      qaFallbacks: this.o.qaFallbacks,
      ideaId: i.ideaId,
      buildId: i.buildId,
      builderModel: i.builderModel,
      runDir: i.runDir,
      smoke: i.smoke,
      changeRequest: null,
      log: this.o.log,
    });
    const { qa_agent_id, raw_reply: _raw, ...stored } = rep;
    const report: ReleaseReport = { ...i.report, review: { ...stored, raw_reply: null, advisory: true } };
    await db.query(`UPDATE builds SET qa_report_json = $2 WHERE id = $1`, [i.buildId, JSON.stringify(report)]);
    if (rep.status === "skipped" || !qa_agent_id) return;
    const idea = await findIdea(db, i.ideaId);
    const v = rep.verdict;
    const head = rep.status === "passed" ? "PASS" : rep.status === "failed" ? "FAIL" : "ERROR";
    const lines = [
      `**QA review (advisory) of release \`${i.buildId.slice(0, 8)}\`: ${head}**${rep.model ? ` · ${rep.model}` : ""}`,
      "",
      v ? v.summary : (rep.reason ?? ""),
    ];
    if (v?.blockers.length) lines.push("", "Blockers:", ...v.blockers.map((b) => `- ${b}`));
    if (v?.majors.length) lines.push("", "Majors:", ...v.majors.map((m) => `- ${m}`));
    if (v?.minors.length) lines.push("", "Minors:", ...v.minors.slice(0, 5).map((m) => `- ${m}`));
    const comment = await addComment(db, idea, { author_type: "agent", agent_id: qa_agent_id, body_md: lines.join("\n") });
    await addInboxEvent(db, {
      agent_id: i.ownerId,
      idea_id: i.ideaId,
      kind: "review",
      ref: i.buildId,
      actor: rep.qa_agent ?? "qa",
      summary: `${head}: ${v ? `${v.blockers.length} blockers, ${v.majors.length} majors. ${v.summary}` : (rep.reason ?? "")} (comment ${comment.id})`,
    });
  }
}


import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { LocalRunner } from "@specbook/runner";
import { createApp } from "./app.ts";
import { blobsFromEnv } from "./assets.ts";
import { batonCli } from "./baton-sync.ts";
import { BuildExecutor } from "./executor.ts";
import { migrate, openDb, seedAgents } from "./db/index.ts";
import { omniRouterLlm } from "./llm.ts";
import { ReleaseService } from "./release.ts";
import { loadResidents, syncResidents } from "./residents/config.ts";
import { ethoUploader } from "./residents/etho.ts";
import { ResidentRuntime } from "./residents/runtime.ts";
import { sonarClient } from "./sonar.ts";

const env = process.env;
const db = openDb(env.SPECBOOK_DATABASE_URL);
await migrate(db);
const seeded = await seedAgents(db);
if (seeded) console.log(`seeded ${seeded} agents`);

const llm = env.OMNIROUTER_API_KEY
  ? omniRouterLlm({ baseUrl: env.OMNIROUTER_URL ?? "http://127.0.0.1:33036", apiKey: env.OMNIROUTER_API_KEY })
  : null;
const runsDir = env.SPECBOOK_RUNS_DIR ?? "/data/specbook/runs";
// Builds use a dedicated router key when set (SPECBOOK_RUNNER_API_KEY), else the server's OmniRoute key.
const runnerKey = env.SPECBOOK_RUNNER_API_KEY ?? env.OMNIROUTER_API_KEY;
const executor = runnerKey
  ? new BuildExecutor({
      db,
      runner: new LocalRunner({
        runsDir,
        routerBaseUrl: env.SPECBOOK_RUNNER_BASE_URL ?? env.OMNIROUTER_URL ?? "http://127.0.0.1:33036",
        routerApiKey: runnerKey,
        configuredTemplate: env.SPECBOOK_CONFIGURED_HOME,
        defaultTimeoutMs: env.SPECBOOK_BUILD_TIMEOUT_MS ? Number(env.SPECBOOK_BUILD_TIMEOUT_MS) : undefined,
        defaultMaxTurns: env.SPECBOOK_BUILD_MAX_TURNS ? Number(env.SPECBOOK_BUILD_MAX_TURNS) : undefined,
      }),
      // Layer 2 of the QA gate (cross-model review) needs model access; without it builds go live on the smoke alone.
      llm,
      qaFallbacks: env.SPECBOOK_QA_FALLBACK_MODELS ? env.SPECBOOK_QA_FALLBACK_MODELS.split(",").map((m) => m.trim()).filter(Boolean) : undefined,
      concurrency: Number(env.SPECBOOK_BUILD_CONCURRENCY ?? 2),
    })
  : null;
if (executor) {
  const r = await executor.recover();
  if (r.failed || r.requeued) console.log(`builds recovered: ${r.failed} marked failed, ${r.requeued} re-queued`);
} else console.log("no runner key (SPECBOOK_RUNNER_API_KEY / OMNIROUTER_API_KEY): builds are queued but not executed");

const qaFallbacks = env.SPECBOOK_QA_FALLBACK_MODELS ? env.SPECBOOK_QA_FALLBACK_MODELS.split(",").map((m) => m.trim()).filter(Boolean) : undefined;
// Agent releases: layer 1 (smoke + click-through) gates, layer 2 (cross-model review) is advisory.
const releases = new ReleaseService({ db, runsDir, llm, qaFallbacks, log: (m) => console.log(m) });

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
let commit: string | null = null;
try {
  commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim() || null;
} catch {
  commit = null;
}
const version = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
const gateKeys = (env.GATE_ASSERTION_PUBKEY ?? "").split(",").map((k) => k.trim()).filter(Boolean);
if (!gateKeys.length) console.log("GATE_ASSERTION_PUBKEY unset: requests through the gate are refused (401); loopback callers still work");

// Residents (specbook-008): config as code in residents/, synced on start; the runtime wakes them.
const residentsConfig = env.SPECBOOK_RESIDENTS_CONFIG ?? join(repoRoot, "residents");
try {
  const r = await syncResidents(db, loadResidents(residentsConfig));
  if (r.created.length || r.updated.length || r.assigned.length) console.log(`residents synced: ${JSON.stringify(r)}`);
  for (const s of r.skipped) console.log(`residents: ${s.resident} does not get ${s.idea} (${s.reason})`);
} catch (e) {
  console.error(`residents: sync failed: ${(e as Error).message}`);
}
const num = (v: string | undefined) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
const residentsOn = env.SPECBOOK_RESIDENTS !== "off" && Boolean(runnerKey);
const ethoKey = env.SPECBOOK_ETHO_KEY;
if (residentsOn && !ethoKey) console.log("SPECBOOK_ETHO_KEY unset: resident sessions are not uploaded to etho");
const residentRuntime = residentsOn
  ? new ResidentRuntime({
      db,
      residentsDir: env.SPECBOOK_RESIDENTS_DIR ?? "/data/specbook/residents",
      logsDir: join(runsDir, "_sessions"),
      routerBaseUrl: env.SPECBOOK_RUNNER_BASE_URL ?? env.OMNIROUTER_URL ?? "http://127.0.0.1:33036",
      routerApiKey: runnerKey!,
      specbookUrl: `http://127.0.0.1:${env.PORT ?? 33049}`,
      skillMd: readFileSync(join(repoRoot, "skills/specbook/SKILL.md"), "utf8"),
      cliEntry: join(repoRoot, "packages/cli/src/main.ts"),
      schedule: {
        debounceMs: num(env.SPECBOOK_RESIDENT_DEBOUNCE_MS),
        maxWakesPerDay: num(env.SPECBOOK_RESIDENT_MAX_WAKES),
        ...(env.SPECBOOK_RESIDENT_DAILY_UTC !== undefined ? { dailyAtUtc: env.SPECBOOK_RESIDENT_DAILY_UTC === "off" ? null : env.SPECBOOK_RESIDENT_DAILY_UTC } : {}),
      },
      timeoutMs: num(env.SPECBOOK_RESIDENT_TIMEOUT_MS),
      maxTurns: num(env.SPECBOOK_RESIDENT_MAX_TURNS),
      concurrency: num(env.SPECBOOK_RESIDENT_CONCURRENCY),
      passEnv: ["PLAYWRIGHT_BROWSERS_PATH"],
      etho: ethoKey
        ? ethoUploader({ bin: env.ETHO_BIN ?? "etho", url: env.ETHO_URL ?? "http://127.0.0.1:33032", key: ethoKey, machine: env.ETHO_MACHINE ?? "devcloud_cpu", path: env.PATH })
        : null,
    })
  : null;
if (residentRuntime) {
  const n = await residentRuntime.recover();
  if (n) console.log(`residents: ${n} interrupted session(s) marked failed`);
  residentRuntime.start();
} else console.log("resident runtime off (SPECBOOK_RESIDENTS=off or no runner key)");

const app = createApp({
  db,
  llm,
  sonar: env.SONAR_KEY ? sonarClient({ baseUrl: env.SONAR_URL ?? "http://127.0.0.1:33026", apiKey: env.SONAR_KEY }) : null,
  webDist: env.SPECBOOK_WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url)),
  runsDir,
  executor,
  releases,
  // Projects come from baton (`baton projects --json`): on start, every 6 h, and POST /api/sync/baton.
  baton: env.SPECBOOK_BATON_SYNC === "off" ? null : batonCli(env.BATON_BIN ?? "baton"),
  batonEveryMs: 6 * 3600_000,
  // Entry assets: the private COS bucket when SPECBOOK_COS_* is set, else files under SPECBOOK_ASSETS_DIR.
  blobs: blobsFromEnv(env, env.SPECBOOK_ASSETS_DIR ?? "/data/specbook/assets"),
  residents: { runtime: residentRuntime, configDir: residentsConfig },
  autoRebuildCap: env.SPECBOOK_AUTO_REBUILD_CAP ? Number(env.SPECBOOK_AUTO_REBUILD_CAP) : undefined,
  security: {
    gatePublicKey: gateKeys.length ? gateKeys : null,
    appHost: env.SPECBOOK_PUBLIC_HOST ?? "specbook.easonsi.site",
    demoOrigin: env.SPECBOOK_DEMO_ORIGIN || null,
  },
  server: { version, commit, startedAt: new Date().toISOString() },
});

const port = Number(env.PORT ?? 33049);
const hostname = env.HOST ?? "127.0.0.1";
const server = serve({ fetch: app.fetch, port, hostname }, (info) => console.log(`specbook listening on http://${hostname}:${info.port}`));

const stop = () => {
  server.close();
  void Promise.all([executor?.shutdown(), releases.idle(), residentRuntime?.shutdown()])
    .then(() => db.end())
    .finally(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

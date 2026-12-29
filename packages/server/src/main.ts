import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { LocalRunner } from "@specbook/runner";
import { createApp } from "./app.ts";
import { BuildExecutor } from "./executor.ts";
import { migrate, openDb, seedAgents } from "./db/index.ts";
import { omniRouterLlm } from "./llm.ts";
import { ReleaseService } from "./release.ts";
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

const app = createApp({
  db,
  llm,
  sonar: env.SONAR_KEY ? sonarClient({ baseUrl: env.SONAR_URL ?? "http://127.0.0.1:33026", apiKey: env.SONAR_KEY }) : null,
  webDist: env.SPECBOOK_WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url)),
  runsDir,
  executor,
  releases,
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
  void Promise.all([executor?.shutdown(), releases.idle()])
    .then(() => db.end())
    .finally(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

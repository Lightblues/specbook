import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { migrate, openDb, seedAgents } from "./db/index.ts";
import { omniRouterLlm } from "./llm.ts";
import { sonarClient } from "./sonar.ts";

const env = process.env;
const db = openDb(env.SPECBOOK_DATABASE_URL);
await migrate(db);
const seeded = await seedAgents(db);
if (seeded) console.log(`seeded ${seeded} agents`);

const app = createApp({
  db,
  llm: env.OMNIROUTER_API_KEY
    ? omniRouterLlm({ baseUrl: env.OMNIROUTER_URL ?? "http://127.0.0.1:33036", apiKey: env.OMNIROUTER_API_KEY })
    : null,
  sonar: env.SONAR_KEY ? sonarClient({ baseUrl: env.SONAR_URL ?? "http://127.0.0.1:33026", apiKey: env.SONAR_KEY }) : null,
  webDist: env.SPECBOOK_WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url)),
  runsDir: env.SPECBOOK_RUNS_DIR ?? "/data/specbook/runs",
});

const port = Number(env.PORT ?? 33049);
const hostname = env.HOST ?? "127.0.0.1";
const server = serve({ fetch: app.fetch, port, hostname }, (info) => console.log(`specbook listening on http://${hostname}:${info.port}`));

const stop = () => {
  server.close();
  void db.end().finally(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { migrate, openDb, type Db } from "../src/db/index.ts";
import type { Llm } from "../src/llm.ts";
import type { Sonar } from "../src/sonar.ts";

/** SPECBOOK_TEST_DATABASE_URL from the env, else ~/.config/specbook/test.env (rendered from secrets dev/specbook.env). */
export function testDatabaseUrl(): string | undefined {
  let url = process.env.SPECBOOK_TEST_DATABASE_URL;
  if (!url) {
    try {
      const env = readFileSync(join(homedir(), ".config/specbook/test.env"), "utf8");
      url = /^SPECBOOK_TEST_DATABASE_URL=["']?([^"'\n]+)["']?$/m.exec(env)?.[1].trim();
    } catch {
      return undefined;
    }
  }
  if (url && !/\/specbook_test(\?|$)/.test(url)) throw new Error("test database URL must point at a *_test database (specbook_test)");
  return url;
}

export async function freshDb(url: string): Promise<Db> {
  const db = openDb(url);
  await db.query("DROP TABLE IF EXISTS entry_assets, ratings, entry_relations, entry_docs, agent_actions, inbox_events, spec_revisions, agent_tokens, runs, feedback, builds, comments, agents, ideas CASCADE");
  await migrate(db);
  return db;
}

export function fakeLlm(reply: (system: string, user: string) => string): Llm & { calls: { model: string; user: string }[] } {
  const calls: { model: string; user: string }[] = [];
  return {
    calls,
    async complete({ model, system, user }) {
      calls.push({ model, user });
      return { text: reply(system, user), model: `cbi/${model}`, tokens: 42 };
    },
  };
}

export function fakeSonar(hits: { title: string; link: string; snippet: string }[]): Sonar {
  return { search: async () => hits };
}

export function client(opts: Parameters<typeof createApp>[0]) {
  const app = createApp(opts);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, json, text };
  };
  return { app, call };
}

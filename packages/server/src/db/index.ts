import { readFileSync } from "node:fs";
import pg from "pg";
import { SEED_AGENTS } from "./seed.ts";

export type Db = pg.Pool;

// `date` columns (entries.added) stay "YYYY-MM-DD" strings: a JS Date at local midnight shifts across time zones.
pg.types.setTypeParser(1082, (v: string) => v);

/** Opens a pool. Throws without a URL: never fall back to a default (production) database. */
export function openDb(url: string | undefined): Db {
  if (!url) throw new Error("database URL is required (SPECBOOK_DATABASE_URL or SPECBOOK_TEST_DATABASE_URL)");
  return new pg.Pool({ connectionString: url, max: 10 });
}

const schemaSql = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");

/** Applies the idempotent schema under an advisory lock so concurrent starts do not race. */
export async function migrate(db: Db): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("SELECT pg_advisory_lock(4904933)");
    await client.query(schemaSql);
  } finally {
    await client.query("SELECT pg_advisory_unlock(4904933)").catch(() => {});
    client.release();
  }
}

/** Inserts the default Agora agents when the agents table is empty. Returns how many were created. */
export async function seedAgents(db: Db): Promise<number> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM agents");
  if (rows[0].n > 0) return 0;
  for (const a of SEED_AGENTS) {
    await db.query(
      `INSERT INTO agents (slug, name, role, system_prompt, model, harness, profile)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (slug) DO NOTHING`,
      [a.slug, a.name, a.role, a.system_prompt, a.model, a.harness, a.profile],
    );
  }
  return SEED_AGENTS.length;
}

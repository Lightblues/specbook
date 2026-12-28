// `npm run migrate`: applies the schema and seeds agents on SPECBOOK_DATABASE_URL.
import { migrate, openDb, seedAgents } from "./index.ts";

const db = openDb(process.env.SPECBOOK_DATABASE_URL);
try {
  await migrate(db);
  const seeded = await seedAgents(db);
  console.log(`migrated; seeded ${seeded} agents`);
} finally {
  await db.end();
}

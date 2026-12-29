#!/usr/bin/env node
// specbook: the CLI resident agents use to act on the platform (architecture.md §1A).
// Reads SPECBOOK_URL (default http://127.0.0.1:33049) and SPECBOOK_AGENT_TOKEN. Every command takes --json.
import { run } from "./cli.ts";

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  fetch: globalThis.fetch,
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
  stdin: async () => {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8");
  },
});

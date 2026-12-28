#!/usr/bin/env node
// Idempotent loader for scripts/seed-ideas/ideas.json (specbook-005).
// Creates an idea when its title (or source_url) is new, else PATCHes it. Never deletes.
// Usage: node scripts/seed-ideas/load.mjs [--base http://127.0.0.1:33049] [--dry-run]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const base = args.includes("--base") ? args[args.indexOf("--base") + 1] : "http://127.0.0.1:33049";
const dry = args.includes("--dry-run");
const here = dirname(fileURLToPath(import.meta.url));
const ideas = JSON.parse(readFileSync(join(here, "ideas.json"), "utf8"));

const SECTIONS = ["来源", "核心想法", "值得保留的机制", "可以做成的 Demo", "开放问题", "关联"];
const bullets = (v) => (Array.isArray(v) ? v.map((x) => `- ${x}`).join("\n") : v);

export function specOf(i) {
  const body = [i.source, i.core, i.keep, i.demo, i.open, i.related].map(bullets);
  return SECTIONS.map((s, k) => `## ${s}\n\n${body[k]}`).join("\n\n") + "\n";
}

function payload(i) {
  return {
    title: i.title,
    summary: i.summary,
    spec_md: specOf(i),
    source_kind: "human",
    ...(i.source_url ? { source_url: i.source_url } : {}),
    tags: i.tags,
  };
}

async function api(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

for (const i of ideas) {
  for (const f of ["title", "summary", "source", "core", "keep", "demo", "open", "related", "tags"])
    if (!i[f] || (Array.isArray(i[f]) && !i[f].length)) throw new Error(`missing ${f} in ${i.title}`);
}

const existing = await api("GET", "/api/ideas?limit=500");
let created = 0, updated = 0, unchanged = 0;
for (const i of ideas) {
  const p = payload(i);
  const hit = existing.find((e) => e.title === i.title || (i.source_url && e.source_url === i.source_url));
  if (!hit) {
    if (!dry) await api("POST", "/api/ideas", { ...p, status: "captured" });
    created++;
    console.log(`create  ${i.title}`);
    continue;
  }
  const same = hit.title === p.title && hit.summary === p.summary && hit.spec_md === p.spec_md &&
    JSON.stringify(hit.tags) === JSON.stringify(p.tags) && (hit.source_url ?? undefined) === p.source_url;
  if (same) { unchanged++; continue; }
  if (!dry) await api("PATCH", `/api/ideas/${hit.slug}`, p);
  updated++;
  console.log(`update  ${hit.slug}`);
}
console.log(`${dry ? "[dry-run] " : ""}created ${created}, updated ${updated}, unchanged ${unchanged}, total in file ${ideas.length}`);

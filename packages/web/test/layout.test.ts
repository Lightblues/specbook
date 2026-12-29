// Guards the long-CJK-title layout fix (specbook-005): a grid item defaults to
// min-width:auto, so an unbreakable or truncated title widened the card past a
// 390px phone, and the detail header let the title column shrink to a sliver.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("entry cards can shrink and wrap long titles", () => {
  const src = read("../src/pages/entries.tsx");
  assert.match(src, /<li key=\{e\.id\} className="min-w-0">/);
  assert.match(src, /grid grid-cols-1 gap-3 sm:grid-cols-\[repeat\(auto-fill,minmax\(300px,1fr\)\)\]/);
  assert.match(src, /<h2 className="line-clamp-2 font-semibold break-words"/);
});

test("entry page keeps the main column shrinkable beside the side column", () => {
  assert.match(read("../src/pages/entry.tsx"), /md:grid-cols-\[minmax\(0,1fr\)_16\.25rem\]/);
});

test("seed ideas are complete and carry all six spec sections", async () => {
  const ideas = JSON.parse(read("../../../scripts/seed-ideas/ideas.json"));
  assert.ok(ideas.length >= 25 && ideas.length <= 40);
  for (const i of ideas) {
    for (const f of ["title", "summary", "source", "core", "keep", "demo", "open", "related", "tags"]) assert.ok(i[f]?.length, `${i.title}: ${f}`);
    assert.ok(!/specbook/i.test(i.title));
    assert.ok(i.tags.every((t: string) => t === t.toLowerCase()));
  }
});

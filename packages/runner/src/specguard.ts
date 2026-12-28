// SPEC.md guard: the builder may add to SPEC.md but never drop or rewrite an acceptance item.
// The run directory keeps the authoritative SPEC.md (QA reads that one), so a weakened workspace
// copy cannot fool QA; the guard makes the attempt itself fail the build instead of passing silently.
import type { SpecGuardResult } from "./types.ts";

const ACCEPTANCE_HEADING = /accept|check|criteria|requirement|definition of done|must[- ]haves?|\bqa\b|verif/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;

export function normalizeItem(s: string): string {
  return s
    .replace(/^\[[ xX]\]\s*/, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.;:,]+$/, "")
    .toLowerCase();
}

/**
 * The acceptance items of a spec: list items under a heading that names acceptance checks,
 * requirements or criteria (sub-headings included). A spec without such a section treats every
 * list item as part of the contract.
 */
export function acceptanceItems(md: string): string[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const inSection: string[] = [];
  const all: string[] = [];
  let sectionLevel: number | null = null;
  let fence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const h = HEADING.exec(line);
    if (h) {
      const level = h[1].length;
      if (sectionLevel !== null && level <= sectionLevel) sectionLevel = null;
      if (sectionLevel === null && ACCEPTANCE_HEADING.test(h[2])) sectionLevel = level;
      continue;
    }
    const m = LIST_ITEM.exec(line);
    if (!m) continue;
    const item = normalizeItem(m[1]);
    if (!item) continue;
    all.push(item);
    if (sectionLevel !== null) inSection.push(item);
  }
  return [...new Set(inSection.length ? inSection : all)];
}

function tokens(s: string): Set<string> {
  return new Set(s.split(/[^a-z0-9]+/).filter((t) => t.length > 1));
}

function jaccard(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size && !y.size) return 1;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter++;
  return inter / (x.size + y.size - inter);
}

/**
 * Compares the workspace SPEC.md after the run (`final`) with the contract the build was given.
 * An item that disappeared is `removed`; one that was rewritten (a similar item took its place) is
 * `weakened`. Both fail. For a rebuild, `parent` is the parent build's SPEC.md: items a human removed
 * from the idea's spec since then are listed in `dropped_by_idea_edit` (visible, not a failure).
 */
export function checkSpecGuard(input: { contract: string; final: string | null; parent?: string | null }): SpecGuardResult {
  const contract = acceptanceItems(input.contract);
  const parent = input.parent != null ? acceptanceItems(input.parent) : [];
  const res: SpecGuardResult = {
    pass: true,
    contract_items: contract.length,
    final_items: 0,
    removed: [],
    weakened: [],
    added: [],
    dropped_by_idea_edit: parent.filter((p) => !contract.includes(p)),
    failures: [],
  };
  if (input.final === null) {
    res.pass = false;
    res.failures.push("SPEC.md guard: the workspace SPEC.md was deleted");
    return res;
  }
  const final = acceptanceItems(input.final);
  res.final_items = final.length;
  const finalSet = new Set(final);
  const contractSet = new Set(contract);
  const fresh = final.filter((f) => !contractSet.has(f));
  const used = new Set<string>();
  for (const c of contract) {
    if (finalSet.has(c)) continue;
    let best: string | null = null;
    let score = 0;
    for (const f of fresh) {
      if (used.has(f)) continue;
      const s = jaccard(c, f);
      if (s > score) {
        score = s;
        best = f;
      }
    }
    if (best && score >= 0.4) {
      used.add(best);
      res.weakened.push({ before: c, after: best });
    } else res.removed.push(c);
  }
  res.added = fresh.filter((f) => !used.has(f));
  for (const r of res.removed) res.failures.push(`SPEC.md guard: acceptance item removed: "${r}"`);
  for (const w of res.weakened) res.failures.push(`SPEC.md guard: acceptance item changed: "${w.before}" -> "${w.after}"`);
  res.pass = res.failures.length === 0;
  return res;
}

/** One line of a line diff: kept, added or removed. */
export interface DiffLine {
  op: "=" | "+" | "-";
  text: string;
}

/** Line diff of two texts (LCS over lines; specs are short, so O(n·m) is fine up to a cap). */
export function diffLines(before: string, after: string, maxCells = 4_000_000): DiffLine[] {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  // Trim the common head and tail so the table only covers the changed middle.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const out: DiffLine[] = a.slice(0, head).map((text) => ({ op: "=", text }));
  if (x.length * y.length > maxCells) {
    out.push(...x.map((text) => ({ op: "-" as const, text })), ...y.map((text) => ({ op: "+" as const, text })));
  } else {
    const n = x.length;
    const m = y.length;
    const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) {
        out.push({ op: "=", text: x[i] });
        i++;
        j++;
      } else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) out.push({ op: "-", text: x[i++] });
      else out.push({ op: "+", text: y[j++] });
    }
  }
  out.push(...a.slice(a.length - tail).map((text) => ({ op: "=" as const, text })));
  return out;
}

/** Counts of added and removed lines. */
export function diffStat(lines: DiffLine[]) {
  return { added: lines.filter((l) => l.op === "+").length, removed: lines.filter((l) => l.op === "-").length };
}

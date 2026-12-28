import type { HarnessAdapter, HarnessUsage } from "../types.ts";

/** Claude Code headless: `claude -p ... --output-format stream-json --verbose`. */
export const claudeAdapter: HarnessAdapter = {
  name: "claude",
  binary: "claude",
  args({ prompt, model, maxTurns }) {
    return [
      "-p",
      prompt,
      "--model",
      model,
      "--dangerously-skip-permissions",
      "--max-turns",
      String(maxTurns),
      "--output-format",
      "stream-json",
      "--verbose",
    ];
  },
  parseLine(line: string, u: HarnessUsage) {
    const j = parse(line);
    if (!j) return;
    if (typeof j.session_id === "string" && !u.sessionId) u.sessionId = j.session_id;
    if (j.type === "result") {
      if (typeof j.num_turns === "number") u.turns = j.num_turns;
      if (typeof j.total_cost_usd === "number") u.costUsd = j.total_cost_usd;
      const usage = j.usage as Record<string, unknown> | undefined;
      if (usage) {
        const n = (k: string) => (typeof usage[k] === "number" ? (usage[k] as number) : 0);
        u.tokens = n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens") + n("output_tokens");
      }
      u.isError = j.is_error === true || (typeof j.subtype === "string" && j.subtype !== "success");
      if (typeof j.result === "string") u.resultText = j.result.slice(0, 2000);
      else if (typeof j.subtype === "string") u.resultText = j.subtype;
    }
  },
};

function parse(line: string): Record<string, unknown> | null {
  const s = line.trim();
  if (!s.startsWith("{")) return null;
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return null;
  }
}

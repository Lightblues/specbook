import type { HarnessAdapter, HarnessUsage } from "../types.ts";

/** Codex headless: `codex exec --json`. Routing comes from the isolated CODEX_HOME config.toml. */
export const codexAdapter: HarnessAdapter = {
  name: "codex",
  binary: "codex",
  args({ prompt, model, workspaceDir }) {
    // codex exec has no turn cap flag; the runner's hard timeout bounds it.
    return ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "-m", model, "-C", workspaceDir, prompt];
  },
  parseLine(line: string, u: HarnessUsage) {
    const s = line.trim();
    if (!s.startsWith("{")) return;
    let j: Record<string, any>;
    try {
      j = JSON.parse(s);
    } catch {
      return;
    }
    if (j.type === "thread.started" && typeof j.thread_id === "string") u.sessionId = j.thread_id;
    if (j.type === "turn.completed") {
      u.turns = (u.turns ?? 0) + 1;
      const usage = j.usage ?? {};
      const add = (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0);
      u.tokens = (u.tokens ?? 0) + add;
      // A completed turn supersedes transient stream errors ("Reconnecting... n/5") logged before it.
      u.isError = false;
    }
    // `error` events also report retried stream disconnects ("Reconnecting... 1/5"); those are not failures.
    if (j.type === "turn.failed" || (j.type === "error" && !/^Reconnecting\b/.test(String(j.message ?? "")))) {
      u.isError = true;
      u.resultText = String(j.error?.message ?? j.message ?? "codex error").slice(0, 2000);
    }
    if (j.type === "item.completed" && j.item?.type === "agent_message" && typeof j.item.text === "string")
      u.resultText = j.item.text.slice(0, 2000);
  },
};

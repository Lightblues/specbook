import type { HarnessAdapter } from "../types.ts";
import { claudeAdapter } from "./claude.ts";
import { codexAdapter } from "./codex.ts";

/** Harness registry. Add `antigravity` / `grok` here with their own adapter. */
export const ADAPTERS: Record<string, HarnessAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
};

export function adapterFor(harness: string): HarnessAdapter {
  const a = ADAPTERS[harness];
  if (!a) throw new Error(`no runner adapter for harness "${harness}" (supported: ${Object.keys(ADAPTERS).join(", ")})`);
  return a;
}

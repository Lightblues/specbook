// Clean child environment for a harness run. Built from an explicit allowlist: nothing from the
// host environment leaks in except PATH / locale / TZ (kiln escalation #1: inherited cloud keys).
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessName, RunnerProfile } from "./types.ts";

export interface CleanEnvInput {
  profile: RunnerProfile;
  isolatedHome: string;
  harness: HarnessName;
  model: string;
  /** OmniRoute (or etho-tap in front of it) base URL, without /v1. */
  routerBaseUrl: string;
  routerApiKey: string;
  buildId: string;
  /** Host env to take PATH / LANG / TZ from (defaults to process.env). Only those keys are read. */
  hostEnv?: NodeJS.ProcessEnv;
}

/** Host keys that may pass through unchanged. Everything else is dropped. */
export const HOST_ALLOWLIST = ["PATH", "LANG", "LC_ALL", "TZ"] as const;

/** Every Claude Code model alias; pinned together so subagents and fallbacks use the same model. */
export const CLAUDE_MODEL_ALIASES = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
] as const;

export function buildCleanEnv(input: CleanEnvInput): Record<string, string> {
  if (!input.routerApiKey) throw new Error("router API key is required for a harness run");
  const host = input.hostEnv ?? process.env;
  const env: Record<string, string> = {};
  for (const k of HOST_ALLOWLIST) if (host[k]) env[k] = host[k]!;
  env.PATH ??= "/usr/local/bin:/usr/bin:/bin";
  env.LANG ??= "C.UTF-8";
  env.TZ ??= "UTC";

  const home = input.isolatedHome;
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local/share"),
    TMPDIR: join(home, "tmp"),
    CI: "1",
    NO_COLOR: "1",
    DISABLE_AUTOUPDATER: "1",
    PLAYWRIGHT_CLI_SESSION: `sb-${input.buildId}`,
    SPECBOOK_BUILD_ID: input.buildId,
    SPECBOOK_PROFILE: input.profile,
  });

  const base = input.routerBaseUrl.replace(/\/+$/, "");
  if (input.harness === "claude") {
    for (const k of CLAUDE_MODEL_ALIASES) env[k] = input.model;
    Object.assign(env, {
      ANTHROPIC_BASE_URL: base,
      ANTHROPIC_AUTH_TOKEN: input.routerApiKey,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      // Claude Code refuses --dangerously-skip-permissions as root unless it is told it is sandboxed;
      // the run is confined to its own workspace and HOME.
      IS_SANDBOX: "1",
    });
  } else if (input.harness === "codex") {
    Object.assign(env, {
      CODEX_HOME: join(home, ".codex"),
      SPECBOOK_ROUTER_KEY: input.routerApiKey,
    });
  }
  return env;
}

/** Writes the minimal harness config that routing needs (no rules, skills, MCP or plugins). */
export function writeRoutingConfig(input: { harness: HarnessName; isolatedHome: string; routerBaseUrl: string; model: string }) {
  const home = input.isolatedHome;
  mkdirSync(join(home, "tmp"), { recursive: true });
  if (input.harness === "codex") {
    const dir = join(home, ".codex");
    mkdirSync(dir, { recursive: true });
    const base = input.routerBaseUrl.replace(/\/+$/, "");
    writeFileSync(
      join(dir, "config.toml"),
      [
        `model = ${JSON.stringify(input.model)}`,
        `model_provider = "specbook"`,
        ``,
        `[model_providers.specbook]`,
        `name = "specbook-router"`,
        `base_url = ${JSON.stringify(`${base}/v1`)}`,
        `env_key = "SPECBOOK_ROUTER_KEY"`,
        `wire_api = "responses"`,
        ``,
      ].join("\n"),
    );
  }
}

/**
 * Prepares the isolated HOME. `vanilla`: empty except routing config. `configured`: the template
 * directory (rules, skills, compaction settings) is copied in; a configured run without a template
 * fails loudly instead of silently running vanilla.
 */
export function prepareHome(input: {
  profile: RunnerProfile;
  harness: HarnessName;
  isolatedHome: string;
  routerBaseUrl: string;
  model: string;
  configuredTemplate?: string;
}) {
  mkdirSync(input.isolatedHome, { recursive: true });
  if (input.profile === "configured") {
    const t = input.configuredTemplate;
    if (!t || !existsSync(t)) throw new Error(`configured profile needs a template HOME (SPECBOOK_CONFIGURED_HOME); got ${t ?? "none"}`);
    cpSync(t, input.isolatedHome, { recursive: true });
  }
  writeRoutingConfig(input);
}

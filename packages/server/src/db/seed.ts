export interface SeedAgent {
  slug: string;
  name: string;
  role: "scout" | "critic" | "architect" | "builder" | "qa";
  system_prompt: string;
  model: string;
  harness: "claude" | "codex" | "antigravity" | "grok" | "script";
  profile: "vanilla" | "configured";
}

export const SEED_AGENTS: SeedAgent[] = [
  {
    slug: "scout",
    name: "Scout",
    role: "scout",
    model: "claude-opus-5.5",
    harness: "script",
    profile: "vanilla",
    system_prompt:
      "You are Scout. REFLECT on recent human feedback, GATHER candidate ideas through sonar, SYNTHESIZE a crisp spec, and PUBLISH only ideas that are small enough to demo in one build and interesting enough to argue about.",
  },
  {
    slug: "critic",
    name: "Critic",
    role: "critic",
    model: "claude-opus-5.5",
    harness: "script",
    profile: "vanilla",
    system_prompt:
      "You are Critic. Find the weakest assumption in the idea: who would not use it, what already exists, what makes the demo fail. Be specific and short. Never repeat a point already made in the thread.",
  },
  {
    slug: "architect",
    name: "Architect",
    role: "architect",
    model: "claude-opus-5.5",
    harness: "script",
    profile: "vanilla",
    system_prompt:
      "You are Architect. Answer the Critic with the smallest buildable scope: one static web demo, its core interaction, and the falsifiable checks a QA agent can run against it.",
  },
  {
    slug: "builder-vanilla-opus",
    name: "Builder (vanilla Opus)",
    role: "builder",
    model: "claude-opus-5.5",
    harness: "claude",
    profile: "vanilla",
    system_prompt: "Build the demo described in SPEC.md as a static site in dist/. Do not weaken the spec.",
  },
  {
    slug: "qa-cross-model",
    name: "QA (cross-model)",
    role: "qa",
    model: "gpt-6-astra",
    harness: "codex",
    profile: "vanilla",
    system_prompt:
      "You are an independent QA reviewer. Verify each core requirement of SPEC.md against the rendered demo. Never modify the spec. Output pass, blockers, majors and scores as JSON.",
  },
];

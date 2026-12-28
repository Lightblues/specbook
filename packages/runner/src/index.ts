// M2 (specbook-002) wires the LocalRunner here; see .ea/docs/architecture.md section 3.
export type RunnerProfile = "vanilla" | "configured";

export interface RunnerBackend {
  readonly name: string;
}

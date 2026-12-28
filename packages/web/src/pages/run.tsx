import { Link, useParams } from "react-router";
import { ErrorNote, EthoLink, Pill, RunStatus } from "../components.tsx";
import type { Run } from "../lib/api.ts";
import { useTrail } from "../lib/chrome.tsx";
import { absTime, cost, duration, shortId } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";

/** One agent run (`/runs/:id`). */
export function RunPage() {
  const { id = "" } = useParams();
  const q = useApi<Run & { build_id: string | null; agent_name: string | null; exit_code: number | null; finished_at: string | null }>(`/api/runs/${encodeURIComponent(id)}`);
  const r = q.data;
  useTitle(r ? `${r.kind} ${shortId(id)}` : `Run ${shortId(id)}`, r?.idea_title, "Runs");
  useTrail([
    { label: "Runs", to: "/runs" },
    { label: shortId(id), mono: true, title: id },
  ]);
  if (q.error) return <ErrorNote error={q.error} />;
  if (!r) return <p className="muted">Loading…</p>;
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold capitalize tracking-tight">{r.kind} run</h1>
        <RunStatus status={r.status} />
      </header>
      {r.summary && <p className="card whitespace-pre-wrap break-words p-4 text-sm">{r.summary}</p>}
      <section className="card p-4">
        <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
          <dt className="muted">Run id</dt>
          <dd className="mono break-all">{r.id}</dd>
          <dt className="muted">Agent</dt>
          <dd>{r.agent_slug ? <Link className="text-indigo-600 underline dark:text-indigo-400" to={`/agents/${r.agent_slug}`}>{r.agent_name ?? r.agent_slug}</Link> : "—"}</dd>
          <dt className="muted">Idea</dt>
          <dd>{r.idea_slug ? <Link className="text-indigo-600 underline dark:text-indigo-400" to={`/ideas/${r.idea_slug}`}>{r.idea_title}</Link> : "—"}</dd>
          {r.build_id && r.idea_slug && (
            <>
              <dt className="muted">Build</dt>
              <dd>
                <Link className="mono text-indigo-600 underline dark:text-indigo-400" to={`/ideas/${r.idea_slug}/builds/${r.build_id}`} title={r.build_id}>
                  {shortId(r.build_id)}
                </Link>
              </dd>
            </>
          )}
          <dt className="muted">Model</dt>
          <dd>{r.model ?? "—"}</dd>
          <dt className="muted">Harness</dt>
          <dd>{r.harness ? <><Pill>{r.harness}</Pill> {r.profile && <Pill>{r.profile}</Pill>}</> : "—"}</dd>
          <dt className="muted">Trace</dt>
          <dd><EthoLink id={r.etho_session_id} /></dd>
          <dt className="muted">Tokens · Cost</dt>
          <dd className="mono">{r.tokens ?? "—"} · {cost(r.cost_usd)}</dd>
          <dt className="muted">Duration</dt>
          <dd className="mono">{duration(r.duration_ms)}</dd>
          <dt className="muted">Started</dt>
          <dd className="mono">{absTime(r.started_at)}</dd>
          <dt className="muted">Finished</dt>
          <dd className="mono">{r.finished_at ? absTime(r.finished_at) : "—"}</dd>
        </dl>
      </section>
    </div>
  );
}

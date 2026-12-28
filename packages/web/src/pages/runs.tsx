import { Link } from "react-router";
import { ErrorNote, EthoLink, Pill, QaBadge, RunStatus } from "../components.tsx";
import { type Build, type Run } from "../lib/api.ts";
import { absTime, cost, duration, shortId, timeAgo } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";

const th = "px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400";
const td = "px-3 py-2 align-top whitespace-nowrap";

export function RunsPage() {
  const builds = useApi<Build[]>("/api/builds?limit=100");
  const runs = useApi<Run[]>("/api/runs?limit=200");

  useTitle("Runs");

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold tracking-tight">Runs &amp; Audit</h1>

      <section className="space-y-2">
        <h2 className="font-semibold">Builds</h2>
        <ErrorNote error={builds.error} />
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-zinc-200 dark:border-zinc-800">
              <tr>
                <th className={th}>Status</th>
                <th className={th}>Idea</th>
                <th className={th}>Model</th>
                <th className={th}>Harness</th>
                <th className={th}>Profile</th>
                <th className={th}>QA</th>
                <th className={th}>Turns</th>
                <th className={th}>Duration</th>
                <th className={th}>Cost</th>
                <th className={th}>Trace</th>
                <th className={th}>Demo</th>
                <th className={th}>Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {builds.data?.length === 0 && (
                <tr>
                  <td className={`${td} muted`} colSpan={12}>
                    No builds yet.
                  </td>
                </tr>
              )}
              {builds.data?.map((b) => (
                <tr key={b.id}>
                  <td className={td}>
                    <Link to={`/ideas/${b.idea_slug}/builds/${b.id}`} className="inline-flex items-center gap-2 hover:underline" title={b.id}>
                      <RunStatus status={b.status} />
                      <span className="mono muted text-xs">{shortId(b.id)}</span>
                    </Link>
                  </td>
                  <td className={td}>
                    <Link className="hover:underline" to={`/ideas/${b.idea_slug}`}>
                      {b.idea_title}
                    </Link>
                  </td>
                  <td className={td}>{b.model}</td>
                  <td className={td}>{b.harness}</td>
                  <td className={td}>
                    <Pill>{b.profile}</Pill>
                  </td>
                  <td className={td}>
                    <QaBadge pass={b.qa_pass} />
                  </td>
                  <td className={td}>{b.turns ?? "—"}</td>
                  <td className={td}>{duration(b.duration_ms)}</td>
                  <td className={td}>{cost(b.cost_usd)}</td>
                  <td className={td}>
                    <EthoLink id={b.etho_session_id} />
                  </td>
                  <td className={td}>
                    {b.preview_url && b.status === "live" ? (
                      <a className="text-indigo-600 underline dark:text-indigo-400" href={b.preview_url} target="_blank" rel="noreferrer">
                        Open ↗
                      </a>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className={`${td} muted`} title={absTime(b.created_at)}>{timeAgo(b.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">Agent Runs</h2>
        <ErrorNote error={runs.error} />
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-zinc-200 dark:border-zinc-800">
              <tr>
                <th className={th}>Status</th>
                <th className={th}>Kind</th>
                <th className={th}>Agent</th>
                <th className={th}>Idea</th>
                <th className={th}>Model</th>
                <th className={th}>Harness</th>
                <th className={th}>Profile</th>
                <th className={th}>Tokens</th>
                <th className={th}>Duration</th>
                <th className={th}>Cost</th>
                <th className={th}>Trace</th>
                <th className={th}>Started</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {runs.data?.length === 0 && (
                <tr>
                  <td className={`${td} muted`} colSpan={12}>
                    No runs yet.
                  </td>
                </tr>
              )}
              {runs.data?.map((r) => (
                <tr key={r.id} title={r.summary ?? undefined}>
                  <td className={td}>
                    <Link to={`/runs/${r.id}`} className="inline-flex items-center gap-2 hover:underline" title={r.id}>
                      <RunStatus status={r.status} />
                      <span className="mono muted text-xs">{shortId(r.id)}</span>
                    </Link>
                  </td>
                  <td className={`${td} capitalize`}>{r.kind}</td>
                  <td className={td}>{r.agent_slug ?? "—"}</td>
                  <td className={td}>
                    {r.idea_slug ? (
                      <Link className="hover:underline" to={`/ideas/${r.idea_slug}`}>
                        {r.idea_title}
                      </Link>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className={td}>{r.model ?? "—"}</td>
                  <td className={td}>{r.harness ?? "—"}</td>
                  <td className={td}>{r.profile ? <Pill>{r.profile}</Pill> : "—"}</td>
                  <td className={td}>{r.tokens ?? "—"}</td>
                  <td className={td}>{duration(r.duration_ms)}</td>
                  <td className={td}>{cost(r.cost_usd)}</td>
                  <td className={td}>
                    <EthoLink id={r.etho_session_id} />
                  </td>
                  <td className={`${td} muted`} title={absTime(r.started_at)}>{timeAgo(r.started_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

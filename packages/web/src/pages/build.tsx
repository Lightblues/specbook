import { Link, useParams } from "react-router";
import { ErrorNote, EthoLink, Pill, QaBadge, RunStatus } from "../components.tsx";
import { ACTIVE_BUILD, type Build } from "../lib/api.ts";
import { usePageActions, useTrail } from "../lib/chrome.tsx";
import { absTime, cost, duration, shortId, timeAgo } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";
import { QaDetails, ReviewBadge } from "./qa.tsx";

const TRIGGER: Record<string, string> = { manual: "Build", rebuild: "Rebuild", comment: "/rebuild comment", agent: "agent change request", release: "Release" };

/** One build: its QA report, lineage, audit metadata and demo link. `/ideas/:slug/builds/:id` (and `/builds/:id`). */
export function BuildPage() {
  const { id = "" } = useParams();
  const q = useApi<Build>(`/api/builds/${encodeURIComponent(id)}`);
  const b = q.data;
  const siblings = useApi<Build[]>(b?.idea_slug ? `/api/builds?idea=${encodeURIComponent(b.idea_slug)}&limit=200` : null);

  useTitle(`Build ${shortId(id)}`, b?.idea_title);
  useTrail([
    { label: "Ideas", to: "/" },
    ...(b ? [{ label: b.idea_title ?? b.idea_slug ?? "Idea", to: `/ideas/${b.idea_slug}` }] : []),
    { label: shortId(id), mono: true, title: id },
  ]);
  usePageActions(b?.preview_url ? [{ label: "Open demo", onSelect: () => window.open(b.preview_url!, "_blank", "noopener") }] : [], [b?.preview_url]);

  if (q.error) return <ErrorNote error={q.error} />;
  if (!b) return <p className="muted">Loading…</p>;
  const report = b.qa_report_json;
  const children = (siblings.data ?? []).filter((x) => x.parent_build_id === b.id);
  const running = ACTIVE_BUILD.includes(b.status);

  return (
    <div className="space-y-4">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight">
            Build <span className="mono">{shortId(b.id)}</span>
          </h1>
          <RunStatus status={b.status} />
          <QaBadge pass={b.qa_pass} />
          {report?.review && <ReviewBadge review={report.review} />}
        </div>
        <p className="muted">
          {TRIGGER[b.trigger ?? "manual"] ?? "Build"} of{" "}
          <Link className="text-indigo-600 underline dark:text-indigo-400" to={`/ideas/${b.idea_slug}`}>
            {b.idea_title}
          </Link>{" "}
          · <span title={absTime(b.created_at)}>{timeAgo(b.created_at)}</span>
        </p>
        <div className="flex flex-wrap gap-2">
          {b.preview_url && !running && (
            <a className={`btn ${b.status === "live" ? "btn-primary" : ""}`} href={b.preview_url} target="_blank" rel="noreferrer">
              {b.status === "live" ? "Open Demo ↗" : "Open Failed Demo ↗"}
            </a>
          )}
        </div>
      </header>

      <section className="card p-4">
        <h2 className="mb-2 font-semibold">Audit</h2>
        <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
          <dt className="muted">Build id</dt>
          <dd className="mono break-all">{b.id}</dd>
          <dt className="muted">Model</dt>
          <dd>{b.model}</dd>
          <dt className="muted">Harness</dt>
          <dd>
            <Pill>{b.harness}</Pill> <Pill>{b.profile}</Pill>
          </dd>
          <dt className="muted">Commit</dt>
          <dd className="mono">{b.git_commit ? <span title={b.git_commit}>{b.git_commit.slice(0, 10)}</span> : "—"}</dd>
          <dt className="muted">Trace</dt>
          <dd>
            <EthoLink id={b.etho_session_id} />
          </dd>
          <dt className="muted">Turns · Tokens</dt>
          <dd className="mono">
            {b.turns ?? "—"} · {b.tokens ?? "—"}
          </dd>
          <dt className="muted">Duration · Cost</dt>
          <dd className="mono">
            {duration(b.duration_ms)} · {cost(b.cost_usd)}
          </dd>
          <dt className="muted">Created</dt>
          <dd className="mono">{absTime(b.created_at)}</dd>
          <dt className="muted">Finished</dt>
          <dd className="mono">{b.finished_at ? absTime(b.finished_at) : "—"}</dd>
        </dl>
      </section>

      {(b.parent_build_id || children.length > 0 || b.rebuild_instructions) && (
        <section className="card p-4 text-sm">
          <h2 className="mb-2 font-semibold">Lineage</h2>
          {b.parent_build_id && (
            <p>
              Rebuild of{" "}
              <Link className="mono text-indigo-600 underline dark:text-indigo-400" to={`/ideas/${b.idea_slug}/builds/${b.parent_build_id}`} title={b.parent_build_id}>
                {shortId(b.parent_build_id)}
              </Link>
            </p>
          )}
          {b.rebuild_instructions && <p className="muted mt-1 break-words italic">“{b.rebuild_instructions}”</p>}
          {children.length > 0 && (
            <p className="mt-1">
              Rebuilt as{" "}
              {children.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && ", "}
                  <Link className="mono text-indigo-600 underline dark:text-indigo-400" to={`/ideas/${b.idea_slug}/builds/${c.id}`} title={c.id}>
                    {shortId(c.id)}
                  </Link>{" "}
                  <RunStatus status={c.status} />
                </span>
              ))}
            </p>
          )}
        </section>
      )}

      <section className="card p-4">
        <h2 className="mb-1 font-semibold">QA Report</h2>
        {report ? <QaDetails base={`/demos/${b.idea_slug}/${b.id}/__qa/`} report={report} /> : <p className="muted text-sm">No QA report yet.</p>}
      </section>
    </div>
  );
}

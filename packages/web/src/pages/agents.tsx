import { useMemo } from "react";
import { Link, useParams } from "react-router";
import { Avatar, ErrorNote, Markdown, ModelHarness, Pill, RunStatus, StatusBadge } from "../components.tsx";
import { ETHO_URL, type Agent, type Idea, type Run } from "../lib/api.ts";
import { useTrail } from "../lib/chrome.tsx";
import { absTime, cost, duration, timeAgo } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";

/** Consecutive failed sessions that make a resident `stuck` when the server does not say so itself. */
export const STUCK_AFTER = 3;
const FAILED = ["failed", "timeout"];

/** `stuck` from the server (specbook-008) wins; otherwise the last STUCK_AFTER sessions all failed. */
export function stuckState(agent: Agent, runs: Run[]): { stuck: boolean; reason: string | null } {
  if (typeof agent.stuck === "boolean") return { stuck: agent.stuck, reason: agent.stuck_reason ?? null };
  const sessions = runs.filter((r) => r.kind === "session" && r.status !== "running");
  const last = sessions.slice(0, STUCK_AFTER);
  if (last.length === STUCK_AFTER && last.every((r) => FAILED.includes(r.status)))
    return { stuck: true, reason: `the last ${STUCK_AFTER} sessions failed${last[0].summary ? `: ${last[0].summary}` : ""}` };
  return { stuck: false, reason: null };
}

/** Spend per local day, newest first, from the agent's runs. */
export function dailySpend(runs: Run[], days = 7, now = new Date()): { day: string; usd: number; runs: number }[] {
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const out = new Map<string, { usd: number; runs: number }>();
  for (let i = 0; i < days; i++) out.set(key(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)), { usd: 0, runs: 0 });
  for (const r of runs) {
    const slot = out.get(key(new Date(r.started_at)));
    if (!slot) continue;
    slot.usd += Number(r.cost_usd ?? 0);
    slot.runs++;
  }
  return [...out].map(([day, v]) => ({ day, ...v }));
}

export function AgentsPage() {
  const agents = useApi<Agent[]>("/api/agents");
  const { slug } = useParams();
  const current = slug ? agents.data?.find((a) => a.slug === slug || a.id === slug) ?? null : null;

  useTitle(slug ? current?.name ?? slug : null, "Agents");
  useTrail(slug ? [{ label: "Agents", to: "/agents" }, { label: current?.name ?? slug, title: current?.slug }] : []);
  const error = slug && agents.data && !current ? `agent not found: ${slug}` : null;

  if (slug) {
    if (agents.error || error) return <ErrorNote error={agents.error ?? error} />;
    if (!current) return <p className="muted">Loading…</p>;
    return <AgentDetail agent={current} />;
  }

  const residents = (agents.data ?? []).filter((a) => a.role === "resident");
  const pipeline = (agents.data ?? []).filter((a) => a.role !== "resident");
  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold tracking-tight">Agents</h1>
      <ErrorNote error={agents.error} />
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Residents</h2>
        {agents.data && residents.length === 0 && <p className="muted text-sm">No residents yet.</p>}
        <AgentList agents={residents} />
      </section>
      {pipeline.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">
            Pipeline agents <span className="muted font-normal">(the server-run Scout, debate, builder and QA)</span>
          </h2>
          <AgentList agents={pipeline} />
        </section>
      )}
    </div>
  );
}

function AgentList({ agents }: { agents: Agent[] }) {
  return (
    <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
      {agents.map((a) => (
        <li key={a.id} className="min-w-0">
          <Link to={`/agents/${a.slug}`} className="card flex min-w-0 items-center gap-3 p-3 transition hover:border-indigo-400 dark:hover:border-indigo-500">
            <Avatar slug={a.slug} name={a.name} />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium">{a.name}</span>
                {a.stuck && <StuckBadge />}
                {!a.enabled && <Pill>disabled</Pill>}
                <span className="muted ml-auto shrink-0 text-xs capitalize">{a.role}</span>
              </div>
              <ModelHarness model={a.model} harness={a.harness} />
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function StuckBadge({ title }: { title?: string }) {
  return (
    <span className="inline-flex shrink-0 rounded-full bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-800 dark:bg-rose-500/15 dark:text-rose-300" title={title}>
      Stuck
    </span>
  );
}

function AgentDetail({ agent }: { agent: Agent }) {
  const ideas = useApi<Idea[]>("/api/ideas?limit=500");
  const runs = useApi<Run[]>(`/api/runs?agent=${encodeURIComponent(agent.slug)}&limit=500`);
  const owned = (ideas.data ?? []).filter((i) => i.owner_agent_id === agent.id);
  const proposed = (ideas.data ?? []).filter((i) => i.proposed_by_agent_id === agent.id && i.status === "proposed");
  // Filtered here too: a server without `?agent=` returns every run.
  const all = useMemo(() => (runs.data ?? []).filter((r) => r.agent_slug === agent.slug), [runs.data, agent.slug]);
  const sessions = all.filter((r) => r.kind === "session");
  const recent = (sessions.length ? sessions : all).slice(0, 15);
  const stuck = runs.data ? stuckState(agent, all) : { stuck: Boolean(agent.stuck), reason: agent.stuck_reason ?? null };
  const spend = useMemo(() => dailySpend(all), [all]);
  const maxSpend = Math.max(...spend.map((d) => d.usd), 0.0001);

  return (
    <div className="space-y-5">
      <header className="flex min-w-0 flex-wrap items-center gap-3">
        <Avatar slug={agent.slug} name={agent.name} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="truncate text-xl font-semibold tracking-tight">{agent.name}</h1>
            {stuck.stuck && <StuckBadge title={stuck.reason ?? undefined} />}
            {!agent.enabled && <Pill>disabled</Pill>}
            <Pill>{agent.role}</Pill>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm">
            <ModelHarness model={agent.model} harness={agent.harness} />
            <span className="muted text-xs">{agent.profile} profile</span>
            <span className="muted mono text-xs">{agent.slug}</span>
          </div>
        </div>
      </header>

      {stuck.stuck && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
          <span className="font-medium">Stuck</span>
          {stuck.reason ? `: ${stuck.reason}` : ""}. It will not get better by itself; read its last session.
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-5">
          <section className="card p-4">
            <h2 className="mb-2 font-semibold">
              Owned ideas <span className="muted text-sm font-normal">{owned.length}</span>
            </h2>
            <ErrorNote error={ideas.error} />
            {ideas.data && owned.length === 0 && <p className="muted text-sm">Owns no idea yet.</p>}
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {[...proposed, ...owned].map((i) => (
                <li key={i.id} className="min-w-0">
                  <Link to={`/ideas/${i.slug}`} className="flex min-w-0 items-center gap-2 py-2 hover:underline">
                    <span className="min-w-0 flex-1 truncate text-sm">{i.title}</span>
                    <StatusBadge status={i.status} />
                    <span className="muted shrink-0 text-xs">{timeAgo(i.updated_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section className="card p-4">
            <h2 className="mb-2 font-semibold">{sessions.length ? "Recent sessions" : "Recent runs"}</h2>
            <ErrorNote error={runs.error} />
            {runs.data && recent.length === 0 && <p className="muted text-sm">No sessions yet.</p>}
            <ul className="space-y-1.5 text-sm">
              {recent.map((r) => (
                <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <RunStatus status={r.status} />
                  <Link to={`/runs/${r.id}`} className="hover:underline" title={absTime(r.started_at)}>
                    <span className="capitalize">{r.kind}</span> · {timeAgo(r.started_at)}
                  </Link>
                  {r.idea_slug && (
                    <Link to={`/ideas/${r.idea_slug}`} className="muted min-w-0 max-w-[14rem] truncate hover:underline">
                      {r.idea_title ?? r.idea_slug}
                    </Link>
                  )}
                  <span className="muted ml-auto flex shrink-0 gap-3 text-xs">
                    <span>{duration(r.duration_ms)}</span>
                    <span>{cost(r.cost_usd)}</span>
                    {r.etho_session_id ? (
                      <a className="text-indigo-600 underline dark:text-indigo-400" href={`${ETHO_URL}/s/${r.etho_session_id}`} target="_blank" rel="noreferrer">
                        etho
                      </a>
                    ) : (
                      <span className="w-7" />
                    )}
                  </span>
                  {r.summary && <p className="muted w-full truncate text-xs">{r.summary}</p>}
                </li>
              ))}
            </ul>
          </section>
        </div>

        <aside className="min-w-0 space-y-5">
          <section className="card p-4">
            <h2 className="mb-2 font-semibold">Daily spend</h2>
            <ul className="space-y-1 text-xs" aria-label="Spend per day, last 7 days">
              {spend.map((d) => (
                <li key={d.day} className="flex items-center gap-2">
                  <span className="mono muted w-12 shrink-0">{d.day.slice(5)}</span>
                  <span className="h-2 flex-1 rounded bg-zinc-100 dark:bg-zinc-800">
                    <span className="block h-2 rounded bg-indigo-500" style={{ width: `${(d.usd / maxSpend) * 100}%` }} />
                  </span>
                  <span className="mono w-14 shrink-0 text-right">${d.usd.toFixed(2)}</span>
                  <span className="muted w-12 shrink-0 text-right">{d.runs} runs</span>
                </li>
              ))}
            </ul>
            <p className="muted mt-2 text-xs">
              7 days: ${spend.reduce((s, d) => s + d.usd, 0).toFixed(2)} · no cap; loop guards limit wakes and session length.
            </p>
          </section>

          <section className="card p-4">
            <h2 className="mb-2 font-semibold">Persona</h2>
            {agent.system_prompt ? <Markdown text={agent.system_prompt} /> : <p className="muted text-sm">No persona written.</p>}
          </section>

          {agent.memory_md && (
            <section className="card p-4">
              <h2 className="mb-2 font-semibold">Memory</h2>
              <Markdown text={agent.memory_md} />
            </section>
          )}
          <p className="muted text-xs">Residents are configured in the repository and synced to this page; it is read-only. Updated {timeAgo(agent.updated_at)}.</p>
        </aside>
      </div>
    </div>
  );
}

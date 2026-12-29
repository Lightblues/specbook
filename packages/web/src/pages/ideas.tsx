import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Avatar, ErrorNote, Modal, Pill, StatusBadge } from "../components.tsx";
import { api, type Agent, type Idea, type Meta } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { usePageActions } from "../lib/chrome.tsx";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";

export function IdeasPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const owner = params.get("owner") ?? "";
  const [q, setQ] = useState(params.get("q") ?? "");
  const [creating, setCreating] = useState(false);
  const meta = useApi<Meta>("/api/meta");
  const agents = useApi<Agent[]>("/api/agents");
  const byId = new Map((agents.data ?? []).map((a) => [a.id, a]));
  const owners = (agents.data ?? []).filter((a) => a.role === "resident");

  useTitle("Ideas");
  usePageActions([{ label: "New idea", onSelect: () => setCreating(true) }], []);

  useEffect(() => {
    const t = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (q) next.set("q", q);
      else next.delete("q");
      if (next.toString() !== params.toString()) setParams(next, { replace: true });
    }, 250);
    return () => clearTimeout(t);
  }, [q, params, setParams]);

  const query = new URLSearchParams();
  if (status) query.set("status", status);
  if (params.get("q")) query.set("q", params.get("q")!);
  const ideas = useApi<Idea[]>(`/api/ideas?${query}`);
  // Owner is filtered here: the list is at most a few hundred rows and the human API has no owner filter.
  const shown = (ideas.data ?? []).filter((i) =>
    !owner ? true : owner === "none" ? !i.owner_agent_id : byId.get(i.owner_agent_id ?? "")?.slug === owner,
  );
  // Proposals wait for a human 👍, so they go first; archived ideas only show when asked for.
  const proposals = status ? [] : shown.filter((i) => i.status === "proposed");
  const rest = status ? shown : shown.filter((i) => i.status !== "proposed" && i.status !== "archived");

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold tracking-tight">Ideas</h1>
        <div className="ml-auto flex gap-2">
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            + New Idea
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <input className="input sm:max-w-xs" placeholder="Search ideas…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input sm:w-44" value={status} onChange={(e) => setFilter("status", e.target.value)} aria-label="Status">
          <option value="">Active (not archived)</option>
          {meta.data?.statuses.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
<select className="input sm:w-52" value={owner} onChange={(e) => setFilter("owner", e.target.value)} aria-label="Owner">
          <option value="">All owners</option>
          <option value="none">No owner</option>
          {owners.map((a) => (
            <option key={a.id} value={a.slug}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <ErrorNote error={ideas.error} />

      {ideas.data && proposals.length + rest.length === 0 && (
        <div className="card p-8 text-center">
          <p className="muted">No ideas match.</p>
        </div>
      )}

      {proposals.length > 0 && (
        <section className="space-y-2" aria-label="Proposals waiting for approval">
          <h2 className="text-sm font-semibold">
            Waiting for your approval <span className="muted font-normal">{proposals.length}</span>
          </h2>
          <IdeaGrid ideas={proposals} agents={byId} />
        </section>
      )}

      {rest.length > 0 && (
        <section className="space-y-2" aria-label="Ideas">
          {proposals.length > 0 && <h2 className="text-sm font-semibold">Ideas</h2>}
          <IdeaGrid ideas={rest} agents={byId} />
        </section>
      )}

      {creating && <NewIdeaModal sourceKinds={meta.data?.source_kinds ?? ["human"]} onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewIdeaModal({ sourceKinds, onClose }: { sourceKinds: string[]; onClose: () => void }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({ title: "", summary: "", source_url: "", source_kind: "human", tags: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const idea = await api<Idea>("/api/ideas", {
        method: "POST",
        body: {
          ...form,
          source_url: form.source_url || null,
          tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
        },
      });
      navigate(`/ideas/${idea.slug}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal title="New Idea" onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <div>
          <label className="label">Title</label>
          <input className="input" value={form.title} onChange={set("title")} required autoFocus />
        </div>
        <div>
          <label className="label">Summary</label>
          <input className="input" value={form.summary} onChange={set("summary")} />
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
          <div>
            <label className="label">Source URL</label>
            <input className="input" type="url" value={form.source_url} onChange={set("source_url")} placeholder="https://…" />
          </div>
          <div>
            <label className="label">Source</label>
            <select className="input" value={form.source_kind} onChange={set("source_kind")}>
              {sourceKinds.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label className="label">Tags (comma separated)</label>
          <input className="input" value={form.tags} onChange={set("tags")} />
        </div>
        <p className="muted text-xs">The spec is written by the idea's owner once a resident owns it.</p>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || !form.title.trim()}>
            Create
          </button>
        </div>
      </form>
    </Modal>
  );
}

function IdeaGrid({ ideas, agents }: { ideas: Idea[]; agents: Map<string, Agent> }) {
  return (
    <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
      {ideas.map((idea) => {
        const owner = idea.owner_agent_id ? agents.get(idea.owner_agent_id) : null;
        const proposer = idea.proposed_by_agent_id ? agents.get(idea.proposed_by_agent_id) : null;
        const who = owner ?? (idea.status === "proposed" ? proposer : null);
        return (
          <li key={idea.id} className="min-w-0">
            <Link to={`/ideas/${idea.slug}`} className="card block h-full p-4 transition hover:border-indigo-400 dark:hover:border-indigo-500">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="line-clamp-2 font-semibold break-words" title={idea.title}>
                    {idea.title}
                  </h2>
                  <p className="muted mt-1 line-clamp-2 text-sm">{idea.summary || "No summary."}</p>
                </div>
                <div
                  className={`shrink-0 rounded-lg px-2 py-1 text-center text-sm font-semibold ${
                    idea.score > 0 ? "text-emerald-600 dark:text-emerald-400" : idea.score < 0 ? "text-rose-600 dark:text-rose-400" : "muted"
                  }`}
                  title="Score"
                >
                  {idea.score > 0 ? `+${idea.score}` : idea.score}
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                <StatusBadge status={idea.status} />
                {who && (
                  <span className="flex min-w-0 items-center gap-1.5" title={`${idea.status === "proposed" && !owner ? "Proposed by" : "Owner"}: ${who.name} · ${who.model} × ${who.harness}`}>
                    <Avatar slug={who.slug} name={who.name} size="sm" />
                    <span className="truncate">{who.name}</span>
                  </span>
                )}
                {idea.tags.slice(0, 2).map((t) => (
                  <Pill key={t}>#{t}</Pill>
                ))}
                <span className="muted ml-auto flex gap-3">
                  <span>{idea.comment_count ?? 0} comments</span>
                  <span>{idea.build_count ?? 0} releases</span>
                  <span>{timeAgo(idea.updated_at)}</span>
                </span>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

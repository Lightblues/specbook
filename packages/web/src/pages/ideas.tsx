import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ErrorNote, Modal, Pill, StatusBadge } from "../components.tsx";
import { api, type Idea, type Meta } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { usePageActions } from "../lib/chrome.tsx";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";

export function IdeasPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const source = params.get("source_kind") ?? "";
  const [q, setQ] = useState(params.get("q") ?? "");
  const [creating, setCreating] = useState(false);
  const [scouting, setScouting] = useState(false);
  const meta = useApi<Meta>("/api/meta");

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
  if (source) query.set("source_kind", source);
  if (params.get("q")) query.set("q", params.get("q")!);
  const ideas = useApi<Idea[]>(`/api/ideas?${query}`);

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
          <button className="btn" onClick={() => setScouting(true)} disabled={!meta.data?.llm || !meta.data?.sonar} title="Run the Scout through sonar">
            Run Scout
          </button>
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            + New Idea
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <input className="input sm:max-w-xs" placeholder="Search ideas…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input sm:w-44" value={status} onChange={(e) => setFilter("status", e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {meta.data?.statuses.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select className="input sm:w-44" value={source} onChange={(e) => setFilter("source_kind", e.target.value)} aria-label="Source">
          <option value="">All sources</option>
          {meta.data?.source_kinds.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      <ErrorNote error={ideas.error} />

      {ideas.data && ideas.data.length === 0 && (
        <div className="card p-8 text-center">
          <p className="muted">No ideas yet. Add one by hand or run the Scout.</p>
        </div>
      )}

      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {ideas.data?.map((idea) => (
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
                <Pill>{idea.source_kind}</Pill>
                {idea.tags.slice(0, 3).map((t) => (
                  <Pill key={t}>#{t}</Pill>
                ))}
                <span className="muted ml-auto flex gap-3">
                  <span>{idea.comment_count ?? 0} comments</span>
                  <span>{idea.build_count ?? 0} builds</span>
                  <span>{timeAgo(idea.updated_at)}</span>
                </span>
              </div>
            </Link>
          </li>
        ))}
      </ul>

      {creating && <NewIdeaModal sourceKinds={meta.data?.source_kinds ?? ["human"]} onClose={() => setCreating(false)} />}
      {scouting && <ScoutModal onClose={() => setScouting(false)} onDone={ideas.reload} />}
    </div>
  );
}

function NewIdeaModal({ sourceKinds, onClose }: { sourceKinds: string[]; onClose: () => void }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({ title: "", summary: "", source_url: "", source_kind: "human", tags: "", spec_md: "" });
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
        <div>
          <label className="label">Spec (Markdown)</label>
          <textarea className="input min-h-32 font-mono" value={form.spec_md} onChange={set("spec_md")} />
        </div>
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

function ScoutModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [query, setQuery] = useState("Show HN small web tool");
  const [maxIdeas, setMaxIdeas] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ hits: number; created: Idea[]; skipped: { title: string }[] } | null>(null);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setResult(await api("/api/agora/scout", { method: "POST", body: { query, max_ideas: maxIdeas } }));
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Run Scout" onClose={onClose}>
      <form className="space-y-3" onSubmit={run}>
        <p className="muted text-sm">Reflects on recent feedback, searches through sonar, and publishes new ideas.</p>
        <div>
          <label className="label">Search query</label>
          <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} required />
        </div>
        <div>
          <label className="label">Max ideas</label>
          <input className="input w-24" type="number" min={1} max={10} value={maxIdeas} onChange={(e) => setMaxIdeas(Number(e.target.value))} />
        </div>
        <ErrorNote error={error} />
        {result && (
          <div className="text-sm">
            <p>
              {result.hits} results, {result.created.length} new ideas, {result.skipped.length} duplicates skipped.
            </p>
            <ul className="mt-2 list-disc pl-5">
              {result.created.map((i) => (
                <li key={i.id}>
                  <Link className="text-indigo-600 underline dark:text-indigo-400" to={`/ideas/${i.slug}`}>
                    {i.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? "Running…" : "Run"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

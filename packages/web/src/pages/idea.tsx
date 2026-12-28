import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { ErrorNote, Markdown, Pill, QaBadge, RunStatus, StatusBadge } from "../components.tsx";
import { ACTIVE_BUILD, api, ETHO_URL, type Agent, type Build, type Comment, type IdeaDetail, type Meta, type QaReport } from "../lib/api.ts";
import { cost, duration, timeAgo } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";

export function IdeaPage() {
  const { slug } = useParams();
  const detail = useApi<IdeaDetail>(`/api/ideas/${encodeURIComponent(slug ?? "")}`);
  const meta = useApi<Meta>("/api/meta");
  const idea = detail.data;

  useEffect(() => {
    document.title = `${idea?.title ?? "Idea"} · Specbook`;
  }, [idea?.title]);

  if (detail.error) return <ErrorNote error={detail.error} />;
  if (!idea) return <p className="muted">Loading…</p>;

  const patch = async (body: Record<string, unknown>) => {
    const updated = await api<IdeaDetail>(`/api/ideas/${idea.id}`, { method: "PATCH", body });
    detail.setData({ ...idea, ...updated });
  };

  return (
    <div className="space-y-5">
      <nav className="muted text-sm">
        <Link to="/" className="hover:underline">
          Ideas
        </Link>{" "}
        / <span>{idea.title}</span>
      </nav>

      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">{idea.title}</h1>
          {idea.summary && <p className="muted mt-1">{idea.summary}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <Pill>{idea.source_kind}</Pill>
            {idea.tags.map((t) => (
              <Pill key={t}>#{t}</Pill>
            ))}
            {idea.source_url && (
              <a className="truncate text-indigo-600 underline dark:text-indigo-400" href={idea.source_url} target="_blank" rel="noreferrer noopener">
                Source
              </a>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={idea.status} />
          <select className="input w-36" value={idea.status} onChange={(e) => void patch({ status: e.target.value })} aria-label="Change status">
            {(meta.data?.statuses ?? [idea.status]).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </header>

      <FeedbackBar idea={idea} onDone={detail.reload} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          <SpecPanel idea={idea} onSave={(spec_md) => patch({ spec_md })} />
          <Discussion idea={idea} llm={Boolean(meta.data?.llm)} onChange={detail.reload} />
        </div>
        <aside className="space-y-5">
          <BuildsPanel idea={idea} meta={meta.data} onChange={detail.reload} />
          <ActivityPanel idea={idea} />
        </aside>
      </div>
    </div>
  );
}

function FeedbackBar({ idea, onDone }: { idea: IdeaDetail; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const vote = async (v: 1 | -1) => {
    setBusy(true);
    try {
      await api(`/api/ideas/${idea.id}/feedback`, { method: "POST", body: { vote: v, reason } });
      setReason("");
      setError(null);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
      <div className="flex items-center gap-2">
        <button className="btn" disabled={busy} onClick={() => void vote(1)} aria-label="Upvote">
          👍 <span>{idea.feedback.up}</span>
        </button>
        <button className="btn" disabled={busy} onClick={() => void vote(-1)} aria-label="Downvote">
          👎 <span>{idea.feedback.down}</span>
        </button>
        <span className="muted text-sm">Score {idea.score}</span>
      </div>
      <input className="input sm:flex-1" placeholder="Optional short reason (helps the Scout learn your taste)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      <ErrorNote error={error} />
    </section>
  );
}

function SpecPanel({ idea, onSave }: { idea: IdeaDetail; onSave: (spec: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(idea.spec_md);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await onSave(draft);
      setEditing(false);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="card p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">Spec</h2>
        {!editing ? (
          <button
            className="btn"
            onClick={() => {
              setDraft(idea.spec_md);
              setEditing(true);
            }}
          >
            Edit
          </button>
        ) : (
          <div className="flex gap-2">
            <button className="btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={() => void save()}>
              Save
            </button>
          </div>
        )}
      </div>
      {editing ? (
        <textarea className="input min-h-72 font-mono" value={draft} onChange={(e) => setDraft(e.target.value)} />
      ) : idea.spec_md ? (
        <Markdown text={idea.spec_md} />
      ) : (
        <p className="muted text-sm">No spec yet.</p>
      )}
      <ErrorNote error={error} />
    </section>
  );
}

function Discussion({ idea, llm, onChange }: { idea: IdeaDetail; llm: boolean; onChange: () => void }) {
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const [busy, setBusy] = useState(false);
  const [debating, setDebating] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tree = useMemo(() => {
    const children = new Map<string | null, Comment[]>();
    const ids = new Set(idea.comments.map((c) => c.id));
    for (const c of idea.comments) {
      const key = c.parent_id && ids.has(c.parent_id) ? c.parent_id : null;
      children.set(key, [...(children.get(key) ?? []), c]);
    }
    return children;
  }, [idea.comments]);

  const post = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/ideas/${idea.id}/comments`, { method: "POST", body: { body_md: body, parent_id: replyTo?.id } });
      setBody("");
      setReplyTo(null);
      setError(null);
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runDebate = async () => {
    setDebating(true);
    setNote(null);
    try {
      const r = await api<{ status: string; round: number | null }>(`/api/ideas/${idea.id}/debate`, { method: "POST" });
      setNote(r.status === "capped" ? "Debate is capped for now. Add a comment to open a new round." : `Round ${r.round} added.`);
      setError(null);
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDebating(false);
    }
  };

  const render = (parent: string | null, depth: number) =>
    (tree.get(parent) ?? []).map((c) => (
      <li key={c.id} className={depth ? "ml-4 border-l border-zinc-200 pl-4 dark:border-zinc-800" : ""}>
        <div className="py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-sm">{c.author_type === "human" ? "You" : (c.agent_name ?? "Agent")}</span>
            {c.author_type === "agent" && c.agent_role && (
              <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-medium capitalize text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">{c.agent_role}</span>
            )}
            <Pill>Round {c.round}</Pill>
            <span className="muted">{timeAgo(c.created_at)}</span>
            <button className="muted ml-auto hover:underline" onClick={() => setReplyTo(c)}>
              Reply
            </button>
          </div>
          <Markdown text={c.body_md} className="mt-1" />
        </div>
        <ul>{render(c.id, depth + 1)}</ul>
      </li>
    ));

  return (
    <section className="card p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Discussion</h2>
        <span className="muted text-xs">
          Round {idea.round.current} · {idea.round.agent_rounds_since_human} agent round(s) since last human comment
        </span>
        <button className="btn ml-auto" disabled={!llm || debating} onClick={() => void runDebate()} title={llm ? "Critic and Architect debate one round" : "Model access is not configured"}>
          {debating ? "Debating…" : "Run Debate Round"}
        </button>
      </div>
      {note && <p className="muted mb-2 text-sm">{note}</p>}
      {idea.comments.length === 0 ? <p className="muted text-sm">No comments yet.</p> : <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">{render(null, 0)}</ul>}
      <form className="mt-3 space-y-2" onSubmit={post}>
        {replyTo && (
          <div className="muted flex items-center gap-2 text-xs">
            Replying to {replyTo.author_type === "human" ? "your comment" : replyTo.agent_name}
            <button type="button" className="hover:underline" onClick={() => setReplyTo(null)}>
              Cancel
            </button>
          </div>
        )}
        <textarea className="input min-h-20" placeholder="Add a comment (opens a new round)…" value={body} onChange={(e) => setBody(e.target.value)} />
        <ErrorNote error={error} />
        <div className="flex justify-end">
          <button className="btn btn-primary" disabled={busy || !body.trim()}>
            Comment
          </button>
        </div>
      </form>
    </section>
  );
}

function BuildsPanel({ idea, meta, onChange }: { idea: IdeaDetail; meta: Meta | null; onChange: () => void }) {
  const agents = useApi<Agent[]>("/api/agents");
  const builders = (agents.data ?? []).filter((a) => a.role === "builder");
  const [form, setForm] = useState({ model: "claude-opus-5.5", harness: "claude", profile: "vanilla" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = idea.builds.some((b) => ACTIVE_BUILD.includes(b.status));

  // Poll while a build is queued, running or in QA.
  useEffect(() => {
    if (!active) return;
    const t = setInterval(onChange, 4000);
    return () => clearInterval(t);
  }, [active, onChange]);

  const queue = async () => {
    setBusy(true);
    try {
      await api(`/api/ideas/${idea.id}/builds`, { method: "POST", body: form });
      setError(null);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (id: string) => {
    try {
      await api(`/api/builds/${id}/cancel`, { method: "POST" });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
    onChange();
  };

  return (
    <section className="card p-4">
      <h2 className="mb-3 font-semibold">Builds</h2>
      <div className="space-y-2">
        <div>
          <label className="label">Model</label>
          <input className="input" list="builder-models" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
          <datalist id="builder-models">
            {[...new Set(["claude-opus-5.5", "gpt-6-astra", "gemini-3.5-flash", "deepseek-v4.1-flash", ...builders.map((b) => b.model)])].map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label">Harness</label>
            <select className="input" value={form.harness} onChange={(e) => setForm({ ...form, harness: e.target.value })}>
              {(meta?.harnesses ?? ["claude"]).map((h) => (
                <option key={h}>{h}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Profile</label>
            <select className="input" value={form.profile} onChange={(e) => setForm({ ...form, profile: e.target.value })}>
              {(meta?.profiles ?? ["vanilla"]).map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </div>
        </div>
        <button className="btn btn-primary w-full" disabled={busy || !form.model.trim()} onClick={() => void queue()}>
          {meta?.runner ? "Build Demo" : "Queue Build"}
        </button>
        {meta && !meta.runner && <p className="muted text-xs">No runner configured: builds are queued but not executed.</p>}
        <ErrorNote error={error} />
      </div>
      <ul className="mt-4 space-y-2">
        {idea.builds.length === 0 && <li className="muted text-sm">No builds yet.</li>}
        {idea.builds.map((b) => (
          <BuildItem key={b.id} build={b} slug={idea.slug} onCancel={() => void cancel(b.id)} />
        ))}
      </ul>
    </section>
  );
}

function BuildItem({ build: b, slug, onCancel }: { build: Build; slug: string; onCancel: () => void }) {
  const [open, setOpen] = useState(false);
  const running = ACTIVE_BUILD.includes(b.status);
  const report = b.qa_report_json;
  return (
    <li className="rounded-lg border border-zinc-200 p-2.5 text-sm dark:border-zinc-800">
      <div className="flex items-center gap-2">
        <RunStatus status={b.status} />
        {running && <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-sky-500" aria-hidden />}
        <QaBadge pass={b.qa_pass} />
        <span className="muted ml-auto text-xs">{timeAgo(b.created_at)}</span>
      </div>
      <div className="mt-1 flex flex-wrap gap-1">
        <Pill>{b.model}</Pill>
        <Pill>{b.harness}</Pill>
        <Pill>{b.profile}</Pill>
      </div>
      <div className="muted mt-1 flex flex-wrap gap-3 text-xs">
        <span>{b.turns ?? "—"} turns</span>
        <span>{duration(b.duration_ms)}</span>
        <span>{cost(b.cost_usd)}</span>
        {b.git_commit && <span title={b.git_commit}>{b.git_commit.slice(0, 7)}</span>}
        {b.etho_session_id && (
          <a className="text-indigo-600 underline dark:text-indigo-400" href={`${ETHO_URL}/s/${b.etho_session_id}`} target="_blank" rel="noreferrer">
            etho
          </a>
        )}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {b.preview_url && b.status === "live" && (
          <a className="btn btn-primary px-2.5 py-1 text-xs" href={b.preview_url} target="_blank" rel="noreferrer">
            Open Demo ↗
          </a>
        )}
        {b.preview_url && b.status !== "live" && !running && (
          <a className="btn px-2.5 py-1 text-xs" href={b.preview_url} target="_blank" rel="noreferrer">
            Open Failed Demo ↗
          </a>
        )}
        {running && (
          <button className="btn px-2.5 py-1 text-xs" onClick={onCancel}>
            Cancel
          </button>
        )}
        {report && (
          <button className="btn px-2.5 py-1 text-xs" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? "Hide QA Report" : "QA Report"}
          </button>
        )}
      </div>
      {open && report && <QaDetails base={`/demos/${slug}/${b.id}/__qa/`} report={report} />}
    </li>
  );
}

function QaDetails({ base, report }: { base: string; report: QaReport }) {
  return (
    <div className="mt-2 space-y-2 text-xs">
      {report.failures.length > 0 ? (
        <ul className="list-disc space-y-0.5 pl-4 text-rose-700 dark:text-rose-300">
          {report.failures.map((f, i) => (
            <li key={i} className="break-words">
              {f}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-emerald-700 dark:text-emerald-300">All deterministic checks passed.</p>
      )}
      {(report.viewports ?? []).map((v) => (
        <div key={v.name} className="space-y-1">
          <div className="muted">
            {v.name} {v.width}×{v.height} · HTTP {v.status ?? "—"} · {v.element_count} elements · pixel σ {v.pixel_stddev} · {v.console_errors.length} console errors
          </div>
          {v.screenshot && (
            <a href={`${base}${v.screenshot}`} target="_blank" rel="noreferrer">
              <img
                src={`${base}${v.screenshot}`}
                alt={`${v.name} screenshot`}
                loading="lazy"
                className="max-h-48 rounded border border-zinc-200 dark:border-zinc-800"
              />
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

function ActivityPanel({ idea }: { idea: IdeaDetail }) {
  if (!idea.runs.length) return null;
  return (
    <section className="card p-4">
      <h2 className="mb-2 font-semibold">Agent Activity</h2>
      <ul className="space-y-1.5 text-sm">
        {idea.runs.slice(0, 10).map((r) => (
          <li key={r.id} className="flex items-center gap-2">
            <RunStatus status={r.status} />
            <span className="capitalize">{r.kind}</span>
            <span className="muted truncate">{r.agent_slug}</span>
            <span className="muted ml-auto text-xs">{duration(r.duration_ms)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

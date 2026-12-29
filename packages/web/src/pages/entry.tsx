// The entry page `/e/:slug` (specbook-010, .ea/docs/ux.md "Entry page"): cover, links, the user's rating and its
// history, baton's view of a project, the demo (ideas), docs as tabs with their revisions, two-level discussion
// threads (open / resolved), and the side column (related both ways, tags, owner, docs).
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { Avatar, ErrorNote, Markdown, Modal, ModelHarness, QaBadge, RunStatus, StatusBadge } from "../components.tsx";
import {
  ACTIVE_BUILD,
  api,
  RATING_STATES,
  STATE_LABEL,
  type Agent,
  type Build,
  type Comment,
  type EntryDoc,
  type IdeaDetail,
  type Meta,
  type RatingState,
  type SpecRevision,
} from "../lib/api.ts";
import { usePageActions, useTrail } from "../lib/chrome.tsx";
import { diffLines, diffStat } from "../lib/diff.ts";
import { absTime, duration, shortId, timeAgo } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";
import { QaDetails, ReviewBadge } from "./qa.tsx";
import { Cover, entryPath, KindBadge, LINK_ICON, plainTags, RatingNote, Stars, StateLabel } from "./entry-ui.tsx";

/** `/ideas/:slug` is the old address of an entry page. */
export function IdeaRedirect() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const q = params.toString();
  return <Navigate to={`${entryPath(slug ?? "")}${q ? `?${q}` : ""}`} replace />;
}

export function EntryPage() {
  const { slug = "" } = useParams();
  const navigate = useNavigate();
  const detail = useApi<IdeaDetail>(`/api/entries/${encodeURIComponent(slug)}`);
  const meta = useApi<Meta>("/api/meta");
  const e = detail.data;
  const composer = useRef<HTMLTextAreaElement>(null);
  const [rating, setRating] = useState(false);

  useTitle(e?.title ?? slug);
  useTrail([
    { label: "Entries", to: "/" },
    { label: e?.title ?? slug, title: e?.slug },
  ]);
  const demo = e && e.kind === "idea" ? currentDemo(e.builds) : null;
  usePageActions(
    [
      { label: "Rate", onSelect: () => setRating(true) },
      { label: "Comment", onSelect: () => composer.current?.focus() },
      ...(demo?.preview_url ? [{ label: "Open demo", onSelect: () => window.open(demoUrl(demo.preview_url!, meta.data), "_blank", "noopener") }] : []),
    ],
    [demo?.preview_url, meta.data],
  );

  // A former slug opens the entry under its current one.
  useEffect(() => {
    if (e && e.slug !== slug && e.former_slugs?.includes(slug)) navigate(`${entryPath(e.slug)}${location.search}`, { replace: true });
  }, [e, slug, navigate]);

  // Poll while a release is in QA, so its result shows up without a reload.
  const active = Boolean(e?.builds.some((b) => ACTIVE_BUILD.includes(b.status)));
  useEffect(() => {
    if (!active) return;
    const t = setInterval(detail.reload, 4000);
    return () => clearInterval(t);
  }, [active, detail.reload]);

  if (detail.error) return <ErrorNote error={detail.error} />;
  if (!e) return <p className="muted">Loading…</p>;

  return (
    <div className="space-y-5">
      <EntryHeader e={e} onRate={() => setRating(true)} />
      {e.status === "proposed" && <ProposalBanner e={e} onDone={detail.reload} />}

      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_16.25rem]">
        <div className="min-w-0 space-y-4">
          {e.kind === "idea" && <DemoPanel e={e} build={demo} meta={meta.data} />}
          <DocsPanel e={e} />
          <Discussion e={e} textarea={composer} onChange={detail.reload} onRate={() => setRating(true)} />
          <Activity e={e} />
        </div>
        <aside className="min-w-0 space-y-4">
          <RelatedPanel e={e} />
          <SidePanel e={e} onChange={detail.reload} />
        </aside>
      </div>
      {rating && (
        <RateModal
          e={e}
          onClose={() => setRating(false)}
          onDone={() => {
            setRating(false);
            detail.reload();
          }}
        />
      )}
    </div>
  );
}

/** The newest live build, else the newest finished one (so a failed first release still shows its QA). */
export function currentDemo(builds: Build[]): Build | null {
  return builds.find((b) => b.status === "live") ?? builds.find((b) => !ACTIVE_BUILD.includes(b.status)) ?? builds[0] ?? null;
}

/** Through the gate, demos live on their own origin; on loopback and in dev the app host serves them (sandboxed). */
function demoUrl(preview: string, meta: Meta | null): string {
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  return meta?.demo_origin && !local && preview.startsWith("/") ? `${meta.demo_origin}${preview}` : preview;
}

function EntryHeader({ e, onRate }: { e: IdeaDetail; onRate: () => void }) {
  const batonName = e.source?.startsWith("baton:") ? e.source.slice("baton:".length) : null;
  const s = e.synced;
  const history = [...e.ratings].reverse(); // newest first
  return (
    <header className="min-w-0 space-y-2">
      <div className="mb-6">
        <Cover big slug={e.slug} title={e.title} kind={e.kind} links={e.links} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <KindBadge kind={e.kind} />
        {(e.kind === "idea" || e.status !== "active") && <StatusBadge status={e.status} />}
      </div>
      <h1 className="text-2xl font-semibold tracking-tight break-words">{e.title}</h1>
      {(e.pitch || e.summary) && <p className="muted break-words">{e.pitch || e.summary}</p>}

      {(e.links.length > 0 || batonName) && (
        <div className="flex flex-wrap gap-2 pt-1">
          {e.links.map((l) => (
            <a key={l.url + l.label} className={`btn ${l.kind === "try" ? "btn-primary" : ""}`} href={l.url} target="_blank" rel="noopener noreferrer">
              <span aria-hidden>{LINK_ICON[l.kind] ?? "↗"}</span> {l.label}
              {l.private && <span className="text-xs opacity-75">🔒 private</span>}
            </a>
          ))}
          {batonName && (
            <a className="btn" href={`https://baton.easonsi.site/projects/${encodeURIComponent(batonName)}`} target="_blank" rel="noopener noreferrer">
              <span aria-hidden>◎</span> baton
            </a>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {e.rating ? (
          <>
            <Stars n={e.rating.stars} />
            <StateLabel state={e.rating.state} />
            {e.rating.note && <RatingNote note={e.rating.note} />}
          </>
        ) : (
          <span className="muted text-sm">Not rated yet.</span>
        )}
        <button className="btn px-2.5 py-1 text-xs" onClick={onRate}>
          ★ Rate
        </button>
      </div>
      {history.length > 1 && (
        <details className="text-[13px]">
          <summary className="muted cursor-pointer">My judgment over time ({history.length})</summary>
          <ol className="mt-1 space-y-1">
            {history.map((r, i) => (
              <li key={r.id ?? i} className="flex flex-wrap items-center gap-2">
                <span className="muted mono text-xs">{r.at.slice(0, 10)}</span>
                <Stars n={r.stars} />
                <StateLabel state={r.state} />
                <span className="break-words">{r.note}</span>
                {r.sample && <span className="muted text-xs">(sample)</span>}
              </li>
            ))}
          </ol>
        </details>
      )}
      {e.source && !batonName && e.source !== "agent" && <p className="muted text-xs break-words">from {e.source}</p>}
      {s && (
        <p className="muted rounded-md border border-dashed border-zinc-300 px-2.5 py-1.5 text-xs break-words dark:border-zinc-700">
          synced from baton · {[s.status, s.layer, s.area].filter(Boolean).join(" · ")}
          {s.forge && ` · forge ${Object.entries(s.forge).map(([k, v]) => `${k} ${v}`).join(", ")}`}
          {s.summary && (
            <>
              <br />
              {s.summary}
            </>
          )}
        </p>
      )}
    </header>
  );
}

function ProposalBanner({ e, onDone }: { e: IdeaDetail; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approve = async () => {
    setBusy(true);
    try {
      await api(`/api/entries/${e.id}/approve`, { method: "POST", body: { note } });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card space-y-2 border-amber-300 bg-amber-50 p-3 dark:border-amber-700/60 dark:bg-amber-950/30">
      <p className="text-sm">
        <span className="font-medium">Proposal</span>
        {e.proposed_by && (
          <>
            {" "}
            by{" "}
            <Link className="underline" to={`/agents/${e.proposed_by.slug}`}>
              {e.proposed_by.slug}
            </Link>
          </>
        )}
        . Approving makes the proposer its owner; comment to ask for changes first.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input className="input sm:flex-1" placeholder="Note for the proposer (optional)" value={note} maxLength={500} onChange={(ev) => setNote(ev.target.value)} />
        <button className="btn btn-primary" disabled={busy} onClick={() => void approve()}>
          Approve Proposal
        </button>
      </div>
      <ErrorNote error={error} />
    </section>
  );
}

function RateModal({ e, onClose, onDone }: { e: IdeaDetail; onClose: () => void; onDone: () => void }) {
  const [stars, setStars] = useState<number | null>(e.rating?.stars ?? null);
  const [state, setState] = useState<RatingState | null>(e.rating?.state ?? null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    try {
      await api(`/api/entries/${e.id}/ratings`, { method: "POST", body: { stars, state, note } });
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal title={`Rate “${e.title}”`} onClose={onClose}>
      <form className="space-y-4" onSubmit={save}>
        <div>
          <span className="label">Stars</span>
          <div className="flex gap-1" role="radiogroup" aria-label="Stars">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={stars === n}
                aria-label={`${n} star${n > 1 ? "s" : ""}`}
                className={`text-2xl leading-none ${stars && n <= stars ? "text-amber-500" : "text-zinc-300 dark:text-zinc-700"}`}
                onClick={() => setStars(stars === n ? null : n)}
              >
                ★
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="label">State</span>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="State">
            {RATING_STATES.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={state === s}
                className={`btn px-2.5 py-1 text-xs ${state === s ? "btn-primary" : ""}`}
                onClick={() => setState(state === s ? null : s)}
              >
                {STATE_LABEL[s]}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className="label" htmlFor="rate-note">
            Why (one line)
          </label>
          <input id="rate-note" className="input" value={note} maxLength={1000} onChange={(ev) => setNote(ev.target.value)} placeholder="What you think of it now" autoFocus />
        </div>
        <p className="muted text-xs">A rating is appended to the history; the newest is the current one. The owner reads it.</p>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || (!stars && !state && !note.trim())}>
            Save Rating
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DemoPanel({ e, build: b, meta }: { e: IdeaDetail; build: Build | null; meta: Meta | null }) {
  const [qaOpen, setQaOpen] = useState(false);
  const [embed, setEmbed] = useState(true);
  if (!b) {
    return (
      <section className="card p-4">
        <h2 className="font-semibold">Demo</h2>
        <p className="muted mt-1 text-sm">{e.owner ? `No release yet. ${e.owner.name} releases a demo when it is ready.` : "No release yet: no owner has built it."}</p>
      </section>
    );
  }
  const live = b.status === "live" && b.preview_url;
  const review = b.qa_report_json?.review;
  const url = b.preview_url ? demoUrl(b.preview_url, meta) : null;
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 p-3">
        <h2 className="font-semibold">Demo</h2>
        <RunStatus status={b.status} />
        <QaBadge pass={b.qa_pass} />
        {review && <ReviewBadge review={review} />}
        <Link className="muted mono text-xs hover:underline" to={`/ideas/${e.slug}/builds/${b.id}`} title={`${b.id} · ${absTime(b.created_at)}`}>
          {shortId(b.id)} · {timeAgo(b.created_at)}
        </Link>
        <div className="ml-auto flex flex-wrap gap-2">
          {b.qa_report_json && (
            <button className="btn px-2.5 py-1 text-xs" onClick={() => setQaOpen(!qaOpen)} aria-expanded={qaOpen}>
              {qaOpen ? "Hide QA" : "QA Report"}
            </button>
          )}
          {live && (
            <button className="btn px-2.5 py-1 text-xs" onClick={() => setEmbed(!embed)} aria-expanded={embed}>
              {embed ? "Collapse" : "Show Demo"}
            </button>
          )}
          {url && (
            <a className={`btn px-2.5 py-1 text-xs ${live ? "btn-primary" : ""}`} href={url} target="_blank" rel="noreferrer">
              {live ? "Open Demo ↗" : "Open Failed Demo ↗"}
            </a>
          )}
        </div>
      </div>
      {review?.verdict?.summary && <p className="muted px-3 pb-2 text-sm">QA review: {review.verdict.summary}</p>}
      {!live && b.qa_report_json && b.qa_report_json.failures.length > 0 && (
        <p className="px-3 pb-2 text-sm text-rose-700 dark:text-rose-300">{b.qa_report_json.failures.slice(0, 2).join(" · ")}</p>
      )}
      {qaOpen && b.qa_report_json && (
        <div className="px-3 pb-3">
          <QaDetails base={`/demos/${e.slug}/${b.id}/__qa/`} report={b.qa_report_json} />
        </div>
      )}
      {live && embed && url && (
        <iframe
          title={`${e.title} demo`}
          src={url}
          loading="lazy"
          // Same-origin only when the demo is on its own origin (the gate's cookie must reach its assets); on the app
          // origin it stays opaque, so model-written HTML can never reach /api (.ea/docs/platform.md, Access).
          sandbox={`allow-scripts allow-forms allow-modals allow-popups allow-downloads${url.startsWith("http") ? " allow-same-origin" : ""}`}
          className="block h-[50vh] max-h-[40rem] min-h-72 w-full border-t border-zinc-200 bg-white sm:h-[60vh] dark:border-zinc-800"
        />
      )}
    </section>
  );
}

/** Overview and topic docs as tabs (`?doc=`), each with its revision history and diffs (`?rev=`). */
function DocsPanel({ e }: { e: IdeaDetail }) {
  const [params, setParams] = useSearchParams();
  const path = e.docs.some((d) => d.path === params.get("doc")) ? params.get("doc")! : "index";
  const showHistory = params.get("history") === "1" || params.has("rev");
  const topic = useApi<EntryDoc>(path === "index" ? null : `/api/entries/${e.id}/docs/${path}`);
  const body = path === "index" ? e.spec_md : topic.data?.path === path ? topic.data.body_md : null;
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  const revCount = e.timeline.filter((t) => t.type === "spec_revision" && (t.doc ?? "index") === path).length;

  return (
    <section className="card min-w-0" aria-label="Docs">
      <div role="tablist" aria-label="Docs" className="no-scrollbar flex gap-1 overflow-x-auto border-b border-zinc-200 px-2 dark:border-zinc-800">
        {e.docs.map((d) => (
          <button
            key={d.path}
            role="tab"
            aria-selected={d.path === path}
            onClick={() => set({ doc: d.path === "index" ? null : d.path, rev: null, history: null })}
            className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium ${
              d.path === path ? "border-indigo-500 text-zinc-900 dark:text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
            }`}
          >
            {d.title}
          </button>
        ))}
        <button className="muted ml-auto shrink-0 px-2 py-2 text-xs hover:underline" onClick={() => set({ history: showHistory ? null : "1", rev: null })} aria-expanded={showHistory}>
          {showHistory ? "Hide history" : `History${revCount ? ` (${revCount})` : ""}`}
        </button>
      </div>
      <div className="p-4">
        {showHistory ? (
          <DocHistory e={e} path={path} />
        ) : topic.error ? (
          <ErrorNote error={topic.error} />
        ) : body === null ? (
          <p className="muted text-sm">Loading…</p>
        ) : body.trim() ? (
          <Markdown text={body} slug={e.slug} />
        ) : (
          <p className="muted text-sm">{e.kind === "idea" ? "No spec yet: the owner writes it." : "No doc yet."}</p>
        )}
      </div>
    </section>
  );
}

function DocHistory({ e, path }: { e: IdeaDetail; path: string }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get("rev");
  const history = useApi<SpecRevision[]>(`/api/ideas/${e.id}/spec-revisions?doc=${path}`);
  const revs = history.data ?? []; // newest first
  const select = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("rev", id);
    else next.delete("rev");
    setParams(next, { replace: true });
  };
  const i = selected ? revs.findIndex((r) => r.id === selected) : -1;
  if (history.error) return <ErrorNote error={history.error} />;
  if (!history.data) return <p className="muted text-sm">Loading…</p>;
  if (!revs.length) return <p className="muted text-sm">No revisions yet.</p>;
  return (
    <div className="space-y-3">
      {i >= 0 && <RevisionDiff rev={revs[i]} prev={revs[i + 1] ?? null} n={revs.length - i} slug={e.slug} onClose={() => select(null)} />}
      <ol className="space-y-1">
        {revs.map((r, k) => (
          <li key={r.id}>
            <button
              className={`flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
                r.id === selected ? "bg-zinc-100 dark:bg-zinc-800" : ""
              }`}
              onClick={() => select(r.id === selected ? null : r.id)}
              aria-pressed={r.id === selected}
            >
              <span className="mono muted shrink-0 text-xs leading-5">rev {revs.length - k}</span>
              <span className="min-w-0 flex-1 break-words">{r.note}</span>
              <span className="muted shrink-0 text-xs leading-5" title={absTime(r.created_at)}>
                {r.author_type === "human" ? "you" : r.agent_slug} · {timeAgo(r.created_at)}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

function RevisionDiff({ rev, prev, n, slug, onClose }: { rev: SpecRevision; prev: SpecRevision | null; n: number; slug: string; onClose: () => void }) {
  const [mode, setMode] = useState<"diff" | "rendered">("diff");
  const lines = useMemo(() => diffLines(prev?.body_md ?? "", rev.body_md ?? ""), [prev, rev]);
  const stat = diffStat(lines);
  return (
    <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Rev {n}</h3>
        <span className="muted min-w-0 text-sm break-words">{rev.note}</span>
        <span className="text-xs">
          <span className="text-emerald-700 dark:text-emerald-400">+{stat.added}</span> <span className="text-rose-700 dark:text-rose-400">−{stat.removed}</span>
        </span>
        <div className="ml-auto flex gap-2">
          <button className="btn px-2.5 py-1 text-xs" onClick={() => setMode(mode === "diff" ? "rendered" : "diff")}>
            {mode === "diff" ? "Rendered" : "Diff"}
          </button>
          <button className="btn px-2.5 py-1 text-xs" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <p className="muted mb-2 text-xs">
        {rev.author_type === "human" ? "You" : rev.agent_slug} · {absTime(rev.created_at)} · {prev ? `against rev ${n - 1}` : "first revision"}
      </p>
      {mode === "rendered" ? (
        <Markdown text={rev.body_md ?? ""} slug={slug} />
      ) : (
        <pre className="mono overflow-x-auto rounded-lg border border-zinc-200 text-xs leading-5 dark:border-zinc-800" aria-label="Doc diff">
          {lines.map((l, k) => (
            <div
              key={k}
              className={
                l.op === "+"
                  ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200"
                  : l.op === "-"
                    ? "bg-rose-50 text-rose-900 dark:bg-rose-500/10 dark:text-rose-200"
                    : "text-zinc-600 dark:text-zinc-400"
              }
            >
              <span className="inline-block w-5 pl-1.5 opacity-60 select-none">{l.op === "=" ? " " : l.op === "-" ? "−" : "+"}</span>
              <span className="break-words whitespace-pre-wrap">{l.text || " "}</span>
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}

const authorName = (c: Comment) => (c.author_type === "human" ? "You" : (c.agent_name ?? c.agent_slug ?? "agent"));

/** Two-level threads: a top-level comment is a topic (open / resolved); replies to a reply attach to its topic. */
function Discussion({ e, textarea, onChange, onRate }: { e: IdeaDetail; textarea: React.RefObject<HTMLTextAreaElement | null>; onChange: () => void; onRate: () => void }) {
  const [params, setParams] = useSearchParams();
  const byId = useMemo(() => new Map(e.comments.map((c) => [c.id, c])), [e.comments]);
  const topOf = (c: Comment): Comment => {
    let x = c;
    for (let i = 0; i < 10 && x.parent_id && byId.get(x.parent_id); i++) x = byId.get(x.parent_id)!;
    return x;
  };
  const topics = e.comments.filter((c) => !c.parent_id || !byId.get(c.parent_id));
  const replies = new Map<string, Comment[]>();
  for (const c of e.comments) if (c.parent_id && byId.get(c.parent_id)) replies.set(topOf(c).id, [...(replies.get(topOf(c).id) ?? []), c]);
  // Open topics first, newest activity first.
  const last = (t: Comment) => Math.max(new Date(t.created_at).getTime(), ...(replies.get(t.id) ?? []).map((r) => new Date(r.created_at).getTime()));
  const ordered = [...topics].sort((a, b) => Number(a.topic_state === "resolved") - Number(b.topic_state === "resolved") || last(b) - last(a));
  const replyTo = params.get("reply") ? (byId.get(params.get("reply")!) ?? null) : null;
  const setReply = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("reply", id);
    else next.delete("reply");
    setParams(next, { replace: true });
  };

  return (
    <section className="card space-y-3 p-4" aria-label="Discussion">
      <h2 className="font-semibold">
        Discussion <span className="muted text-xs font-normal">{topics.length ? `${topics.length} topic${topics.length > 1 ? "s" : ""}` : ""}</span>
      </h2>
      <Composer e={e} textarea={textarea} replyTo={replyTo} onCancelReply={() => setReply(null)} onPosted={onChange} onRate={onRate} />
      {ordered.length === 0 ? (
        <p className="muted text-sm">No threads yet.</p>
      ) : (
        <ol className="space-y-3">
          {ordered.map((t) => (
            <li key={t.id} id={`t-${t.id}`}>
              <Thread e={e} topic={t} replies={replies.get(t.id) ?? []} onReply={() => setReply(t.id)} onChange={onChange} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Thread({ e, topic: t, replies, onReply, onChange }: { e: IdeaDetail; topic: Comment; replies: Comment[]; onReply: () => void; onChange: () => void }) {
  const resolved = t.topic_state === "resolved";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = async () => {
    let resolution: string | null = null;
    if (!resolved) {
      resolution = prompt("Resolution (optional): what was decided?") ?? null;
      if (resolution === null) return;
    }
    setBusy(true);
    try {
      await api(`/api/entries/${e.id}/comments/${t.id}/${resolved ? "reopen" : "resolve"}`, { method: "POST", body: resolved ? {} : { resolution } });
      setError(null);
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`rounded-lg border border-zinc-200 p-3 dark:border-zinc-800 ${resolved ? "opacity-70" : ""}`}>
      <CommentRow e={e} c={t} />
      {resolved && t.resolution && <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">Resolved: {t.resolution}</p>}
      {replies.length > 0 && (
        <ol className="mt-2 space-y-2 border-l-2 border-zinc-200 pl-3 dark:border-zinc-800">
          {replies.map((r) => (
            <li key={r.id} id={`t-${r.id}`}>
              <CommentRow e={e} c={r} />
            </li>
          ))}
        </ol>
      )}
      <div className="mt-2 flex items-center gap-3 text-xs">
        <span className={`rounded px-1.5 py-0.5 ${resolved ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300" : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"}`}>
          {resolved ? "resolved" : "open"}
        </span>
        <button className="muted hover:underline" onClick={onReply}>
          Reply
        </button>
        <button className="muted hover:underline" disabled={busy} onClick={() => void toggle()}>
          {resolved ? "Reopen" : "Resolve"}
        </button>
      </div>
      <ErrorNote error={error} />
    </div>
  );
}

function CommentRow({ e, c }: { e: IdeaDetail; c: Comment }) {
  const name = authorName(c);
  return (
    <div className="flex min-w-0 gap-2.5">
      <Avatar slug={c.author_type === "human" ? "human" : (c.agent_slug ?? "agent")} name={name} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
          {c.author_type === "agent" && c.agent_slug ? (
            <Link className="text-sm font-semibold hover:underline" to={`/agents/${c.agent_slug}`}>
              {name}
            </Link>
          ) : (
            <span className="text-sm font-semibold">{name}</span>
          )}
          {c.agent_role === "qa" && <span className="rounded bg-violet-100 px-1.5 py-0.5 font-medium text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">QA review</span>}
          {c.agent_slug && c.agent_slug === e.owner?.slug && <span className="rounded bg-indigo-100 px-1.5 py-0.5 font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">owner</span>}
          <span className="muted" title={absTime(c.created_at)}>
            {timeAgo(c.created_at)}
          </span>
        </div>
        <Markdown text={c.body_md} slug={e.slug} />
      </div>
    </div>
  );
}

function Composer({
  e,
  textarea,
  replyTo,
  onCancelReply,
  onPosted,
  onRate,
}: {
  e: IdeaDetail;
  textarea: React.RefObject<HTMLTextAreaElement | null>;
  replyTo: Comment | null;
  onCancelReply: () => void;
  onPosted: () => void;
  onRate: () => void;
}) {
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (replyTo) textarea.current?.focus();
  }, [replyTo, textarea]);
  const mention = () => {
    if (!e.owner) return;
    const tag = `@${e.owner.slug} `;
    setBody((b) => (b.includes(tag.trim()) ? b : tag + b));
    textarea.current?.focus();
  };
  const post = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    try {
      await api(`/api/entries/${e.id}/comments`, { method: "POST", body: { body_md: body, parent_id: replyTo?.id } });
      setBody("");
      setError(null);
      onCancelReply();
      onPosted();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="space-y-2" onSubmit={post}>
      {replyTo && (
        <div className="muted flex min-w-0 items-center gap-2 text-xs">
          <span className="truncate">
            Replying to {authorName(replyTo)}: “{replyTo.body_md.slice(0, 80)}”
          </span>
          <button type="button" className="shrink-0 hover:underline" onClick={onCancelReply}>
            Cancel
          </button>
        </div>
      )}
      <textarea
        ref={textarea}
        className="input min-h-16"
        placeholder={replyTo ? "Reply…" : e.owner ? `Start a thread, or ask ${e.owner.name} for a change…` : "Start a thread…"}
        value={body}
        onChange={(ev) => setBody(ev.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey) && body.trim()) ev.currentTarget.form?.requestSubmit();
        }}
      />
      <ErrorNote error={error} />
      <div className="flex items-center gap-2">
        {e.owner && (
          <button type="button" className="btn px-2.5 py-1 text-xs" onClick={mention} title="Mention the owner: it lands in its inbox">
            @{e.owner.slug}
          </button>
        )}
        <button type="button" className="btn ml-auto px-2.5 py-1 text-xs" onClick={onRate}>
          ★ Rate
        </button>
        <button className="btn btn-primary" disabled={busy || !body.trim()}>
          Comment
        </button>
      </div>
    </form>
  );
}

/** What happened besides the discussion: releases, doc revisions, ratings, owner changes. Collapsed by default. */
function Activity({ e }: { e: IdeaDetail }) {
  const items = [...e.timeline].reverse().filter((t) => t.type !== "comment");
  const builds = useMemo(() => new Map(e.builds.map((b) => [b.id, b])), [e.builds]);
  if (!items.length && !e.runs.length) return null;
  const docTitle = (p?: string) => e.docs.find((d) => d.path === (p ?? "index"))?.title ?? p ?? "Overview";
  return (
    <details className="card p-4">
      <summary className="cursor-pointer font-semibold">
        Activity <span className="muted text-xs font-normal">{items.length}</span>
      </summary>
      <ol className="mt-2 space-y-1.5 text-sm">
        {items.map((t) => (
          <li key={`${t.type}:${t.id}`} className="flex min-w-0 flex-wrap items-center gap-x-2">
            <span className="muted mono w-16 shrink-0 text-xs" title={absTime(t.at)}>
              {timeAgo(t.at)}
            </span>
            {t.type === "spec_revision" ? (
              <span className="min-w-0 break-words">
                <b className="font-medium">{t.author === "human" ? "You" : t.author}</b> revised {docTitle(t.doc)}: {t.note}
              </span>
            ) : t.type === "release" || t.type === "build" ? (
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <Link className="font-medium hover:underline" to={`/ideas/${e.slug}/builds/${t.id}`}>
                  {t.type === "release" ? "Release" : "Build"} {shortId(t.id)}
                </Link>
                <RunStatus status={t.status} />
                <QaBadge pass={t.qa_pass} />
                {builds.get(t.id) && <ModelHarness model={builds.get(t.id)!.model} harness={builds.get(t.id)!.harness} />}
              </span>
            ) : t.type === "rating" ? (
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <b className="font-medium">You</b> rated <Stars n={t.stars} /> <StateLabel state={t.state} /> <span className="break-words">{t.note}</span>
              </span>
            ) : t.type === "owner_released" ? (
              <span className="min-w-0 break-words">
                <b className="font-medium">{t.author}</b> released ownership{t.note ? `: ${t.note}` : ""}
              </span>
            ) : t.type === "feedback" ? (
              <span className="min-w-0 break-words">
                <b className="font-medium">You</b> {t.vote > 0 ? "liked" : "disliked"} it{t.reason ? `: ${t.reason}` : ""}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
      {e.runs.length > 0 && (
        <>
          <h3 className="mt-3 mb-1 text-sm font-semibold">Agent sessions</h3>
          <ul className="space-y-1 text-sm">
            {e.runs.slice(0, 10).map((r) => (
              <li key={r.id}>
                <Link to={`/runs/${r.id}`} className="flex min-w-0 items-center gap-2 hover:underline">
                  <RunStatus status={r.status} />
                  <span className="capitalize">{r.kind}</span>
                  <span className="muted truncate">{r.agent_slug}</span>
                  <span className="muted ml-auto shrink-0 text-xs">{duration(r.duration_ms)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}

function RelatedPanel({ e }: { e: IdeaDetail }) {
  const groups = new Map<string, typeof e.related>();
  for (const r of e.related) groups.set(r.label, [...(groups.get(r.label) ?? []), r]);
  return (
    <section className="card p-4" aria-label="Related">
      <h2 className="label">Related</h2>
      {groups.size === 0 ? (
        <p className="muted text-sm">None yet.</p>
      ) : (
        <div className="space-y-2.5">
          {[...groups].map(([label, rs]) => (
            <div key={label}>
              <p className="muted text-xs">{label}</p>
              <ul className="space-y-1">
                {rs.map((r) => (
                  <li key={r.direction + r.relation + r.slug} className="flex min-w-0 items-center gap-1.5 text-sm" title={r.note || r.pitch || undefined}>
                    {r.title ? (
                      <>
                        <Link to={entryPath(r.slug)} className="min-w-0 truncate hover:underline">
                          {r.title}
                        </Link>
                        {r.kind && <KindBadge kind={r.kind} small />}
                      </>
                    ) : (
                      <span className="min-w-0 truncate">
                        {r.slug} <span className="muted text-xs">(no entry yet)</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function SidePanel({ e, onChange }: { e: IdeaDetail; onChange: () => void }) {
  const [params, setParams] = useSearchParams();
  const tags = plainTags(e.tags);
  const area = e.tags.find((t) => t.startsWith("area/"));
  const openDoc = (p: string) => {
    const next = new URLSearchParams(params);
    if (p === "index") next.delete("doc");
    else next.set("doc", p);
    next.delete("rev");
    next.delete("history");
    setParams(next, { replace: true });
  };
  return (
    <section className="card space-y-4 p-4">
      <div>
        <h2 className="label">Tags</h2>
        <div className="flex flex-wrap gap-1.5 text-sm">
          {area && (
            <Link to={`/?area=${encodeURIComponent(area.slice(5))}`} className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs hover:underline dark:bg-zinc-800">
              #{area}
            </Link>
          )}
          {tags.map((t) => (
            <Link key={t} to={`/?tag=${encodeURIComponent(t)}`} className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs hover:underline dark:bg-zinc-800">
              #{t}
            </Link>
          ))}
        </div>
      </div>
      {e.kind === "idea" && <OwnerControl e={e} onChange={onChange} />}
      <div>
        <h2 className="label">Docs</h2>
        <ul className="space-y-0.5 text-sm">
          {e.docs.map((d) => (
            <li key={d.path}>
              <button className="mono text-left text-xs hover:underline" onClick={() => openDoc(d.path)}>
                {d.path}.md
              </button>
            </li>
          ))}
        </ul>
        {e.assets.length > 0 && <p className="muted mt-1 text-xs">{e.assets.length} asset{e.assets.length > 1 ? "s" : ""}</p>}
      </div>
      <ArchiveButton e={e} onChange={onChange} />
    </section>
  );
}

function OwnerControl({ e, onChange }: { e: IdeaDetail; onChange: () => void }) {
  const agents = useApi<Agent[]>("/api/agents");
  const residents = (agents.data ?? []).filter((a) => a.role === "resident");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setOwner = async (slug: string) => {
    setBusy(true);
    try {
      await api(`/api/ideas/${e.id}/owner`, { method: "PUT", body: { agent: slug || null } });
      setError(null);
      onChange();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <label className="label" htmlFor="owner-select">
        Owner
      </label>
      {e.owner && (
        <Link to={`/agents/${e.owner.slug}`} className="mb-1.5 flex min-w-0 items-center gap-2 hover:underline">
          <Avatar slug={e.owner.slug} name={e.owner.name} size="sm" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">{e.owner.name}</span>
            <ModelHarness model={e.owner.model} harness={e.owner.harness} />
          </span>
        </Link>
      )}
      <select id="owner-select" className="input" value={e.owner?.slug ?? ""} disabled={busy || !agents.data} onChange={(ev) => void setOwner(ev.target.value)}>
        <option value="">No owner · claimable</option>
        {e.owner && !residents.some((r) => r.slug === e.owner!.slug) && <option value={e.owner.slug}>{e.owner.name}</option>}
        {residents.map((r) => (
          <option key={r.id} value={r.slug}>
            {r.name} · {r.model} × {r.harness}
            {r.enabled ? "" : " (disabled)"}
          </option>
        ))}
      </select>
      <ErrorNote error={error} />
    </div>
  );
}

function ArchiveButton({ e, onChange }: { e: IdeaDetail; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const archived = e.status === "archived";
  const toggle = async () => {
    if (!archived && !confirm(`Archive "${e.title}"?${e.owner ? " Its owner stops working on it." : ""}`)) return;
    setBusy(true);
    try {
      await api(`/api/entries/${e.id}`, { method: "PATCH", body: { status: archived ? (e.kind === "idea" ? "captured" : "active") : "archived" } });
      onChange();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button className="btn w-full" disabled={busy} onClick={() => void toggle()}>
      {archived ? "Restore" : "Archive"}
    </button>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Avatar, ErrorNote, Markdown, ModelHarness, Pill, QaBadge, RunStatus, StatusBadge } from "../components.tsx";
import {
  ACTIVE_BUILD,
  api,
  ETHO_URL,
  type Agent,
  type Build,
  type Comment,
  type IdeaDetail,
  type Meta,
  type SpecRevision,
  type TimelineEntry,
} from "../lib/api.ts";
import { usePageActions, useTrail } from "../lib/chrome.tsx";
import { diffLines, diffStat } from "../lib/diff.ts";
import { absTime, cost, duration, shortId, timeAgo } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";
import { QaDetails, ReviewBadge } from "./qa.tsx";

/** The idea as a reading surface (§1A): what its owner produced, in time order, plus the human's few signals. */
export function IdeaPage() {
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "spec" ? "spec" : "timeline";
  const detail = useApi<IdeaDetail>(`/api/ideas/${encodeURIComponent(slug ?? "")}`);
  const meta = useApi<Meta>("/api/meta");
  const idea = detail.data;
  const composer = useRef<HTMLTextAreaElement>(null);

  useTitle(idea?.title ?? slug);
  useTrail([
    { label: "Ideas", to: "/" },
    { label: idea?.title ?? slug ?? "", title: idea?.slug },
  ]);
  const demo = idea ? currentDemo(idea.builds) : null;
  usePageActions(
    [
      ...(demo?.preview_url ? [{ label: "Open demo", onSelect: () => window.open(demoUrl(demo.preview_url!, meta.data), "_blank", "noopener") }] : []),
      { label: "Comment", onSelect: () => composer.current?.focus() },
    ],
    [demo?.preview_url, meta.data],
  );

  // Poll while a release is in QA, so its result shows up without a reload.
  const active = Boolean(idea?.builds.some((b) => ACTIVE_BUILD.includes(b.status)));
  useEffect(() => {
    if (!active) return;
    const t = setInterval(detail.reload, 4000);
    return () => clearInterval(t);
  }, [active, detail.reload]);

  if (detail.error) return <ErrorNote error={detail.error} />;
  if (!idea) return <p className="muted">Loading…</p>;

  const setTab = (t: "timeline" | "spec") => {
    const next = new URLSearchParams(params);
    if (t === "spec") next.set("tab", "spec");
    else next.delete("tab");
    setParams(next, { replace: true });
  };

  return (
    <div className="space-y-5">
      <IdeaHeader idea={idea} />
      {idea.status === "proposed" && <ProposalBanner idea={idea} onDone={detail.reload} />}
      <DemoPanel idea={idea} build={demo} meta={meta.data} />
      <FeedbackBar idea={idea} onDone={detail.reload} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-3">
          <div role="tablist" aria-label="Idea sections" className="flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
            <TabButton active={tab === "timeline"} onClick={() => setTab("timeline")}>
              Timeline <span className="muted text-xs">{idea.timeline.length}</span>
            </TabButton>
            <TabButton active={tab === "spec"} onClick={() => setTab("spec")}>
              Spec <span className="muted text-xs">{idea.spec_revisions.length ? `rev ${idea.spec_revisions.length}` : ""}</span>
            </TabButton>
          </div>
          {tab === "timeline" ? (
            <>
              <Composer idea={idea} textarea={composer} onPosted={detail.reload} />
              <Timeline idea={idea} />
            </>
          ) : (
            <SpecView idea={idea} />
          )}
        </div>
        <aside className="min-w-0 space-y-5">
          <Decisions idea={idea} onChange={detail.reload} />
          <ActivityPanel idea={idea} />
        </aside>
      </div>
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium ${
        active ? "border-indigo-500 text-zinc-900 dark:text-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"
      }`}
    >
      {children}
    </button>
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

function IdeaHeader({ idea }: { idea: IdeaDetail }) {
  return (
    <header className="flex flex-wrap items-start gap-3">
      <div className="min-w-0 flex-[1_1_20rem]">
        <h1 className="text-xl font-semibold tracking-tight break-words">{idea.title}</h1>
        {idea.summary && <p className="muted mt-1">{idea.summary}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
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
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
        <StatusBadge status={idea.status} />
        {idea.owner ? (
          <Link to={`/agents/${idea.owner.slug}`} className="flex min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <Avatar slug={idea.owner.slug} name={idea.owner.name} />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{idea.owner.name}</span>
              <ModelHarness model={idea.owner.model} harness={idea.owner.harness} />
            </span>
          </Link>
        ) : (
          <span className="muted text-sm">No owner</span>
        )}
      </div>
    </header>
  );
}

function ProposalBanner({ idea, onDone }: { idea: IdeaDetail; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approve = async () => {
    setBusy(true);
    try {
      await api(`/api/ideas/${idea.id}/feedback`, { method: "POST", body: { vote: 1, reason: reason || "approved" } });
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card space-y-2 border-amber-300 bg-amber-50 p-3 dark:border-amber-700/60 dark:bg-amber-950/30">
      <p className="text-sm">
        <span className="font-medium">Proposal</span>
        {idea.proposed_by && (
          <>
            {" "}
            by{" "}
            <Link className="underline" to={`/agents/${idea.proposed_by.slug}`}>
              {idea.proposed_by.slug}
            </Link>
          </>
        )}
        . A 👍 approves it and makes the proposer its owner; comment to ask for changes first.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input className="input sm:flex-1" placeholder="Why approve? (optional)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        <button className="btn btn-primary" disabled={busy} onClick={() => void approve()}>
          👍 Approve Proposal
        </button>
      </div>
      <ErrorNote error={error} />
    </section>
  );
}

function DemoPanel({ idea, build: b, meta }: { idea: IdeaDetail; build: Build | null; meta: Meta | null }) {
  const [qaOpen, setQaOpen] = useState(false);
  const [embed, setEmbed] = useState(true);
  if (!b) {
    return (
      <section className="card p-4">
        <h2 className="font-semibold">Demo</h2>
        <p className="muted mt-1 text-sm">{idea.owner ? `No release yet. ${idea.owner.name} releases a demo when it is ready.` : "No release yet."}</p>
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
        <Link className="muted mono text-xs hover:underline" to={`/ideas/${idea.slug}/builds/${b.id}`} title={`${b.id} · ${absTime(b.created_at)}`}>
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
          <QaDetails base={`/demos/${idea.slug}/${b.id}/__qa/`} report={b.qa_report_json} />
        </div>
      )}
      {live && embed && url && (
        <iframe
          title={`${idea.title} demo`}
          src={url}
          loading="lazy"
          // Same-origin only when the demo is on its own origin (the gate's cookie must reach its assets); on the app
          // origin it stays opaque, so model-written HTML can never reach /api (.ea/docs/platform.md, Access).
          sandbox={`allow-scripts allow-forms allow-modals allow-popups allow-downloads${url.startsWith("http") ? " allow-same-origin" : ""}`}
          className="block h-[50vh] max-h-[40rem] min-h-72 sm:h-[60vh] w-full border-t border-zinc-200 bg-white dark:border-zinc-800"
        />
      )}
    </section>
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
      </div>
      <input
        className="input sm:flex-1"
        placeholder={idea.owner ? `Why? ${idea.owner.name} reads this` : "Why? (a short reason)"}
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
      />
      <ErrorNote error={error} />
    </section>
  );
}

function Composer({ idea, textarea, onPosted }: { idea: IdeaDetail; textarea: React.RefObject<HTMLTextAreaElement | null>; onPosted: () => void }) {
  const [params, setParams] = useSearchParams();
  const replyId = params.get("reply");
  const replyTo = replyId ? idea.comments.find((c) => c.id === replyId) ?? null : null;
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clearReply = () => {
    const next = new URLSearchParams(params);
    next.delete("reply");
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (replyTo) textarea.current?.focus();
  }, [replyTo, textarea]);

  const mention = () => {
    if (!idea.owner) return;
    const tag = `@${idea.owner.slug} `;
    setBody((b) => (b.includes(tag.trim()) ? b : tag + b));
    textarea.current?.focus();
  };

  const post = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/ideas/${idea.id}/comments`, { method: "POST", body: { body_md: body, parent_id: replyTo?.id } });
      setBody("");
      setError(null);
      clearReply();
      onPosted();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card space-y-2 p-3" onSubmit={post}>
      {replyTo && (
        <div className="muted flex min-w-0 items-center gap-2 text-xs">
          <span className="truncate">
            Replying to {authorLabel(replyTo)}: “{replyTo.body_md.slice(0, 80)}”
          </span>
          <button type="button" className="shrink-0 hover:underline" onClick={clearReply}>
            Cancel
          </button>
        </div>
      )}
      <textarea
        ref={textarea}
        className="input min-h-20"
        placeholder={idea.owner ? `Comment, or ask ${idea.owner.name} for a change…` : "Comment…"}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && body.trim()) e.currentTarget.form?.requestSubmit();
        }}
      />
      <ErrorNote error={error} />
      <div className="flex items-center gap-2">
        {idea.owner && (
          <button type="button" className="btn px-2.5 py-1 text-xs" onClick={mention} title="Mention the owner: it lands in its inbox">
            @{idea.owner.slug}
          </button>
        )}
        <button className="btn btn-primary ml-auto" disabled={busy || !body.trim()}>
          Comment
        </button>
      </div>
    </form>
  );
}

const authorLabel = (c: Comment) => (c.author_type === "human" ? "you" : (c.agent_name ?? c.agent_slug ?? "agent"));

/** The merged timeline (newest first), each entry enriched from the idea's comments and builds. */
function Timeline({ idea }: { idea: IdeaDetail }) {
  const [, setParams] = useSearchParams();
  const comments = useMemo(() => new Map(idea.comments.map((c) => [c.id, c])), [idea.comments]);
  const builds = useMemo(() => new Map(idea.builds.map((b) => [b.id, b])), [idea.builds]);
  const revs = useMemo(() => [...idea.spec_revisions].reverse(), [idea.spec_revisions]); // oldest first
  const entries = useMemo(() => [...idea.timeline].reverse(), [idea.timeline]);
  const reply = (id: string) => setParams((p) => {
    const next = new URLSearchParams(p);
    next.set("reply", id);
    return next;
  }, { replace: true });

  if (!entries.length) return <p className="muted text-sm">Nothing has happened here yet.</p>;
  return (
    <ol className="space-y-3" aria-label="Timeline">
      {entries.map((e) => (
        <li key={`${e.type}:${e.id}`} id={`t-${e.id}`} className="min-w-0">
          <Entry entry={e} idea={idea} comments={comments} builds={builds} revs={revs} onReply={reply} />
        </li>
      ))}
    </ol>
  );
}

function EntryShell({ who, name, at, label, children }: { who: string; name?: string | null; at: string; label: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3">
      <Avatar slug={who} name={name} size="sm" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          {label}
          <span className="muted" title={absTime(at)}>
            {timeAgo(at)}
          </span>
        </div>
        {children}
      </div>
    </div>
  );
}

function Entry({
  entry: e,
  idea,
  comments,
  builds,
  revs,
  onReply,
}: {
  entry: TimelineEntry;
  idea: IdeaDetail;
  comments: Map<string, Comment>;
  builds: Map<string, Build>;
  revs: SpecRevision[];
  onReply: (id: string) => void;
}) {
  if (e.type === "comment") {
    const c = comments.get(e.id);
    const parent = e.parent_id ? comments.get(e.parent_id) : null;
    const qa = c?.agent_role === "qa";
    const name = c?.author_type === "human" ? "You" : (c?.agent_name ?? e.author);
    return (
      <EntryShell
        who={e.author}
        name={name}
        at={e.at}
        label={
          <>
            {c?.author_type === "agent" && c.agent_slug ? (
              <Link className="text-sm font-semibold hover:underline" to={`/agents/${c.agent_slug}`}>
                {name}
              </Link>
            ) : (
              <span className="text-sm font-semibold">{name}</span>
            )}
            {qa && <Kind tone="violet">QA review</Kind>}
            {c?.agent_slug && c.agent_slug === idea.owner?.slug && <Kind tone="indigo">owner</Kind>}
          </>
        }
      >
        <div className={`mt-1 rounded-lg border p-2.5 ${qa ? "border-violet-200 dark:border-violet-900/60" : "border-zinc-200 dark:border-zinc-800"}`}>
          {parent && (
            <a href={`#t-${parent.id}`} className="muted mb-1 block truncate border-l-2 border-zinc-300 pl-2 text-xs dark:border-zinc-700">
              ↳ {authorLabel(parent)}: {parent.body_md.slice(0, 120)}
            </a>
          )}
          <Markdown text={e.body_md} />
          <div className="mt-1 flex justify-end">
            <button className="muted text-xs hover:underline" onClick={() => onReply(e.id)}>
              Reply
            </button>
          </div>
        </div>
      </EntryShell>
    );
  }
  if (e.type === "spec_revision") {
    const i = revs.findIndex((r) => r.id === e.id);
    return (
      <EntryShell
        who={e.author ?? "human"}
        at={e.at}
        label={
          <>
            <span className="text-sm font-semibold">{e.author === "human" ? "You" : e.author}</span>
            <Kind tone="sky">spec rev {i + 1}</Kind>
          </>
        }
      >
        <p className="mt-0.5 text-sm break-words">{e.note}</p>
        <Link className="muted text-xs hover:underline" to={`?tab=spec&rev=${e.id}`}>
          View diff
        </Link>
      </EntryShell>
    );
  }
  if (e.type === "release" || e.type === "build") {
    const b = builds.get(e.id);
    const review = b?.qa_report_json?.review;
    const who = b?.agent_slug ?? (e.type === "release" ? (idea.owner?.slug ?? "agent") : "builder");
    return (
      <EntryShell
        who={who}
        at={e.at}
        label={
          <>
            <span className="text-sm font-semibold">{e.type === "release" ? "Release" : "Build"}</span>
            <Link className="mono muted hover:underline" to={`/ideas/${idea.slug}/builds/${e.id}`}>
              {shortId(e.id)}
            </Link>
            <RunStatus status={e.status} />
            <QaBadge pass={e.qa_pass} />
            {review && <ReviewBadge review={review} />}
          </>
        }
      >
        <div className="mt-1 rounded-lg border border-zinc-200 p-2.5 text-sm dark:border-zinc-800">
          {b?.rebuild_instructions && <p className="break-words whitespace-pre-line">{b.rebuild_instructions.slice(0, 600)}</p>}
          {review?.verdict?.summary && <p className="muted mt-1 text-xs">QA review: {review.verdict.summary}</p>}
          {b && b.qa_pass === false && b.qa_report_json && b.qa_report_json.failures.length > 0 && (
            <p className="mt-1 text-xs text-rose-700 dark:text-rose-300">{b.qa_report_json.failures.slice(0, 2).join(" · ")}</p>
          )}
          <div className="muted mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
            {b && <ModelHarness model={b.model} harness={b.harness} />}
            {e.git_commit && <span className="mono" title={e.git_commit}>{e.git_commit.slice(0, 7)}</span>}
            {b?.duration_ms && <span>{duration(b.duration_ms)}</span>}
            {b?.cost_usd && <span>{cost(b.cost_usd)}</span>}
            {b?.etho_session_id && (
              <a className="text-indigo-600 underline dark:text-indigo-400" href={`${ETHO_URL}/s/${b.etho_session_id}`} target="_blank" rel="noreferrer">
                etho
              </a>
            )}
          </div>
        </div>
      </EntryShell>
    );
  }
  return (
    <EntryShell
      who="human"
      at={e.at}
      label={
        <>
          <span className="text-sm font-semibold">You</span>
          <span>{e.vote > 0 ? "👍" : "👎"}</span>
        </>
      }
    >
      {e.reason ? <p className="mt-0.5 text-sm break-words">{e.reason}</p> : <p className="muted mt-0.5 text-xs">No reason given.</p>}
    </EntryShell>
  );
}

const KIND_TONE = {
  violet: "bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300",
  indigo: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300",
  sky: "bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300",
};

function Kind({ tone, children }: { tone: keyof typeof KIND_TONE; children: React.ReactNode }) {
  return <span className={`rounded px-1.5 py-0.5 font-medium ${KIND_TONE[tone]}`}>{children}</span>;
}

/** The current spec, its revision history, and the diff of a revision against the one before it. */
function SpecView({ idea }: { idea: IdeaDetail }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get("rev");
  const history = useApi<SpecRevision[]>(idea.spec_revisions.length ? `/api/ideas/${idea.id}/spec-revisions` : null);
  const revs = history.data ?? []; // newest first
  const select = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("rev", id);
    else next.delete("rev");
    setParams(next, { replace: true });
  };
  const i = selected ? revs.findIndex((r) => r.id === selected) : -1;
  const rev = i >= 0 ? revs[i] : null;

  return (
    <div className="space-y-4">
      {rev ? (
        <RevisionDiff rev={rev} prev={revs[i + 1] ?? null} n={revs.length - i} onClose={() => select(null)} />
      ) : (
        <section className="card p-4">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">Current spec</h2>
            {idea.spec_revisions[0] && (
              <span className="muted text-xs">
                rev {idea.spec_revisions.length} · {idea.spec_revisions[0].author_type === "human" ? "you" : idea.spec_revisions[0].agent_slug} ·{" "}
                {timeAgo(idea.spec_revisions[0].created_at)}
              </span>
            )}
          </div>
          {idea.spec_md ? <Markdown text={idea.spec_md} /> : <p className="muted text-sm">No spec yet.</p>}
          <p className="muted mt-3 border-t border-zinc-100 pt-2 text-xs dark:border-zinc-800">
            Only the owner writes the spec. To change it, comment on the timeline{idea.owner ? ` or mention @${idea.owner.slug}` : ""}.
          </p>
        </section>
      )}
      <section className="card p-4">
        <h2 className="mb-2 font-semibold">History</h2>
        {history.error && <p className="muted mb-2 text-xs">Revision bodies are not available from this server, so diffs cannot be shown.</p>}
        {idea.spec_revisions.length === 0 ? (
          <p className="muted text-sm">No revisions yet: the spec is as it was captured.</p>
        ) : (
          <ol className="space-y-1">
            {(revs.length ? revs : idea.spec_revisions).map((r, k, all) => (
              <li key={r.id}>
                <button
                  className={`flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
                    r.id === selected ? "bg-zinc-100 dark:bg-zinc-800" : ""
                  }`}
                  onClick={() => select(r.id === selected ? null : r.id)}
                  aria-pressed={r.id === selected}
                >
                  <span className="mono muted shrink-0 text-xs leading-5">rev {all.length - k}</span>
                  <span className="min-w-0 flex-1 break-words">{r.note}</span>
                  <span className="muted shrink-0 text-xs leading-5" title={absTime(r.created_at)}>
                    {r.author_type === "human" ? "you" : r.agent_slug} · {timeAgo(r.created_at)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function RevisionDiff({ rev, prev, n, onClose }: { rev: SpecRevision; prev: SpecRevision | null; n: number; onClose: () => void }) {
  const [mode, setMode] = useState<"diff" | "rendered">("diff");
  const lines = useMemo(() => diffLines(prev?.body_md ?? "", rev.body_md ?? ""), [prev, rev]);
  const stat = diffStat(lines);
  return (
    <section className="card p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Rev {n}</h2>
        <span className="muted min-w-0 break-words text-sm">{rev.note}</span>
        <span className="text-xs">
          <span className="text-emerald-700 dark:text-emerald-400">+{stat.added}</span> <span className="text-rose-700 dark:text-rose-400">−{stat.removed}</span>
        </span>
        <div className="ml-auto flex gap-2">
          <button className="btn px-2.5 py-1 text-xs" onClick={() => setMode(mode === "diff" ? "rendered" : "diff")}>
            {mode === "diff" ? "Rendered" : "Diff"}
          </button>
          <button className="btn px-2.5 py-1 text-xs" onClick={onClose}>
            Current Spec
          </button>
        </div>
      </div>
      <p className="muted mb-2 text-xs">
        {rev.author_type === "human" ? "You" : rev.agent_slug} · {absTime(rev.created_at)} · {prev ? `against rev ${n - 1}` : "first revision"}
      </p>
      {mode === "rendered" ? (
        <Markdown text={rev.body_md ?? ""} />
      ) : (
        <pre className="mono overflow-x-auto rounded-lg border border-zinc-200 text-xs leading-5 dark:border-zinc-800" aria-label="Spec diff">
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
              <span className="inline-block w-5 select-none pl-1.5 opacity-60">{l.op === "=" ? " " : l.op === "-" ? "−" : "+"}</span>
              <span className="whitespace-pre-wrap break-words">{l.text || " "}</span>
            </div>
          ))}
        </pre>
      )}
    </section>
  );
}

/** The human's decisions: who owns the idea, and whether it is archived. */
function Decisions({ idea, onChange }: { idea: IdeaDetail; onChange: () => void }) {
  const agents = useApi<Agent[]>("/api/agents");
  const residents = (agents.data ?? []).filter((a) => a.role === "resident");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setError(null);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setOwner = (slug: string) => act(() => api(`/api/ideas/${idea.id}/owner`, { method: "PUT", body: { agent: slug || null } }));
  const archived = idea.status === "archived";
  const toggleArchive = () => {
    if (!archived && !confirm(`Archive "${idea.title}"? Its owner stops working on it.`)) return;
    void act(() => api(`/api/ideas/${idea.id}`, { method: "PATCH", body: { status: archived ? "captured" : "archived" } }));
  };
  return (
    <section className="card space-y-3 p-4">
      <h2 className="font-semibold">Decisions</h2>
      <div>
        <label className="label" htmlFor="owner-select">
          Owner
        </label>
        <select id="owner-select" className="input" value={idea.owner?.slug ?? ""} disabled={busy || !agents.data} onChange={(e) => void setOwner(e.target.value)}>
          <option value="">No owner</option>
          {idea.owner && !residents.some((r) => r.slug === idea.owner!.slug) && <option value={idea.owner.slug}>{idea.owner.name}</option>}
          {residents.map((r) => (
            <option key={r.id} value={r.slug}>
              {r.name} · {r.model} × {r.harness}
              {r.enabled ? "" : " (disabled)"}
            </option>
          ))}
        </select>
        <p className="muted mt-1 text-xs">The new owner gets it in its inbox.</p>
      </div>
      <button className="btn w-full" disabled={busy} onClick={toggleArchive}>
        {archived ? "Restore" : "Archive"}
      </button>
      <ErrorNote error={error} />
    </section>
  );
}

function ActivityPanel({ idea }: { idea: IdeaDetail }) {
  if (!idea.runs.length) return null;
  return (
    <section className="card p-4">
      <h2 className="mb-2 font-semibold">Agent Activity</h2>
      <ul className="space-y-1.5 text-sm">
        {idea.runs.slice(0, 10).map((r) => (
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
    </section>
  );
}

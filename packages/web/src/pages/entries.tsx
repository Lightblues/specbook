// Home `/` (specbook-010, .ea/docs/ux.md "Entry list"): search, kind chips, area / stars / state facets, nested tag
// chips, sort, cards or a compact list. Search runs on the server (it reaches docs and the rating note); the
// facets filter the result here, so the counts stay live.
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ErrorNote, Modal, StatusBadge } from "../components.tsx";
import { api, RATING_STATES, STATE_LABEL, type EntryRow, type Idea, type Kind, type RatingState } from "../lib/api.ts";
import { usePageActions } from "../lib/chrome.tsx";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";
import { areaName, Cover, entryPath, KindBadge, plainTags, RatingNote, Stars, StateLabel } from "./entry-ui.tsx";

const KIND_CHIPS: [Kind | "", string][] = [
  ["", "All"],
  ["idea", "Ideas"],
  ["project", "My projects"],
  ["external", "External"],
];
const SORTS: [string, string][] = [
  ["added", "Newest"],
  ["stars", "My rating"],
  ["name", "Name"],
  ["related", "Most related"],
];

const time = (v: string) => new Date(v).getTime() || 0;
const SORTERS: Record<string, (a: EntryRow, b: EntryRow) => number> = {
  added: (a, b) => time(b.added) - time(a.added) || time(b.created_at) - time(a.created_at),
  stars: (a, b) => (b.rating?.stars ?? 0) - (a.rating?.stars ?? 0) || time(b.added) - time(a.added),
  name: (a, b) => a.title.localeCompare(b.title),
  related: (a, b) => b.related - a.related || a.title.localeCompare(b.title),
};

/** Nested tags count for each prefix: agent/harness counts for agent and agent/harness. */
function tagCounts(rows: EntryRow[]): [string, number][] {
  const n = new Map<string, number>();
  for (const r of rows) {
    const seen = new Set<string>();
    for (const t of plainTags(r.tags)) {
      const segs = t.split("/");
      for (let i = 1; i <= segs.length; i++) seen.add(segs.slice(0, i).join("/"));
    }
    for (const k of seen) n.set(k, (n.get(k) ?? 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
const hasTag = (tags: string[], t: string) => tags.some((x) => x === t || x.startsWith(`${t}/`));

export function EntriesPage() {
  const [params, setParams] = useSearchParams();
  const kind = (params.get("kind") ?? "") as Kind | "";
  const area = params.get("area") ?? "";
  const minStars = Number(params.get("stars") ?? 0) || 0;
  const rstate = (params.get("state") ?? "") as RatingState | "";
  const sort = SORTERS[params.get("sort") ?? ""] ? params.get("sort")! : "added";
  const view = params.get("view") === "list" ? "list" : "cards";
  const tags = params.getAll("tag");
  const archived = params.get("archived") === "1";
  const [q, setQ] = useState(params.get("q") ?? "");
  const [creating, setCreating] = useState(false);

  useTitle("Entries");
  usePageActions([{ label: "New entry", onSelect: () => setCreating(true) }], []);

  useEffect(() => {
    const t = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (q.trim()) next.set("q", q.trim());
      else next.delete("q");
      if (next.toString() !== params.toString()) setParams(next, { replace: true });
    }, 250);
    return () => clearTimeout(t);
  }, [q, params, setParams]);

  const query = params.get("q");
  const entries = useApi<EntryRow[]>(`/api/entries${query ? `?q=${encodeURIComponent(query)}` : ""}`);
  const all = useMemo(() => (entries.data ?? []).filter((e) => archived || e.status !== "archived"), [entries.data, archived]);
  const archivedCount = (entries.data ?? []).filter((e) => e.status === "archived").length;

  const facetted = all.filter(
    (e) =>
      (!area || areaName(e.tags) === area) &&
      tags.every((t) => hasTag(e.tags, t)) &&
      (!minStars || (e.rating?.stars ?? 0) >= minStars) &&
      (!rstate || e.rating?.state === rstate),
  );
  const shown = facetted.filter((e) => !kind || e.kind === kind).sort(SORTERS[sort]);
  const proposals = shown.filter((e) => e.status === "proposed");
  const rest = shown.filter((e) => e.status !== "proposed");
  const counts = Object.fromEntries(KIND_CHIPS.map(([k]) => [k, facetted.filter((e) => !k || e.kind === k).length]));
  const areas = [...new Set(all.map((e) => areaName(e.tags)).filter((a): a is string => !!a))].sort();
  const topTags = tagCounts(shown).slice(0, 12);
  for (const t of tags) if (!topTags.some(([x]) => x === t)) topTags.push([t, shown.filter((e) => hasTag(e.tags, t)).length]);

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };
  const toggleTag = (t: string) => {
    const next = new URLSearchParams(params);
    next.delete("tag");
    for (const x of tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t]) next.append("tag", x);
    setParams(next, { replace: true });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <input
          className="input"
          type="search"
          aria-label="Search entries"
          placeholder="Search: title, pitch, my note, docs, tags…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn btn-primary shrink-0" onClick={() => setCreating(true)}>
          + New
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Kind">
        {KIND_CHIPS.map(([k, label]) => (
          <Chip key={k || "all"} on={kind === k} onClick={() => set("kind", k)}>
            {label} <span className="opacity-70">{counts[k]}</span>
          </Chip>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select className="select" aria-label="Area" value={area} onChange={(e) => set("area", e.target.value)}>
          <option value="">All areas</option>
          {areas.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select className="select" aria-label="Minimum rating" value={minStars} onChange={(e) => set("stars", e.target.value === "0" ? "" : e.target.value)}>
          <option value="0">Any rating</option>
          {[5, 4, 3].map((n) => (
            <option key={n} value={n}>
              {"★".repeat(n)} and up
            </option>
          ))}
        </select>
        <select className="select" aria-label="Rating state" value={rstate} onChange={(e) => set("state", e.target.value)}>
          <option value="">Any state</option>
          {RATING_STATES.map((s) => (
            <option key={s} value={s}>
              {STATE_LABEL[s]}
            </option>
          ))}
        </select>
        <select className="select" aria-label="Sort" value={sort} onChange={(e) => set("sort", e.target.value === "added" ? "" : e.target.value)}>
          {SORTS.map(([k, l]) => (
            <option key={k} value={k}>
              Sort: {l}
            </option>
          ))}
        </select>
        <div className="ml-auto flex gap-1.5" role="group" aria-label="View">
          <Chip on={view === "cards"} onClick={() => set("view", "")}>
            Cards
          </Chip>
          <Chip on={view === "list"} onClick={() => set("view", "list")}>
            List
          </Chip>
        </div>
      </div>

      {topTags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Tags">
          <span className="muted mr-0.5 text-xs">Tags</span>
          {topTags.map(([t, n]) => (
            <Chip key={t} small on={tags.includes(t)} onClick={() => toggleTag(t)}>
              #{t} <span className="opacity-70">{n}</span>
            </Chip>
          ))}
        </div>
      )}

      <ErrorNote error={entries.error} />
      {entries.data && shown.length === 0 && (
        <div className="card p-8 text-center">
          <p className="muted">No entries match.</p>
        </div>
      )}

      {proposals.length > 0 && (
        <section className="space-y-2" aria-label="Proposals waiting for approval">
          <h2 className="text-sm font-semibold">
            Waiting for your approval <span className="muted font-normal">{proposals.length}</span>
          </h2>
          <Results rows={proposals} view={view} />
        </section>
      )}
      {rest.length > 0 && (
        <section className="space-y-2" aria-label="Entries">
          {proposals.length > 0 && <h2 className="text-sm font-semibold">Entries</h2>}
          <Results rows={rest} view={view} />
        </section>
      )}
      {archivedCount > 0 && (
        <button className="muted text-xs hover:underline" onClick={() => set("archived", archived ? "" : "1")}>
          {archived ? "Hide archived" : `Show archived (${archivedCount})`}
        </button>
      )}

      {creating && <NewEntryModal onClose={() => setCreating(false)} />}
    </div>
  );
}

function Chip({ on, onClick, small = false, children }: { on: boolean; onClick: () => void; small?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`rounded-full border px-2.5 ${small ? "py-0.5 text-xs" : "py-1 text-[13px]"} ${
        on
          ? "border-indigo-600 bg-indigo-600 text-white dark:border-indigo-500 dark:bg-indigo-600"
          : "border-zinc-200 bg-white hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-600"
      }`}
    >
      {children}
    </button>
  );
}

function Results({ rows, view }: { rows: EntryRow[]; view: "cards" | "list" }) {
  const navigate = useNavigate();
  if (view === "list")
    return (
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="muted border-b border-zinc-200 text-left text-xs dark:border-zinc-800">
              <th className="px-3 py-2 font-medium">Title</th>
              <th className="px-3 py-2 font-medium">Kind</th>
              <th className="px-3 py-2 font-medium">Rating</th>
              <th className="max-md:hidden px-3 py-2 font-medium">State</th>
              <th className="max-md:hidden px-3 py-2 font-medium">Note / pitch</th>
              <th className="max-md:hidden px-3 py-2 font-medium">Added</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr
                key={e.id}
                className="cursor-pointer border-b border-zinc-100 last:border-0 hover:bg-zinc-50 dark:border-zinc-800/60 dark:hover:bg-zinc-800/50"
                onClick={() => navigate(entryPath(e.slug))}
              >
                <td className="max-w-[16rem] px-3 py-2">
                  <Link to={entryPath(e.slug)} className="line-clamp-2 font-medium break-words" onClick={(ev) => ev.stopPropagation()}>
                    {e.title}
                  </Link>
                </td>
                <td className="px-3 py-2">
                  <KindBadge kind={e.kind} />
                </td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <Stars n={e.rating?.stars} />
                </td>
                <td className="max-md:hidden px-3 py-2">
                  <StateLabel state={e.rating?.state} />
                </td>
                <td className="muted max-md:hidden max-w-md px-3 py-2">
                  <span className="line-clamp-2">{e.rating?.note || e.pitch}</span>
                </td>
                <td className="muted max-md:hidden px-3 py-2 whitespace-nowrap">{e.added}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(300px,1fr))]">
      {rows.map((e) => (
        <li key={e.id} className="min-w-0">
          <EntryCard e={e} />
        </li>
      ))}
    </ul>
  );
}

function EntryCard({ e }: { e: EntryRow }) {
  const area = areaName(e.tags);
  const tags = plainTags(e.tags);
  return (
    <Link to={entryPath(e.slug)} className="card flex h-full flex-col transition hover:border-indigo-400 dark:hover:border-indigo-500">
      <Cover slug={e.slug} title={e.title} kind={e.kind} links={e.links} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-3.5 pt-6 pb-3.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <KindBadge kind={e.kind} />
          {e.kind === "idea" || e.status === "proposed" || e.status === "retired" || e.status === "parked" ? <StatusBadge status={e.status} /> : null}
          <StateLabel state={e.rating?.state} />
          <Stars n={e.rating?.stars} />
          {e.live_preview_url && <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">● demo</span>}
        </div>
        <h2 className="line-clamp-2 font-semibold break-words" title={e.title}>
          {e.title}
        </h2>
        <p className="muted line-clamp-3 text-sm break-words">{e.pitch || e.summary || "No pitch yet."}</p>
        <RatingNote note={e.rating?.note} />
        {e.rel?.length > 0 && (
          <div className="flex min-w-0 flex-wrap gap-1">
            {e.rel.map((r) => (
              <span key={r.slug} className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border border-zinc-200 px-2 py-0.5 text-xs dark:border-zinc-800">
                <span className="muted shrink-0">{r.label}</span>
                <span className="truncate">{r.title ?? r.slug}</span>
              </span>
            ))}
          </div>
        )}
        <p className="muted mt-auto pt-1 text-xs break-words">
          {[area, e.added && `added ${e.added}`, e.owner_slug && `owner ${e.owner_slug}`].filter(Boolean).join(" · ")}
          {tags.length > 0 && <> · {tags.map((t) => `#${t}`).join(" ")}</>}
        </p>
      </div>
    </Link>
  );
}

function NewEntryModal({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({ title: "", kind: "idea", pitch: "", area: "", tags: "", url: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const tags = form.tags.split(/[,\s]+/).map((t) => t.trim().replace(/^#/, "")).filter(Boolean);
      if (form.area.trim()) tags.push(`area/${form.area.trim().replace(/^area\//, "")}`);
      const url = form.url.trim();
      const entry = await api<Idea>("/api/entries", {
        method: "POST",
        body: {
          title: form.title,
          kind: form.kind,
          pitch: form.pitch,
          summary: form.pitch,
          tags,
          ...(url ? { source_url: url, links: [{ label: /github\.com/.test(url) ? "Repo" : "Site", url, kind: /github\.com/.test(url) ? "repo" : "try" }] } : {}),
        },
      });
      navigate(entryPath(entry.slug));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal title="New Entry" onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
          <div>
            <label className="label" htmlFor="ne-title">Title</label>
            <input id="ne-title" className="input" value={form.title} onChange={set("title")} required autoFocus />
          </div>
          <div>
            <label className="label" htmlFor="ne-kind">Kind</label>
            <select id="ne-kind" className="input" value={form.kind} onChange={set("kind")}>
              <option value="idea">Idea</option>
              <option value="external">External</option>
              <option value="project">Project</option>
            </select>
          </div>
        </div>
        <div>
          <label className="label" htmlFor="ne-pitch">Pitch</label>
          <input id="ne-pitch" className="input" value={form.pitch} onChange={set("pitch")} placeholder="One sentence: what it is and why it matters" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="ne-area">Area</label>
            <input id="ne-area" className="input" value={form.area} onChange={set("area")} placeholder="agent-infra" />
          </div>
          <div>
            <label className="label" htmlFor="ne-tags">Tags</label>
            <input id="ne-tags" className="input" value={form.tags} onChange={set("tags")} placeholder="agent/harness, demo" />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="ne-url">Link</label>
          <input id="ne-url" className="input" type="url" value={form.url} onChange={set("url")} placeholder="https://…" />
        </div>
        <p className="muted text-xs">Docs are written by the idea's owner, or with `specbook doc put`.</p>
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

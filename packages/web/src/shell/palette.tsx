import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, type Agent, type Build, type Idea } from "../lib/api.ts";
import { shortId, timeAgo } from "../lib/format.ts";
import { SearchIcon } from "./icons.tsx";

// The ⌘K jump palette (pwa skill references/palette.md): All plus one chip per kind, most recent first, every query
// word must match, two-line rows; on a phone a full-screen sheet held on the visual viewport.

type Scope = "all" | "idea" | "build" | "agent";
const SCOPES: { key: Scope; label: string; group: string }[] = [
  { key: "all", label: "All", group: "" },
  { key: "idea", label: "Entries", group: "Recent entries" },
  { key: "build", label: "Builds", group: "Recent builds" },
  { key: "agent", label: "Agents", group: "Agents" },
];
const CAP_ALL = 5;
const CAP_ONE = 50;

interface Row {
  kind: Exclude<Scope, "all">;
  key: string;
  to: string;
  glyph: string;
  title: string;
  meta: string;
  time: string | null;
  hay: string;
}

// Monochrome glyphs that read without colour.
const BUILD_GLYPH: Record<string, string> = { queued: "○", running: "◑", qa: "◑", live: "●", succeeded: "●", failed: "⊘", timeout: "⊘", stopped: "⊘" };
const IDEA_GLYPH: Record<string, string> = { proposed: "◌", captured: "○", debating: "◑", shortlisted: "◈", building: "◑", live: "●", graduated: "●", archived: "⊘", active: "●", parked: "◌", retired: "⊘" };

function rows(ideas: Idea[], builds: Build[], agents: Agent[]): Row[] {
  const out: Row[] = [];
  for (const i of ideas)
    out.push({
      kind: "idea",
      key: i.id,
      to: `/e/${i.slug}`,
      glyph: IDEA_GLYPH[i.status] ?? "○",
      title: i.title,
      meta: `${i.kind ?? "idea"} · ${i.slug} · ${i.status}`,
      time: i.updated_at,
      hay: `${i.kind ?? "idea"} ${i.slug} ${i.title} ${i.pitch ?? ""} ${i.status} ${i.tags.join(" ")}`.toLowerCase(),
    });
  for (const b of builds)
    out.push({
      kind: "build",
      key: b.id,
      to: `/ideas/${b.idea_slug}/builds/${b.id}`,
      glyph: BUILD_GLYPH[b.status] ?? "○",
      title: `${b.idea_title ?? b.idea_slug} — ${b.model}`,
      meta: `${shortId(b.id)} · ${b.harness}/${b.profile} · ${b.status}`,
      time: b.created_at,
      hay: `build ${b.id} ${b.idea_slug} ${b.idea_title} ${b.model} ${b.harness} ${b.profile} ${b.status}`.toLowerCase(),
    });
  for (const a of agents)
    out.push({
      kind: "agent",
      key: a.id,
      to: `/agents/${a.slug}`,
      glyph: a.enabled ? "●" : "○",
      title: a.name,
      meta: `${a.slug} · ${a.role} · ${a.model || "no model"}`,
      time: a.updated_at,
      hay: `agent ${a.slug} ${a.name} ${a.role} ${a.model} ${a.harness} ${a.profile}`.toLowerCase(),
    });
  return out;
}

export function Palette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [scope, setScope] = useState<Scope>("all");
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [data, setData] = useState<{ ideas: Idea[]; builds: Build[]; agents: Agent[] } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  // Fresh lists on every open; they are small (ideas ≤ 200, builds ≤ 100, agents a handful).
  useEffect(() => {
    if (!open) return;
    let alive = true;
    void Promise.all([api<Idea[]>("/api/entries?limit=500"), api<Build[]>("/api/builds?limit=100"), api<Agent[]>("/api/agents")])
      .then(([ideas, builds, agents]) => alive && setData({ ideas, builds, agents }))
      .catch(() => {});
    requestAnimationFrame(() => input.current?.focus());
    return () => {
      alive = false;
      setScope("all");
      setQ("");
      setActive(0);
    };
  }, [open]);

  // Hold the phone sheet on the visual viewport: iOS pans rather than resizes for the keyboard.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!open || !vv) return;
    const sync = () => {
      sheet.current?.style.setProperty("--sheet-top", `${vv.offsetTop}px`);
      sheet.current?.style.setProperty("--sheet-height", `${vv.height}px`);
    };
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, [open]);

  const groups = useMemo(() => {
    if (!data) return [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const all = rows(data.ideas, data.builds, data.agents)
      .filter((r) => words.every((w) => r.hay.includes(w)))
      .sort((a, b) => (b.time ?? "").localeCompare(a.time ?? ""));
    const kinds = scope === "all" ? SCOPES.slice(1) : SCOPES.filter((s) => s.key === scope);
    return kinds
      .map((s) => ({ label: s.group, items: all.filter((r) => r.kind === s.key).slice(0, scope === "all" ? CAP_ALL : CAP_ONE) }))
      .filter((g) => g.items.length);
  }, [data, q, scope]);
  const flat = groups.flatMap((g) => g.items);

  useEffect(() => setActive(0), [q, scope]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  const go = (r: Row | undefined) => {
    if (!r) return;
    onClose();
    void navigate(r.to);
  };
  const cycle = (dir: 1 | -1) => {
    const i = SCOPES.findIndex((s) => s.key === scope);
    setScope(SCOPES[(i + dir + SCOPES.length) % SCOPES.length].key);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Tab") {
      e.preventDefault();
      cycle(e.shiftKey ? -1 : 1);
      input.current?.focus();
    } else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, flat.length - 1));
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(flat[active]);
    }
  };

  let index = -1;
  return (
    <div className="fixed inset-0 z-[60]" onKeyDownCapture={onKey}>
      <div className="absolute inset-0 hidden bg-black/40 md:block" onClick={onClose} />
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label="Jump to"
        className="absolute inset-x-0 flex flex-col overflow-hidden bg-zinc-50 max-md:top-[var(--sheet-top,0px)] max-md:h-[var(--sheet-height,100dvh)] max-md:pt-[env(safe-area-inset-top)] md:left-1/2 md:top-[12vh] md:w-[600px] md:-translate-x-1/2 md:rounded-lg md:border md:border-zinc-200 md:bg-white md:shadow-2xl dark:bg-zinc-950 md:dark:border-zinc-800 md:dark:bg-zinc-900"
      >
        <div className="pad-x flex items-center gap-2 border-b border-zinc-200 py-2 md:px-3 dark:border-zinc-800">
          <SearchIcon className="h-4 w-4 shrink-0 text-zinc-400" />
          <div className="relative min-w-0 flex-1">
            <input
              ref={input}
              className="w-full bg-transparent py-1.5 pr-7 text-base outline-none placeholder:text-zinc-400 md:text-sm"
              placeholder="Jump to an idea, build or agent…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search"
              autoComplete="off"
              spellCheck={false}
            />
            {q && (
              <button
                className="absolute right-0 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full text-zinc-400 hover:text-zinc-700"
                aria-label="Clear"
                onMouseDown={(e) => (e.preventDefault(), setQ(""))}
              >
                ×
              </button>
            )}
          </div>
          <button className="text-sm text-indigo-600 md:hidden dark:text-indigo-400" onClick={onClose}>
            Cancel
          </button>
          <kbd className="mono hidden rounded border border-zinc-200 px-1.5 text-[11px] text-zinc-400 md:inline dark:border-zinc-700">esc</kbd>
        </div>
        <div className="pad-x flex gap-2 py-3 md:px-3 md:py-2">
          {SCOPES.map((s) => (
            <button
              key={s.key}
              className={`h-8 rounded-full px-3 text-sm md:h-7 md:text-xs ${scope === s.key ? "bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900" : "bg-zinc-200/70 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"}`}
              onMouseDown={(e) => (e.preventDefault(), setScope(s.key), input.current?.focus())}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)] md:max-h-[420px] md:flex-none" role="listbox">
          {!data && <p className="px-4 py-6 text-center text-zinc-500">Loading…</p>}
          {data && !flat.length && <p className="px-4 py-6 text-center text-zinc-500">No matches.</p>}
          {groups.map((g) => (
            <div key={g.label} className="pb-1">
              <div className="pad-x pt-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-500 md:px-3">{g.label}</div>
              {g.items.map((r) => {
                index++;
                const i = index;
                return (
                  <button
                    key={r.key}
                    data-index={i}
                    role="option"
                    aria-selected={i === active}
                    className={`pad-x flex w-full items-start gap-2.5 py-2 text-left md:px-3 ${i === active ? "bg-zinc-100 dark:bg-zinc-800" : ""}`}
                    onMouseMove={() => setActive(i)}
                    onClick={() => go(r)}
                  >
                    <span className="mono mt-0.5 w-3 shrink-0 text-zinc-500" aria-hidden>
                      {r.glyph}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{r.title}</span>
                      <span className="mono flex gap-2 text-xs text-zinc-500">
                        <span className="min-w-0 flex-1 truncate">{r.meta}</span>
                        {r.time && <span className="shrink-0">{timeAgo(r.time)}</span>}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="mono hidden border-t border-zinc-200 px-3 py-1.5 text-[11px] text-zinc-500 md:block dark:border-zinc-800">
          ↑↓ select · ↵ open · esc close · ⇥ switch tab
        </div>
      </div>
    </div>
  );
}

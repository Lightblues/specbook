import { marked } from "marked";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ETHO_URL, type IdeaStatus } from "./lib/api.ts";

const STATUS_STYLE: Record<IdeaStatus, string> = {
  proposed: "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300",
  captured: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  debating: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  shortlisted: "bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300",
  building: "bg-violet-100 text-violet-800 dark:bg-violet-500/15 dark:text-violet-300",
  live: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
  graduated: "bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300",
  archived: "bg-zinc-200 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-500",
};

export function StatusBadge({ status }: { status: string }) {
  const cls = STATUS_STYLE[status as IdeaStatus] ?? "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300";
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium capitalize ${cls}`}>{status}</span>;
}

const RUN_STYLE: Record<string, string> = {
  queued: "text-zinc-500",
  running: "text-sky-600 dark:text-sky-400",
  qa: "text-violet-600 dark:text-violet-400",
  live: "text-emerald-600 dark:text-emerald-400",
  succeeded: "text-emerald-600 dark:text-emerald-400",
  failed: "text-rose-600 dark:text-rose-400",
  timeout: "text-rose-600 dark:text-rose-400",
  stopped: "text-zinc-500",
};

export function RunStatus({ status }: { status: string }) {
  return <span className={`text-xs font-semibold uppercase tracking-wide ${RUN_STYLE[status] ?? ""}`}>{status}</span>;
}

export function Pill({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex rounded-md bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
      {children}
    </span>
  );
}

marked.setOptions({ gfm: true, breaks: false });

/** Renders markdown with raw HTML escaped (agent and scraped text is untrusted). */
export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const html = useMemo(() => {
    const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const out = marked.parse(escaped, { async: false });
    // Drop javascript: links the markdown itself may carry.
    return out.replace(/href="\s*javascript:[^"]*"/gi, 'href="#"');
  }, [text]);
  return <div className={`prose-md break-words ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">
      {error}
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-[10vh]" onClick={onClose}>
      <div className="card w-full max-w-xl p-5 shadow-xl" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button className="muted text-xl leading-none hover:text-zinc-900 dark:hover:text-zinc-100" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("specbook-theme", next ? "dark" : "light");
    setDark(next);
  };
  return { dark, toggle };
}

export function QaBadge({ pass }: { pass: boolean | null }) {
  if (pass === null || pass === undefined) return <span className="muted text-xs">—</span>;
  return pass ? (
    <span className="inline-flex rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300">
      QA Pass
    </span>
  ) : (
    <span className="inline-flex rounded-full bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-800 dark:bg-rose-500/15 dark:text-rose-300">QA Fail</span>
  );
}

export function EthoLink({ id }: { id: string | null }) {
  if (!id) return <span className="muted">—</span>;
  return (
    <a className="text-indigo-600 underline dark:text-indigo-400" href={`${ETHO_URL}/s/${id}`} target="_blank" rel="noreferrer">
      etho
    </a>
  );
}

const AVATAR_TONES = [
  "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300",
  "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
  "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300",
  "bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300",
  "bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
  "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300",
];

/** Initials on a colour picked from the slug, so one agent always looks the same. `human` is "You". */
export function Avatar({ slug, name, size = "md" }: { slug: string; name?: string | null; size?: "sm" | "md" | "lg" }) {
  const human = slug === "human";
  const label = human ? "You" : (name || slug);
  const initials = human
    ? "Y"
    : label
        .split(/[\s\-_]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]!.toUpperCase())
        .join("");
  let h = 0;
  for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const tone = human ? "bg-zinc-200 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200" : AVATAR_TONES[h % AVATAR_TONES.length];
  const dim = size === "sm" ? "h-6 w-6 text-[10px]" : size === "lg" ? "h-12 w-12 text-base" : "h-8 w-8 text-xs";
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${dim} ${tone}`} aria-hidden title={label}>
      {initials || "?"}
    </span>
  );
}

/** `model × harness`: the pair an owner's history measures. */
export function ModelHarness({ model, harness }: { model: string; harness: string }) {
  return (
    <span className="mono text-xs text-zinc-500 dark:text-zinc-400">
      {model || "no model"} × {harness}
    </span>
  );
}

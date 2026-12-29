// The look of an entry (specbook-010, .ea/docs/ux.md and prototype/preview.html): cover, icon, kind, stars, state.
import { Link } from "react-router";
import { STATE_LABEL, type EntryLink, type Kind, type RatingState, type RelatedEntry } from "../lib/api.ts";

/** A stable hue per slug, so an entry without a picture always has the same gradient. */
export const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
export const gradient = (slug: string) => {
  const h = hue(slug);
  return `linear-gradient(135deg, hsl(${h} 55% 55%), hsl(${(h + 60) % 360} 60% 42%))`;
};

const repoOf = (links: EntryLink[] | undefined) => {
  const url = (links ?? []).find((l) => /github\.com\/[^/]+\/[^/?#]+/.test(l.url))?.url;
  const m = url ? /github\.com\/([^/]+)\/([^/?#]+)/.exec(url) : null;
  return m ? { owner: m[1], repo: m[2].replace(/\.git$/, "") } : null;
};

/** The GitHub owner's avatar when there is a repo link. Loaded by the browser, never fetched by the server. */
export const iconUrl = (links: EntryLink[] | undefined) => {
  const r = repoOf(links);
  return r ? `https://github.com/${r.owner}.png?size=64` : null;
};

/** Externals show their repo's social card; own repos are mostly private, so they keep the gradient. */
export const coverUrl = (kind: Kind, links: EntryLink[] | undefined) => {
  const r = kind === "external" ? repoOf(links) : null;
  return r ? `https://opengraph.githubassets.com/1/${r.owner}/${r.repo}` : null;
};

export function Cover({ slug, title, kind, links, big = false }: { slug: string; title: string; kind: Kind; links: EntryLink[]; big?: boolean }) {
  const cover = coverUrl(kind, links);
  const icon = iconUrl(links);
  return (
    <div
      className={`relative bg-cover bg-center ${cover ? "aspect-[2/1]" : big ? "h-28" : "h-24"} ${big ? "max-w-xl rounded-lg" : "rounded-t-lg"}`}
      style={{ backgroundImage: `${cover ? `url('${cover}'), ` : ""}${gradient(slug)}` }}
    >
      {icon ? (
        <img src={icon} alt="" loading="lazy" className="absolute -bottom-3.5 left-3 h-9 w-9 rounded-lg border-2 border-white bg-white dark:border-zinc-900 dark:bg-zinc-900" />
      ) : (
        <span
          aria-hidden
          className="absolute -bottom-3.5 left-3 flex h-9 w-9 items-center justify-center rounded-lg border-2 border-white text-base font-bold text-white dark:border-zinc-900"
          style={{ background: gradient(slug) }}
        >
          {[...title][0]?.toUpperCase() ?? "?"}
        </span>
      )}
    </div>
  );
}

const KIND_STYLE: Record<Kind, string> = {
  idea: "text-violet-700 border-violet-300 dark:text-violet-300 dark:border-violet-500/50",
  project: "text-teal-700 border-teal-300 dark:text-teal-300 dark:border-teal-500/50",
  external: "text-amber-700 border-amber-300 dark:text-amber-400 dark:border-amber-500/50",
};

export function KindBadge({ kind, small = false }: { kind: Kind; small?: boolean }) {
  return (
    <span className={`inline-flex rounded border px-1.5 font-semibold tracking-wide uppercase ${small ? "text-[9px]" : "text-[10.5px]"} ${KIND_STYLE[kind] ?? ""}`}>
      {kind}
    </span>
  );
}

export function Stars({ n, label }: { n: number | null | undefined; label?: string }) {
  if (!n) return null;
  return (
    <span className="text-[13px] tracking-[1px] text-amber-500" aria-label={label ?? `${n} of 5 stars`} title={`${n}/5`}>
      {"★".repeat(n)}
      <span className="text-zinc-300 dark:text-zinc-700">{"★".repeat(5 - n)}</span>
    </span>
  );
}

export function StateLabel({ state }: { state: RatingState | null | undefined }) {
  if (!state) return null;
  return <span className="rounded border border-zinc-300 px-1.5 text-[11.5px] text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">{STATE_LABEL[state] ?? state}</span>;
}

export function RatingNote({ note }: { note: string | null | undefined }) {
  if (!note) return null;
  return <p className="rounded-md bg-zinc-100 px-2 py-1 text-[13px] dark:bg-zinc-800">“{note}”</p>;
}

export function RelationChip({ r }: { r: RelatedEntry }) {
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 truncate rounded-full border border-zinc-200 px-2 py-0.5 text-xs dark:border-zinc-800">
      <span className="muted">{r.label}</span>
      <span className="truncate">{r.title ?? r.slug}</span>
    </span>
  );
}

export const entryPath = (slug: string) => `/e/${encodeURIComponent(slug)}`;

export const LINK_ICON: Record<string, string> = { try: "▶", install: "↓", repo: "⌥", docs: "≡", board: "▦" };

export function EntryLinkTitle({ slug, title }: { slug: string; title: string | null }) {
  return title ? <Link to={entryPath(slug)} className="hover:underline">{title}</Link> : <span>{slug}</span>;
}

/** Tags without the area facet, and the area's value. */
export const plainTags = (tags: string[]) => tags.filter((t) => !t.startsWith("area/"));
export const areaName = (tags: string[]) => tags.find((t) => t.startsWith("area/"))?.slice(5) ?? null;

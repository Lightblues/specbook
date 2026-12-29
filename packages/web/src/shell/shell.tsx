import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { ChromeProvider, type Crumb, type PageAction } from "../lib/chrome.tsx";
import { useUpdateAvailable } from "../lib/version.ts";
import { scrollToTop } from "../lib/viewport.ts";
import { HelpSheet } from "./help.tsx";
import { AgentsIcon, IdeasIcon, MoreIcon, RunsIcon, SearchIcon } from "./icons.tsx";
import { PageMenu } from "./page-menu.tsx";
import { Palette } from "./palette.tsx";
import { Trail } from "./trail.tsx";

const SECTIONS = [
  { to: "/", label: "Entries", icon: IdeasIcon, match: (p: string) => p === "/" || p.startsWith("/e/") || p.startsWith("/ideas") },
  { to: "/runs", label: "Runs", icon: RunsIcon, match: (p: string) => p.startsWith("/runs") },
  { to: "/agents", label: "Agents", icon: AgentsIcon, match: (p: string) => p.startsWith("/agents") },
  { to: "/more", label: "More", icon: MoreIcon, match: (p: string) => p === "/more" || p === "/about", phoneOnly: true },
];

/** A tap on the header's empty space (not a link, button, input or menu) scrolls `main` to the top. */
function onHeaderTap(e: React.MouseEvent) {
  if ((e.target as HTMLElement).closest("a,button,input,select,textarea,[role=menu],[data-trail] a")) return;
  scrollToTop();
}

const editable = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

export function Shell() {
  const [trail, setTrail] = useState<Crumb[] | null>(null);
  const [actions, setActions] = useState<PageAction[] | null>(null);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [typing, setTyping] = useState(false);
  const bridge = useRef<HTMLInputElement>(null);
  const { pathname } = useLocation();
  const stale = useUpdateAvailable();
  const chrome = useMemo(() => ({ setTrail, setActions }), []);

  // The global keys, registered in one place (the help sheet lists the same table: KEYS in help.tsx).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setHelp(false);
        setPalette((p) => !p);
      } else if (e.key === "?" && !e.metaKey && !e.ctrlKey && !palette && !editable(e.target)) {
        e.preventDefault();
        setHelp((h) => !h);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [palette]);

  // Hide the tab bar while a text field has focus (iOS keyboard; only one bar at the bottom).
  useEffect(() => {
    const on = (e: FocusEvent) => setTyping(editable(e.target) && (e.target as HTMLElement) !== bridge.current);
    const off = () => setTyping(false);
    document.addEventListener("focusin", on);
    document.addEventListener("focusout", off);
    return () => {
      document.removeEventListener("focusin", on);
      document.removeEventListener("focusout", off);
    };
  }, []);

  // New route: start at the top.
  useEffect(() => {
    document.getElementById("scroller")?.scrollTo({ top: 0 });
  }, [pathname]);

  const openSearch = useCallback(() => {
    // iOS raises the keyboard only for a focus() inside the tap; the palette focuses its input a frame later.
    bridge.current?.focus();
    setPalette(true);
  }, []);

  const tab = ({ isActive }: { isActive: boolean }) =>
    `relative px-2.5 py-1.5 text-sm font-medium ${isActive ? "text-zinc-900 dark:text-zinc-50 after:absolute after:inset-x-2.5 after:-bottom-[9px] after:h-0.5 after:bg-indigo-600 dark:after:bg-indigo-400" : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"}`;

  return (
    <ChromeProvider value={chrome}>
      <div className="app-shell">
        <header className="shrink-0 border-b border-zinc-200 bg-zinc-50 pt-[env(safe-area-inset-top)] dark:border-zinc-800 dark:bg-zinc-950" onClick={onHeaderTap}>
          <div className="pad-x mx-auto flex h-12 max-w-6xl items-center gap-2">
            <Link to="/" className="mr-2 flex items-center gap-2 font-semibold tracking-tight text-indigo-700 dark:text-indigo-300" aria-label="Specbook home">
              <img src="/icon.svg" alt="" className="h-[22px] w-[22px]" />
              <span className="text-[15px]">Specbook</span>
            </Link>
            <nav className="hidden items-center md:flex" aria-label="Sections">
              {SECTIONS.filter((s) => !s.phoneOnly).map((s) => (
                <NavLink key={s.to} to={s.to} end={s.to === "/"} className={(a) => tab({ isActive: a.isActive || s.match(pathname) })}>
                  {s.label}
                </NavLink>
              ))}
            </nav>
            <div className="ml-auto flex items-center gap-1">
              <button
                className="flex h-9 items-center gap-2 rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 max-md:w-9 max-md:justify-center md:border md:border-zinc-200 md:px-2.5 md:text-sm dark:hover:bg-zinc-800 dark:hover:text-zinc-100 md:dark:border-zinc-800"
                onClick={openSearch}
                aria-label="Search"
              >
                <SearchIcon className="h-[18px] w-[18px] md:h-4 md:w-4" />
                <span className="hidden md:inline">Search</span>
                <kbd className="mono hidden text-[11px] text-zinc-400 md:inline">⌘K</kbd>
              </button>
              <PageMenu actions={actions ?? []} onHelp={() => setHelp(true)} />
            </div>
          </div>
          {trail && trail.length > 0 && (
            <div className="pad-x mx-auto flex h-9 max-w-6xl items-center">
              <Trail crumbs={trail} />
            </div>
          )}
        </header>
        {stale && (
          <div className="pad-x shrink-0 border-b border-indigo-200 bg-indigo-50 py-1.5 text-sm text-indigo-800 dark:border-indigo-800 dark:bg-indigo-800/20 dark:text-indigo-200">
            A new version is available.{" "}
            <button className="font-medium underline" onClick={() => location.reload()}>
              Refresh
            </button>
          </div>
        )}
        <main id="scroller" className="min-h-0 flex-1">
          <div className="pad-x mx-auto max-w-6xl py-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:py-6">
            <Outlet />
          </div>
        </main>
        {!typing && (
          <nav
            className="grid shrink-0 grid-cols-4 border-t border-zinc-200 bg-zinc-50 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] md:hidden dark:border-zinc-800 dark:bg-zinc-950"
            aria-label="Tabs"
          >
            {SECTIONS.map((s) => {
              const active = s.match(pathname);
              return (
                <Link
                  key={s.to}
                  to={s.to}
                  onClick={(e) => {
                    if (active && pathname === s.to) {
                      e.preventDefault();
                      scrollToTop();
                    }
                  }}
                  aria-current={active ? "page" : undefined}
                  className={`flex flex-col items-center gap-0.5 pt-2 pb-1.5 text-[11px] font-medium ${active ? "text-indigo-700 dark:text-indigo-300" : "text-zinc-500"}`}
                >
                  <s.icon className="h-[22px] w-[22px]" />
                  {s.label}
                </Link>
              );
            })}
          </nav>
        )}
      </div>
      {/* Keyboard bridge for iOS: focused inside the search tap, then the palette's input takes over. */}
      <input ref={bridge} aria-hidden tabIndex={-1} className="pointer-events-none fixed left-0 top-0 h-px w-px text-base opacity-0" readOnly />
      <Palette open={palette} onClose={() => setPalette(false)} />
      {help && <HelpSheet onClose={() => setHelp(false)} />}
    </ChromeProvider>
  );
}

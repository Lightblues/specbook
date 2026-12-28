import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useTheme } from "../components.tsx";
import type { PageAction } from "../lib/chrome.tsx";
import { isDesktop, scrollToTop } from "../lib/viewport.ts";
import { MoreIcon } from "./icons.tsx";

/** The header's ⋯: the page's own actions, then what an installed PWA has no browser bar for. Non-modal, so
 *  Back to top's smooth scroll is not cancelled by a scroll lock. */
export function PageMenu({ actions, onHelp }: { actions: PageAction[]; onHelp: () => void }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { dark, toggle } = useTheme();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => (setCopied(false), setOpen(false)), 900);
    return () => clearTimeout(t);
  }, [copied]);

  const phone = open && !isDesktop();
  const canShare = typeof navigator.share === "function";
  const run = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };
  const item = "flex w-full items-center rounded px-2.5 py-2 text-left text-sm hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800 md:py-1.5";
  const sep = <div className="my-1 h-px bg-zinc-200 dark:bg-zinc-800" />;

  return (
    <div className="relative" ref={ref}>
      <button
        className="grid h-9 w-9 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <MoreIcon className="h-5 w-5" />
      </button>
      {open && (
        <div role="menu" className="card absolute right-0 top-full z-50 mt-1 w-52 p-1 shadow-lg">
          {actions.map((a) => (
            <button key={a.label} role="menuitem" className={item} disabled={a.disabled} onClick={run(a.onSelect)}>
              {a.label}
            </button>
          ))}
          {actions.length > 0 && sep}
          {phone && (
            <button role="menuitem" className={item} onClick={run(scrollToTop)}>
              Back to top
            </button>
          )}
          {canShare && (
            <button role="menuitem" className={item} onClick={run(() => void navigator.share({ title: document.title, url: location.href }).catch(() => {}))}>
              Share…
            </button>
          )}
          <button
            role="menuitem"
            className={item}
            onClick={() => void navigator.clipboard?.writeText(location.href).then(() => setCopied(true), () => setOpen(false))}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
          <button role="menuitem" className={item} onClick={run(() => location.reload())}>
            Reload
          </button>
          {sep}
          <button role="menuitem" className={item} onClick={run(toggle)}>
            {dark ? "Light mode" : "Dark mode"}
          </button>
          {!phone && (
            <button role="menuitem" className={item} onClick={run(onHelp)}>
              Keyboard shortcuts
              <kbd className="mono ml-auto text-xs text-zinc-400">?</kbd>
            </button>
          )}
          <button role="menuitem" className={item} onClick={run(() => void navigate("/about"))}>
            About
          </button>
        </div>
      )}
    </div>
  );
}

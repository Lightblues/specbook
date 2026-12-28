/**
 * The app shell fills the visual viewport: iOS does not resize the page for the keyboard, it pans the layout
 * viewport under it, so `fixed` boxes measured against the layout viewport drift while the keyboard is up.
 * The shell takes the visual viewport's height and offset as `--app-height` / `--app-top`; everything inside it
 * is in normal flow, and only `#scroller` scrolls. (Pattern from baton `packages/web/src/lib/viewport.ts`.)
 */
const vv = window.visualViewport;
const root = document.documentElement;

function sync() {
  if (!vv) return;
  root.style.setProperty("--app-height", `${vv.height}px`);
  root.style.setProperty("--app-top", `${vv.offsetTop}px`);
  // With the keyboard down the document has nothing to scroll; a pan iOS left behind would show as a gap.
  if (vv.height >= window.innerHeight - 1 && (window.scrollY || vv.offsetTop)) window.scrollTo(0, 0);
}

sync();
vv?.addEventListener("resize", sync);
vv?.addEventListener("scroll", sync);
window.addEventListener("orientationchange", () => setTimeout(sync, 300));

// Pinch zoom: iOS ignores `user-scalable=no` in Safari, and in some versions in the installed app too.
for (const type of ["gesturestart", "gesturechange"]) document.addEventListener(type, (e) => e.preventDefault(), { passive: false });

/** Tailwind's `md` (index.css): wide and tall, so a phone on its side keeps the phone layout. */
export const DESKTOP_QUERY = "(min-width: 48rem) and (min-height: 30rem)";
export const isDesktop = () => window.matchMedia(DESKTOP_QUERY).matches;

/** The element that scrolls the page's content (the shell's `main`), else the document. */
export function scroller(): HTMLElement {
  return document.getElementById("scroller") ?? (document.scrollingElement as HTMLElement);
}

export function scrollToTop() {
  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  scroller().scrollTo({ top: 0, behavior: smooth ? "smooth" : "auto" });
}

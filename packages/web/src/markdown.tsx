import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { drawMermaid } from "@lightblues/jig/markdown";
import { FillSlots } from "@lightblues/jig/markdown/react";
import { KitRoot, kitRegistry } from "@lightblues/jig/canvas/kit";
import { entryLinkMap, entryText, md } from "./lib/md.ts";

/** The theme of the page: the `dark` class on <html> (useTheme in components.tsx). */
function useThemeKind(): "light" | "dark" {
  const read = (): "light" | "dark" => (document.documentElement.classList.contains("dark") ? "dark" : "light");
  const [kind, setKind] = useState(read);
  useEffect(() => {
    const o = new MutationObserver(() => setKind(read()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => o.disconnect();
  }, []);
  return kind;
}

function MermaidView({ source }: { source: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const kind = useThemeKind();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.textContent = source;
    void drawMermaid(el, source, () => import("mermaid"), { config: { theme: kind === "dark" ? "dark" : "default" } });
  }, [source, kind]);
  return <div ref={ref} className="md-mermaid overflow-x-auto" />;
}

const REGISTRY = { ...kitRegistry, mermaid: (v: { source: string }) => <MermaidView source={v.source} /> };

/**
 * Markdown with raw HTML kept as text. With `slug`, `assets/<name>` resolves to the entry's assets and `<path>.md`
 * links open that doc on the entry page (in-app navigation).
 */
export function Markdown({ text, className = "", slug }: { text: string; className?: string; slug?: string }) {
  const kind = useThemeKind();
  const navigate = useNavigate();
  const doc = useMemo(() => md.renderDocument(entryText(text, slug), { map: entryLinkMap(slug) }), [text, slug]);
  const onClick = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element).closest?.("a[href]");
    const href = a?.getAttribute("href") ?? "";
    if (href.startsWith("/") && !href.startsWith("/api/") && !href.startsWith("/demos/")) {
      e.preventDefault();
      navigate(href);
    }
  };
  return (
    <div className={`prose-md break-words ${className}`} onClick={onClick}>
      <KitRoot kind={kind}>
        <FillSlots doc={doc} registry={REGISTRY} />
      </KitRoot>
    </div>
  );
}

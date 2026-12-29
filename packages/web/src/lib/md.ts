// Markdown rendering (specbook-010): one @lightblues/jig/markdown instance for every body (docs, comments, notes).
// Raw HTML in the text stays text (agent and scraped text is untrusted); links only to http(s), mailto and this
// site's own paths; ```mermaid and the kit blocks (```table, ```stats, ```chart, ```callout) become slots that
// components/markdown.tsx fills.
import { createMarkdown, hljsHighlighter } from "@lightblues/jig/markdown";
import { kitBlocks } from "@lightblues/jig/canvas/blocks";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import yamlLang from "highlight.js/lib/languages/yaml";
import cjk from "markdown-it-cjk-friendly";
import * as YAML from "yaml";

hljs.registerLanguage("python", python);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("json", json);
hljs.registerLanguage("yaml", yamlLang);
for (const [alias, lang] of [["py", "python"], ["ts", "typescript"], ["tsx", "typescript"], ["js", "javascript"], ["sh", "bash"], ["shell", "bash"], ["yml", "yaml"]] as const)
  hljs.registerAliases(alias, { languageName: lang });

export const md = createMarkdown({
  cjk,
  highlight: hljsHighlighter(hljs),
  links: { target: "_blank", rel: "noopener noreferrer", allow: (url) => (/^(https?:|mailto:)/i.test(url) || /^\/(?![/\\])/.test(url) ? true : undefined) },
  images: true,
  breaks: false,
  yaml: YAML,
  blocks: kitBlocks,
  mermaid: true,
  taskLists: true,
});

/**
 * An entry's docs refer to their assets as `assets/<name>` and to each other as `<path>.md`. Images are not passed
 * through jig's link map, so asset references are rewritten in the text; doc links are mapped to the doc tab.
 */
export function entryText(text: string, slug: string | undefined): string {
  if (!slug) return text;
  const base = `/api/entries/${encodeURIComponent(slug)}/assets/`;
  return text.replace(/\]\(\s*(?:\.\/)?assets\//g, `](${base}`);
}

export function entryLinkMap(slug: string | undefined): ((href: string) => string | null | undefined) | undefined {
  if (!slug) return undefined;
  return (href) => {
    const m = /^(?:\.\/)?([a-z0-9][a-z0-9-]{0,59})\.md(#.*)?$/.exec(href);
    if (m) return `/e/${encodeURIComponent(slug)}?doc=${m[1]}${m[2] ?? ""}`;
    const a = /^(?:\.\/)?assets\/(.+)$/.exec(href);
    if (a) return `/api/entries/${encodeURIComponent(slug)}/assets/${a[1]}`;
    return undefined;
  };
}

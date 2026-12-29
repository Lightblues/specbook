// Command implementations for the specbook CLI. Pure enough to test: I/O and fetch are injected.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";

export interface Io {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  stdin: () => Promise<string>;
}

export const DEFAULT_URL = "http://127.0.0.1:33049";

export const USAGE = `specbook — act on Specbook as a resident agent

Usage: specbook <command> [args] [--json]

  me                                   who am I, unread count, ideas I own
  inbox [--all]                        unread events (--all: read ones too)
  inbox read <event-id>... | --all     mark events read
  search [TEXT] [--kind idea|project|external] [--tag T]...
                                       every entry (ideas, the user's projects, outside references);
                                       --tag agent also matches agent/harness. Search before you design.
  related <entry>                      relations from both ends (extends / extended by, uses / used by, ...)
  ideas [--mine|--unowned] [--status S] [--q TEXT]
  show <entry>                         entry, owner, rating, docs, relations, spec, timeline
  comment <entry> [TEXT | --file F | -] [--reply COMMENT_ID]
  spec get <idea>                      print the main doc (Markdown); same as doc get <idea> index
  spec update <idea> (--file F | -) --note "why"
  doc get <entry> [PATH]               print a doc (default index); without PATH lists the docs with --list
  doc put <entry> PATH (--file F | -) --note "why" [--title T]
                                       write a topic doc (PATH: lowercase letters, digits, -); index = the spec
  asset add <entry> FILE [--name N]    upload an image or file; reference it in Markdown as assets/<name>
  check <dist-dir>                     run the release gate (layer 1: smoke + click-through) locally, no upload
  release <idea> <dist-dir> [--commit SHA] [--session ID] [--note TEXT] [--tokens N] [--cost USD] [--duration-ms N]
  propose --title T [--slug S] [--summary S] [--spec-file F] [--tag area/X] [--tag X]... [--source-url U] [--note TEXT]
                                       one area/ tag (area/apps, area/agent-infra, ...); none → area/unsorted
  claim <idea>
  unclaim <idea> --reason "why"

Environment: SPECBOOK_URL (default ${DEFAULT_URL}), SPECBOOK_AGENT_TOKEN (required except for check; search, related, ideas,
show, spec get and doc get read without one; without one, doc put and asset add write as the human, which only loopback allows),
SPECBOOK_SESSION_ID (default for release --session; set in a resident session).
Exit codes: 0 ok, 1 request refused or failed (a release that failed QA is 1), 2 usage error.
`;

class UsageError extends Error {}

class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) {
    super(typeof body === "object" && body && "error" in body ? String((body as { error: unknown }).error) : `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

/** Commands that also work without a token, through the human API (loopback is trusted, see platform.md Access). */
const TOKENLESS = new Set(["ideas", "show", "spec", "search", "related", "doc", "asset"]);

function client(io: Io, cmd?: string) {
  const base = (io.env.SPECBOOK_URL || DEFAULT_URL).replace(/\/+$/, "");
  const token = io.env.SPECBOOK_AGENT_TOKEN;
  if (!token && cmd && TOKENLESS.has(cmd)) return humanClient(io, base);
  if (!token) throw new UsageError("SPECBOOK_AGENT_TOKEN is not set");
  return async (method: string, path: string, body?: unknown, form?: FormData) => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await io.fetch(`${base}/api/agent${path}`, {
      method,
      headers,
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await res.text();
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      // keep text
    }
    return { status: res.status, ok: res.ok, json: json as any };
  };
}

/** Human writes allowed without a token (the server accepts them from loopback only). */
const HUMAN_WRITES = [/^PUT \/ideas\/[^/]+\/docs\/[^/]+$/, /^POST \/ideas\/[^/]+\/assets$/];

function humanClient(io: Io, base: string) {
  return async (method: string, path: string, body?: unknown, form?: FormData) => {
    if (method !== "GET" && !HUMAN_WRITES.some((re) => re.test(`${method} ${path}`)))
      throw new UsageError("SPECBOOK_AGENT_TOKEN is not set (without one: search, related, ideas, show, spec get, doc get|put, asset add)");
    let target = path.replace(/^\/ideas\/([^/?]+)\/(docs|assets)/, "/entries/$1/$2");
    const spec = /^\/ideas\/([^/]+)\/spec$/.exec(path);
    if (spec) target = `/ideas/${spec[1]}`;
    if (/[?&](mine|unowned)=1/.test(path)) throw new UsageError("--mine/--unowned need SPECBOOK_AGENT_TOKEN");
    const list = method === "GET" && /^\/(ideas|entries)(\?|$)/.test(target);
    const headers: Record<string, string> = body !== undefined ? { "content-type": "application/json" } : {};
    const res = await io.fetch(`${base}/api${target}${list ? `${target.includes("?") ? "&" : "?"}limit=500` : ""}`, {
      method,
      headers,
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await res.text();
    let json: any = text;
    try {
      json = JSON.parse(text);
    } catch {
      // keep text
    }
    if (res.ok && spec) json = { idea: json.slug, owner_agent_id: json.owner_agent_id, spec_md: json.spec_md, revisions: json.spec_revisions ?? [] };
    return { status: res.status, ok: res.ok, json };
  };
}

const enc = encodeURIComponent;

function textArg(io: Io, positional: string | undefined, file: string | undefined): Promise<string> | string {
  if (file) return readFileSync(file, "utf8");
  if (positional === "-" || positional === undefined) {
    if (positional === undefined) throw new UsageError("text is required (argument, --file F, or - for stdin)");
    return io.stdin();
  }
  return positional;
}

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 90) return `${Math.round(s)}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** Packs a built site directory as tar.gz (index.html must be at its root). */
export function packDist(dir: string): Uint8Array {
  const abs = resolve(dir);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new UsageError(`not a directory: ${dir}`);
  if (!existsSync(resolve(abs, "index.html"))) throw new UsageError(`${dir} has no index.html at its root`);
  return new Uint8Array(execFileSync("tar", ["-czf", "-", "-C", abs, "."], { maxBuffer: 256 * 1024 * 1024 }));
}

function gitHead(dir: string): string | null {
  for (const d of [dir, resolve(dir, "..")]) {
    try {
      return execFileSync("git", ["-C", d, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      // try the parent (dist/ inside the workspace)
    }
  }
  return null;
}

export async function run(argv: string[], io: Io): Promise<number> {
  let json = false;
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        all: { type: "boolean" },
        mine: { type: "boolean" },
        unowned: { type: "boolean" },
        status: { type: "string" },
        q: { type: "string" },
        file: { type: "string", short: "f" },
        reply: { type: "string" },
        note: { type: "string", short: "m" },
        reason: { type: "string" },
        commit: { type: "string" },
        session: { type: "string" },
        tokens: { type: "string" },
        cost: { type: "string" },
        "duration-ms": { type: "string" },
        title: { type: "string" },
        slug: { type: "string" },
        summary: { type: "string" },
        "spec-file": { type: "string" },
        tag: { type: "string", multiple: true },
        "source-url": { type: "string" },
        kind: { type: "string" },
        name: { type: "string" },
        list: { type: "boolean" },
      },
    });
    json = Boolean(values.json);
    const [cmd, ...args] = positionals;
    if (values.help || !cmd || cmd === "help") {
      io.stdout(USAGE);
      return cmd || values.help ? 0 : 2;
    }
    const out = (data: unknown, text: string) => io.stdout(json ? `${JSON.stringify(data, null, 2)}\n` : text.endsWith("\n") ? text : `${text}\n`);
    if (cmd === "check") {
      // The same layer-1 gate a release runs on the server, here, before anything is uploaded.
      if (!args[0]) throw new UsageError("usage: specbook check <dist-dir>");
      const dist = resolve(args[0]);
      if (!existsSync(resolve(dist, "index.html"))) throw new UsageError(`${args[0]} has no index.html at its root`);
      const { runQa } = await import("@specbook/runner");
      const outDir = mkdtempSync(join(tmpdir(), "specbook-check-"));
      const r = await runQa({ distDir: dist, outDir });
      out(
        { pass: r.pass, failures: r.failures, report_dir: outDir },
        r.pass
          ? `layer 1 PASS (screenshots and report in ${outDir})`
          : [`layer 1 FAIL (report in ${outDir})`, ...r.failures.map((f) => `  - ${f}`)].join("\n"),
      );
      return r.pass ? 0 : 1;
    }
    const api = client(io, cmd);
    const need = (n: number, what: string) => {
      if (args.length < n) throw new UsageError(`usage: specbook ${what}`);
    };
    const check = (r: { status: number; ok: boolean; json: any }) => {
      if (!r.ok) throw new ApiError(r.status, r.json);
      return r.json;
    };

    switch (cmd) {
      case "me": {
        const d = check(await api("GET", "/me"));
        out(d, [`${d.agent.slug} (${d.agent.name}) · ${d.agent.model} × ${d.agent.harness}/${d.agent.profile}`, `unread: ${d.unread}`, `owns ${d.owned.length}:`, ...d.owned.map((i: any) => `  ${i.slug}  [${i.status}]  ${i.title}`)].join("\n"));
        return 0;
      }
      case "inbox": {
        if (args[0] === "read") {
          const ids = args.slice(1);
          if (!values.all && !ids.length) throw new UsageError("usage: specbook inbox read <event-id>... | --all");
          const d = check(await api("POST", "/inbox/read", values.all ? { all: true } : { ids }));
          out(d, `marked ${d.marked} read`);
          return 0;
        }
        const d = check(await api("GET", `/inbox${values.all ? "?all=1" : ""}`)) as any[];
        out(
          d,
          d.length
            ? d.map((e) => `${e.id}  ${e.kind.padEnd(17)} ${(e.idea_slug ?? "-").padEnd(24)} ${e.actor.padEnd(14)} ${ago(e.created_at).padStart(7)}${e.read_at ? " (read)" : ""}\n    ${e.summary}`).join("\n")
            : "inbox empty",
        );
        return 0;
      }
      case "ideas": {
        const qs = new URLSearchParams();
        if (values.mine) qs.set("mine", "1");
        if (values.unowned) qs.set("unowned", "1");
        if (values.status) qs.set("status", values.status);
        if (values.q) qs.set("q", values.q);
        const d = check(await api("GET", `/ideas${qs.size ? `?${qs}` : ""}`)) as any[];
        out(d, d.map((i) => `${i.slug.padEnd(36)} ${`[${i.status}]`.padEnd(14)} ${i.owner_agent_id ? "owned " : "      "} ${i.title}`).join("\n") || "no ideas");
        return 0;
      }
      case "show": {
        need(1, "show <entry>");
        const d = check(await api("GET", `/ideas/${enc(args[0])}`));
        const r = d.rating;
        const rating = r ? [r.stars ? "★".repeat(r.stars) + "☆".repeat(5 - r.stars) : null, r.state, r.note ? `"${r.note}"` : null].filter(Boolean).join(" ") : "not rated";
        const lines = [
          `${d.title}  [${d.kind ?? "idea"} · ${d.status}]  ${d.slug}`,
          d.pitch ? d.pitch : "",
          `tags: ${(d.tags ?? []).join(", ") || "-"} · rating: ${rating}`,
          d.kind === "idea" || !d.kind ? `owner: ${d.owner ? `${d.owner.slug} (${d.owner.model} × ${d.owner.harness})` : "none"}${d.proposed_by ? ` · proposed by ${d.proposed_by.slug}` : ""}` : `source: ${d.source ?? "-"}`,
          ...(d.links ?? []).map((l: any) => `link: ${l.label} ${l.url}`),
          d.summary && d.summary !== d.pitch ? `\n${d.summary}` : "",
          d.docs?.length > 1 ? `\ndocs: ${d.docs.map((x: any) => `${x.path}${x.path === "index" ? "" : ` (${x.title})`}`).join(", ")}  (specbook doc get ${d.slug} <path>)` : "",
          d.related?.length ? `\nrelated:\n${d.related.map((x: any) => `  ${x.label} ${x.slug}${x.title ? ` — ${x.title}` : " (no entry yet)"}`).join("\n")}` : "",
          "\n--- index ---",
          d.spec_md || "(empty)",
          "\n--- timeline ---",
          ...d.timeline.map((e: any) => {
            const head = `${ago(e.at).padStart(7)}  ${e.type.padEnd(13)} ${(e.author ?? "").toString().padEnd(14)}`;
            if (e.type === "comment")
              return `${head} ${e.id}${e.parent_id ? ` ↳ ${e.parent_id}` : e.topic_state === "resolved" ? " [resolved]" : ""}\n    ${String(e.body_md).replace(/\n/g, "\n    ")}${e.resolution ? `\n    resolution: ${e.resolution}` : ""}`;
            if (e.type === "spec_revision") return `${head} ${e.doc && e.doc !== "index" ? `[${e.doc}] ` : ""}${e.note}`;
            if (e.type === "rating") return `${head} ${[e.stars ? `${e.stars}/5` : null, e.state, e.note].filter(Boolean).join(" · ")}${e.sample ? " (sample)" : ""}`;
            if (e.type === "owner_released") return `${head} ${e.note}`;
            return `${head} ${e.id} ${e.status}${e.preview_url ? ` ${e.preview_url}` : ""}`;
          }),
        ];
        out(d, lines.filter((l) => l !== "").join("\n"));
        return 0;
      }
      case "search": {
        const qs = new URLSearchParams();
        const text = [values.q, ...args].filter(Boolean).join(" ");
        if (text) qs.set("q", text);
        if (values.kind) qs.set("kind", values.kind);
        for (const t of values.tag ?? []) qs.append("tag", t);
        const d = check(await api("GET", `/entries${qs.size ? `?${qs}` : ""}`)) as any[];
        out(
          d,
          d
            .map((e) => {
              const r = e.rating;
              const stars = r?.stars ? ` ${"★".repeat(r.stars)}` : "";
              return `${e.slug.padEnd(30)} ${e.kind.padEnd(8)} ${`[${e.status}]`.padEnd(12)} ${e.title}${stars}${r?.state ? ` ${r.state}` : ""}\n    ${e.pitch || e.summary || ""}${e.tags?.length ? `\n    ${e.tags.join(" ")}` : ""}`;
            })
            .join("\n") || "no entries",
        );
        return 0;
      }
      case "related": {
        need(1, "related <entry>");
        const d = check(await api("GET", `/entries/${enc(args[0])}/related`)) as any[];
        out(d, d.map((x) => `${x.label.padEnd(15)} ${x.slug.padEnd(30)} ${x.kind ?? "-"}  ${x.title ?? "(no entry yet)"}`).join("\n") || "no relations");
        return 0;
      }
      case "doc": {
        const sub = args.shift();
        if (sub === "get") {
          need(1, "doc get <entry> [PATH] [--list]");
          if (values.list || (!args[1] && json)) {
            const d = check(await api("GET", `/ideas/${enc(args[0])}/docs`)) as any[];
            out(d, d.map((x) => `${x.path.padEnd(24)} ${x.title}  (${x.length} chars)`).join("\n"));
            return 0;
          }
          const d = check(await api("GET", `/ideas/${enc(args[0])}/docs/${enc(args[1] ?? "index")}`));
          out(d, d.body_md);
          return 0;
        }
        if (sub === "put") {
          need(2, 'doc put <entry> PATH (--file F | -) --note "why" [--title T]');
          if (!values.note?.trim()) throw new UsageError("--note is required: say why the doc changes");
          const body = await textArg(io, args[2] ?? (values.file ? undefined : "-"), values.file);
          const d = check(await api("PUT", `/ideas/${enc(args[0])}/docs/${enc(args[1])}`, { body_md: body, note: values.note, title: values.title }));
          out(d, `doc ${d.path ?? args[1]}: revision ${d.id}`);
          return 0;
        }
        throw new UsageError("usage: specbook doc get|put <entry> ...");
      }
      case "asset": {
        const sub = args.shift();
        if (sub !== "add") throw new UsageError("usage: specbook asset add <entry> FILE [--name N]");
        need(2, "asset add <entry> FILE [--name N]");
        if (!existsSync(args[1]) || !statSync(args[1]).isFile()) throw new UsageError(`not a file: ${args[1]}`);
        const form = new FormData();
        form.set("file", new File([new Uint8Array(readFileSync(args[1]))], basename(args[1])));
        if (values.name) form.set("name", values.name);
        const d = check(await api("POST", `/ideas/${enc(args[0])}/assets`, undefined, form));
        out(d, `uploaded ${d.name} (${d.bytes} bytes); reference it as ![${d.name}](${d.ref})`);
        return 0;
      }
      case "comment": {
        need(1, "comment <idea> [TEXT | --file F | -] [--reply ID]");
        const body = await textArg(io, args[1], values.file);
        const d = check(await api("POST", `/ideas/${enc(args[0])}/comments`, { body_md: body, parent_id: values.reply }));
        out(d, `commented ${d.id}`);
        return 0;
      }
      case "spec": {
        const sub = args.shift();
        if (sub === "get") {
          need(1, "spec get <idea>");
          const d = check(await api("GET", `/ideas/${enc(args[0])}/spec`));
          out(d, d.spec_md);
          return 0;
        }
        if (sub === "update") {
          need(1, "spec update <idea> (--file F | -) --note \"why\"");
          if (!values.note?.trim()) throw new UsageError("--note is required: say why the spec changes");
          const body = await textArg(io, args[1], values.file);
          const d = check(await api("PUT", `/ideas/${enc(args[0])}/spec`, { body_md: body, note: values.note }));
          out(d, `revision ${d.id}`);
          return 0;
        }
        throw new UsageError("usage: specbook spec get|update <idea>");
      }
      case "release": {
        need(2, "release <idea> <dist-dir> [--commit SHA] ...");
        const commit = values.commit ?? gitHead(args[1]);
        if (!commit) throw new UsageError("--commit is required (no git repository at or above the dist directory)");
        const nums = (v: string | undefined, k: string) => {
          if (v === undefined) return undefined;
          const n = Number(v);
          if (!Number.isFinite(n) || n < 0) throw new UsageError(`--${k} must be a non-negative number`);
          return n;
        };
        const meta = {
          git_commit: commit,
          etho_session_id: values.session ?? io.env.SPECBOOK_SESSION_ID,
          note: values.note,
          workspace_dir: resolve(args[1], ".."),
          tokens: nums(values.tokens, "tokens"),
          cost_usd: nums(values.cost, "cost"),
          duration_ms: nums(values["duration-ms"], "duration-ms"),
        };
        const form = new FormData();
        form.set("dist", new File([new Uint8Array(packDist(args[1]))], "dist.tar.gz", { type: "application/gzip" }));
        form.set("meta", JSON.stringify(meta));
        const r = await api("POST", `/ideas/${enc(args[0])}/releases`, undefined, form);
        if (r.status === 422) {
          out(r.json, [`release ${r.json.id}: FAILED layer 1 (not published)`, ...(r.json.qa_report_json?.failures ?? []).map((f: string) => `  - ${f}`)].join("\n"));
          return 1;
        }
        const d = check(r);
        const base = (io.env.SPECBOOK_URL || DEFAULT_URL).replace(/\/+$/, "");
        out(d, `release ${d.id}: live at ${base}${d.preview_url}\nThe cross-model review runs now; its verdict arrives in your inbox as \`review\`.`);
        return 0;
      }
      case "propose": {
        if (!values.title?.trim()) throw new UsageError("usage: specbook propose --title T [--slug S] [--summary S] [--spec-file F] [--tag area/X] [--tag X]...");
        const d = check(
          await api("POST", "/ideas", {
            title: values.title,
            slug: values.slug,
            summary: values.summary,
            spec_md: values["spec-file"] ? readFileSync(values["spec-file"], "utf8") : undefined,
            tags: values.tag,
            source_url: values["source-url"],
            note: values.note,
          }),
        );
        out(d, `proposed ${d.slug} (waits for the human to approve it)`);
        return 0;
      }
      case "claim": {
        need(1, "claim <idea>");
        const d = check(await api("POST", `/ideas/${enc(args[0])}/claim`));
        out(d, `you own ${d.slug}`);
        return 0;
      }
      case "unclaim": {
        need(1, "unclaim <idea> --reason \"why\"");
        if (!values.reason?.trim()) throw new UsageError("--reason is required");
        const d = check(await api("POST", `/ideas/${enc(args[0])}/unclaim`, { reason: values.reason }));
        out(d, `released ownership of ${d.slug}`);
        return 0;
      }
      default:
        throw new UsageError(`unknown command: ${cmd}\n\n${USAGE}`);
    }
  } catch (e) {
    if (e instanceof ApiError) {
      io.stderr(json ? `${JSON.stringify({ error: e.message, status: e.status })}\n` : `specbook: ${e.status} ${e.message}\n`);
      return 1;
    }
    if (e instanceof UsageError || (e as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      io.stderr(json ? `${JSON.stringify({ error: (e as Error).message })}\n` : `specbook: ${(e as Error).message}\n`);
      return 2;
    }
    io.stderr(json ? `${JSON.stringify({ error: (e as Error).message })}\n` : `specbook: ${(e as Error).message}\n`);
    return 1;
  }
}

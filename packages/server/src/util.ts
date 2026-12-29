export type HttpStatus = 400 | 401 | 403 | 404 | 409 | 413 | 422 | 503;

export class HttpError extends Error {
  status: HttpStatus;
  constructor(status: HttpStatus, message: string) {
    super(message);
    this.status = status;
  }
}

function asciiSlug(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

/**
 * A URL slug from a title. Mostly-CJK titles keep few ASCII letters, so stripping them gives junk
 * ("q", "agent-pdl-pgl"); for those, a trailing parenthesised Latin name ("…（vibeU build room）") wins,
 * else the title's own Latin words if they make at least two letters, else "idea".
 */
export function slugify(input: string): string {
  const cjk = (input.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) ?? []).length;
  if (cjk >= 4) {
    const paren = input.match(/[（(]\s*([A-Za-z0-9][A-Za-z0-9 ._+-]*?)\s*[)）]\s*$/);
    if (paren) {
      const s = asciiSlug(paren[1]);
      if (s.replace(/-/g, "").length >= 2) return s;
    }
  }
  const base = asciiSlug(input);
  return base.replace(/-/g, "").length >= 2 ? base : "idea";
}

/** An explicit slug: lowercase ASCII words joined by "-", 2–60 chars. */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])$/;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Pulls the first JSON object or array out of a model reply (tolerates ```json fences and prose).
 * Tries the outermost bracket span of the whole reply first, because JSON string values (e.g. a
 * spec_md) may themselves contain ``` fences that would cut a fence-based match short.
 */
export function extractJson(text: string): unknown {
  const span = (candidate: string): string | null => {
    const start = candidate.search(/[[{]/);
    if (start < 0) return null;
    const end = candidate.lastIndexOf(candidate[start] === "{" ? "}" : "]");
    return end > start ? candidate.slice(start, end + 1) : null;
  };
  const candidates: string[] = [];
  const whole = span(text);
  if (whole) candidates.push(whole);
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const inFence = fenced ? span(fenced[1]) : null;
  if (inFence) candidates.push(inFence);
  if (!candidates.length) throw new Error("no JSON in model reply");
  let firstErr: unknown;
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch (err) {
      firstErr ??= err;
    }
  }
  throw firstErr;
}

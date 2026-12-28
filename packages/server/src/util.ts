export class HttpError extends Error {
  status: 400 | 404 | 409 | 503;
  constructor(status: 400 | 404 | 409 | 503, message: string) {
    super(message);
    this.status = status;
  }
}

export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return base || "idea";
}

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

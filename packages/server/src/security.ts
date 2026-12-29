// Who may call the server, and how demos are kept away from the app (specbook-004).
// The rule is written out in .ea/docs/platform.md (Access); keep the two in step.
//
//  - Loopback is the trust boundary on devcloud_cpu: a request from 127.0.0.1/::1 that carries no proxy or gate
//    header is a local tool (the lead, agents, tests) and is let through.
//  - Anything else is "proxied" (it came through tx04's Caddy and the passkey gate): it must carry a valid
//    `X-Gate-Assertion` signed by the pinned gate key, for the host it was served on, by a known owner. Else 401.
//    Without a pinned key (`GATE_ASSERTION_PUBKEY` unset), proxied requests fail closed.
//  - A few files stay public for the browser's install flow and probes: /health, the manifest, icons, /version.json.
//  - Demos are model-written HTML. With a demo origin configured they are served only from that host, so a demo
//    cannot read or call the app with the user's session; without one they get an opaque-origin CSP sandbox.
import type { Context, MiddlewareHandler } from "hono";
import { verifyGateAssertion, type GateKey } from "./gate-assertion.ts";

export interface SecurityOptions {
  /** The pinned gate public key(s) (`x`, PEM or JWK). Several during a rotation. Null: proxied requests fail closed. */
  gatePublicKey?: GateKey | GateKey[] | null;
  /** The app's public host (default `specbook.easonsi.site`). */
  appHost?: string;
  /** Where demos are served from, e.g. `https://specbook-demos.easonsi.site`. Null: demos stay on the app host. */
  demoOrigin?: string | null;
  /** Gate owners that map to the app's user (default `["eason"]`). */
  owners?: string[];
  /** Milliseconds since the epoch, for tests. */
  now?: () => number;
}

export const DEFAULT_APP_HOST = "specbook.easonsi.site";
export const DEFAULT_OWNERS = ["eason"];

/** Served to anyone: health probe, the PWA manifest and icons (Chrome fetches the manifest without credentials
 *  unless told otherwise), and the build stamp. Exact paths, no prefixes. */
export const PUBLIC_PATHS = new Set([
  "/health",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
  "/favicon.ico",
  "/favicon.svg",
  "/version.json",
]);

/** The sandbox a same-origin demo runs in: scripts run, but in an opaque origin with no access to the app's
 *  cookies, storage, service worker or same-origin API. */
export const DEMO_SANDBOX_CSP = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads";

/** QA artifacts (PNG, JSON, text) are data, never documents: nothing in them may run. */
export const QA_ARTIFACT_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

const PROXY_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-real-ip", "cf-connecting-ip"];

function isLoopback(addr: string | undefined): boolean {
  if (!addr) return true; // in-process requests (app.request in tests) have no socket
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1" || addr.startsWith("127.");
}

function remoteAddress(c: Context): string | undefined {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress;
}

/** A request is proxied when it did not come from loopback, or carries any proxy or gate header. */
export function isProxied(c: Context): boolean {
  if (!isLoopback(remoteAddress(c))) return true;
  const h = c.req.raw.headers;
  if (PROXY_HEADERS.some((name) => h.has(name))) return true;
  for (const name of h.keys()) if (name.startsWith("x-gate-")) return true;
  return false;
}

/** The host a request was served on, lowercased, without the port. */
export function servedHost(c: Context): string {
  const raw = c.req.header("x-forwarded-host")?.split(",")[0] ?? c.req.header("host") ?? "";
  return raw.trim().toLowerCase().replace(/:\d+$/, "");
}

export function demoHostOf(origin: string | null | undefined): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export interface Caller {
  kind: "local" | "gate";
  owner?: string;
  device?: string;
  host?: string;
}

/** The auth middleware: sets `caller` on the context, or answers 401 / 404. */
export function gateAuth(o: SecurityOptions): MiddlewareHandler {
  const appHost = (o.appHost ?? DEFAULT_APP_HOST).toLowerCase();
  const demoHost = demoHostOf(o.demoOrigin);
  const owners = new Set(o.owners ?? DEFAULT_OWNERS);
  const keys = o.gatePublicKey ? (Array.isArray(o.gatePublicKey) ? o.gatePublicKey : [o.gatePublicKey]) : [];

  return async (c, next) => {
    const path = c.req.path;
    // Browser CSRF, for every caller: a demo (opaque sandbox origin, another port on loopback, or the same-site demo
    // host) could otherwise send a simple POST to /api. The app's own pages call /api same-origin, and local tools
    // (curl, node) send no Sec-Fetch-Site at all.
    const site = c.req.header("sec-fetch-site");
    if (path.startsWith("/api/") && site && site !== "same-origin" && site !== "none") {
      c.header("cache-control", "no-store");
      return c.json({ error: `unauthorized: cross-origin request (${site})` }, 401);
    }
    if (!isProxied(c)) {
      c.set("caller" as never, { kind: "local" } satisfies Caller as never);
      return next();
    }
    const host = servedHost(c);
    // The demo host serves demos and its health probe, nothing of the app.
    if (demoHost && host === demoHost && path !== "/health" && !path.startsWith("/demos/")) return c.text("Not found", 404);
    if (PUBLIC_PATHS.has(path)) return next();
    const deny = (why: string) => {
      c.header("cache-control", "no-store");
      return path.startsWith("/api/") ? c.json({ error: `unauthorized: ${why}` }, 401) : c.text(`Unauthorized: ${why}`, 401);
    };
    if (host !== appHost && host !== demoHost) return deny("unknown host");
    if (!keys.length) return deny("gate key not configured");
    let who: ReturnType<typeof verifyGateAssertion> = null;
    try {
      who = verifyGateAssertion(c.req.raw.headers.get("x-gate-assertion"), { publicKey: keys, host, now: o.now?.() });
    } catch {
      who = null; // a malformed pinned key: fail closed
    }
    if (!who) return deny("missing or invalid gate assertion");
    if (!owners.has(who.owner)) return deny("unknown owner");
    c.set("caller" as never, { kind: "gate", owner: who.owner, device: who.device, host } satisfies Caller as never);
    return next();
  };
}

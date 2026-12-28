import { useEffect, useState } from "react";

/** What this page bundle was stamped with at build time (vite.config.ts); constant for the page's lifetime. */
export const BUILD = __BUILD__;

export interface BuildStamp {
  id: string;
  commit: string | null;
  dirty: boolean;
  time: string;
}

export interface ServerVersion {
  version: string;
  commit: string | null;
  started_at: string;
  web: BuildStamp | null;
  demo_origin: string | null;
}

export async function fetchServed(): Promise<BuildStamp | null> {
  try {
    const res = await fetch("/version.json", { cache: "no-store" });
    return res.ok ? ((await res.json()) as BuildStamp) : null;
  } catch {
    return null;
  }
}

/** True when the server serves a newer build than the one loaded. Checked on load, on focus, and every 5 minutes. */
export function useUpdateAvailable(): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (import.meta.env.DEV) return;
    let alive = true;
    const check = () => void fetchServed().then((s) => alive && s && setStale(s.id !== BUILD.id));
    check();
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    const t = setInterval(check, 5 * 60_000);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
      clearInterval(t);
    };
  }, []);
  return stale;
}

/** `commit+YYYYMMDDHHmm` in local time, for display. */
export function stampLabel(b: BuildStamp): string {
  const d = new Date(b.time);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${b.commit ?? "nogit"}${b.dirty ? "-dirty" : ""}+${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}

export function registerServiceWorker() {
  if (import.meta.env.DEV || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

export function swState(): string {
  if (!("serviceWorker" in navigator)) return "unsupported";
  if (navigator.serviceWorker.controller) return "active";
  return "registered but not controlling";
}

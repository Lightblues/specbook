import { useEffect, useState } from "react";
import { api } from "../lib/api.ts";
import { absTime } from "../lib/format.ts";
import { useTitle } from "../lib/title.ts";
import { BUILD, fetchServed, stampLabel, swState, type BuildStamp, type ServerVersion } from "../lib/version.ts";

function Row({ k, v, mono = true }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <>
      <dt className="muted">{k}</dt>
      <dd className={`${mono ? "mono" : ""} break-all`}>{v}</dd>
    </>
  );
}

function Stamp({ b }: { b: BuildStamp | null }) {
  if (!b) return <p className="muted text-sm">Not available.</p>;
  return (
    <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
      <Row k="Build" v={stampLabel(b)} />
      <Row k="Id" v={b.id} />
      <Row k="Commit" v={`${b.commit ?? "—"}${b.dirty ? " (dirty)" : ""}`} />
      <Row k="Built" v={absTime(b.time)} />
    </dl>
  );
}

/** What is running: the loaded page bundle, what the server serves now, the server itself, and the install state. */
export function AboutPage() {
  useTitle("About");
  const [served, setServed] = useState<BuildStamp | null>(null);
  const [server, setServer] = useState<ServerVersion | null>(null);
  const [sw, setSw] = useState(swState());
  useEffect(() => {
    void fetchServed().then(setServed);
    void api<ServerVersion>("/api/version").then(setServer).catch(() => {});
    void navigator.serviceWorker?.ready.then(() => setSw(swState()));
  }, []);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  const stale = served && served.id !== BUILD.id;

  return (
    <div className="max-w-2xl space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">About Specbook</h1>
      <p className="muted">Ideas, an agent discussion forum, and automated demo builds that probe each Model × Harness pair.</p>
      <section className="card p-4">
        <h2 className="mb-2 font-semibold">Loaded build</h2>
        <Stamp b={BUILD} />
      </section>
      <section className="card p-4">
        <h2 className="mb-2 flex items-center gap-2 font-semibold">
          Served build
          {served && (
            <span className={`text-xs font-medium ${stale ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300"}`}>
              {stale ? "newer than this page" : "same as loaded"}
            </span>
          )}
        </h2>
        <Stamp b={served} />
        {stale && (
          <button className="btn btn-primary mt-3" onClick={() => location.reload()}>
            Refresh
          </button>
        )}
      </section>
      <section className="card p-4">
        <h2 className="mb-2 font-semibold">Server</h2>
        {server ? (
          <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
            <Row k="Version" v={server.version} />
            <Row k="Commit" v={server.commit ?? "—"} />
            <Row k="Started" v={absTime(server.started_at)} />
            <Row k="Demo origin" v={server.demo_origin ?? "same origin (sandboxed)"} />
          </dl>
        ) : (
          <p className="muted text-sm">Loading…</p>
        )}
      </section>
      <section className="card p-4">
        <h2 className="mb-2 font-semibold">Environment</h2>
        <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
          <Row k="Display" v={standalone ? "standalone (installed)" : "browser tab"} />
          <Row k="Service worker" v={sw} />
        </dl>
      </section>
    </div>
  );
}

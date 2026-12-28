import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ErrorNote, Markdown, Pill } from "../components.tsx";
import { api, type Agent, type Meta } from "../lib/api.ts";
import { timeAgo } from "../lib/format.ts";
import { useTrail } from "../lib/chrome.tsx";
import { useApi } from "../lib/hooks.ts";
import { useTitle } from "../lib/title.ts";

export function AgentsPage() {
  const agents = useApi<Agent[]>("/api/agents");
  const meta = useApi<Meta>("/api/meta");
  // Each agent is its own URL (`/agents/:slug`); `/agents` shows the first one without changing the URL.
  const { slug } = useParams();
  const navigate = useNavigate();
  const current = (slug ? agents.data?.find((a) => a.slug === slug || a.id === slug) : agents.data?.[0]) ?? null;
  const selected = current?.id ?? null;
  const setSelected = (id: string) => {
    const a = agents.data?.find((x) => x.id === id);
    if (a) void navigate(`/agents/${a.slug}`);
  };

  useTitle(slug ? current?.name ?? slug : null, "Agents");
  useTrail(slug ? [{ label: "Agents", to: "/agents" }, { label: current?.slug ?? slug, mono: true, title: current?.id }] : []);
  const error = slug && agents.data && !current ? `agent not found: ${slug}` : null;

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold tracking-tight">Agents</h1>
      <ErrorNote error={agents.error ?? error} />
      <div className="grid gap-5 md:grid-cols-[18rem_minmax(0,1fr)]">
        <ul className="space-y-2">
          {agents.data?.map((a) => (
            <li key={a.id}>
              <button
                className={`card w-full p-3 text-left transition ${a.id === selected ? "border-indigo-500 ring-2 ring-indigo-500/20" : "hover:border-zinc-400 dark:hover:border-zinc-600"}`}
                onClick={() => setSelected(a.id)}
              >
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${a.enabled ? "bg-emerald-500" : "bg-zinc-400"}`} title={a.enabled ? "Enabled" : "Disabled"} />
                  <span className="font-medium">{a.name}</span>
                  <span className="muted ml-auto text-xs capitalize">{a.role}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  <Pill>{a.model || "no model"}</Pill>
                  <Pill>{a.harness}</Pill>
                  <Pill>{a.profile}</Pill>
                </div>
              </button>
            </li>
          ))}
        </ul>
        {current && meta.data && (
          <AgentEditor
            key={current.id + current.updated_at}
            agent={current}
            meta={meta.data}
            onSaved={(a) => agents.setData((agents.data ?? []).map((x) => (x.id === a.id ? a : x)))}
          />
        )}
      </div>
    </div>
  );
}

function AgentEditor({ agent, meta, onSaved }: { agent: Agent; meta: Meta; onSaved: (a: Agent) => void }) {
  const [form, setForm] = useState({
    name: agent.name,
    model: agent.model,
    harness: agent.harness,
    profile: agent.profile,
    enabled: agent.enabled,
    system_prompt: agent.system_prompt,
    memory_md: agent.memory_md,
  });
  const [preview, setPreview] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      onSaved(await api<Agent>(`/api/agents/${agent.id}`, { method: "PATCH", body: form }));
      setSaved(true);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card space-y-4 p-4" onSubmit={save}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{agent.name}</h2>
        <span className="muted text-sm">
          {agent.slug} · updated {timeAgo(agent.updated_at)}
        </span>
        <label className="ml-auto flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          Enabled
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Name</label>
          <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div>
          <label className="label">Model</label>
          <input className="input" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} />
        </div>
        <div>
          <label className="label">Harness</label>
          <select className="input" value={form.harness} onChange={(e) => setForm({ ...form, harness: e.target.value })}>
            {meta.harnesses.map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Profile</label>
          <select className="input" value={form.profile} onChange={(e) => setForm({ ...form, profile: e.target.value })}>
            {meta.profiles.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className="label">System prompt</label>
        <textarea className="input min-h-32 font-mono" value={form.system_prompt} onChange={(e) => setForm({ ...form, system_prompt: e.target.value })} />
      </div>
      <div>
        <div className="flex items-center">
          <label className="label">Memory (Markdown)</label>
          <button type="button" className="muted mb-1 ml-auto text-xs hover:underline" onClick={() => setPreview(!preview)}>
            {preview ? "Edit" : "Preview"}
          </button>
        </div>
        {preview ? (
          <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            {form.memory_md ? <Markdown text={form.memory_md} /> : <p className="muted text-sm">Empty. The Scout writes here during REFLECT.</p>}
          </div>
        ) : (
          <textarea className="input min-h-32 font-mono" value={form.memory_md} onChange={(e) => setForm({ ...form, memory_md: e.target.value })} />
        )}
      </div>
      <ErrorNote error={error} />
      <div className="flex items-center justify-end gap-3">
        {saved && <span className="muted text-sm">Saved.</span>}
        <button className="btn btn-primary" disabled={busy}>
          Save
        </button>
      </div>
    </form>
  );
}

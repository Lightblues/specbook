// Getting a resident session into etho (specbook-008, residents.md "Audit and etho").
// etho-collect only watches the real ~/.claude and ~/.codex, so a resident's transcript (in its own
// HOME) is invisible to it. etho's collector reads the home from HOME, and its hub URL, key and
// machine from ETHO_URL / ETHO_KEY / ETHO_MACHINE, so after each session the server runs the stock
// CLI once with HOME pointed at the resident's home: it scrubs and uploads exactly as etho-collect
// would, under the same machine. Then it tags the session `specbook` and `resident:<slug>`.
// The key (a `read` key bound to this machine: it may upload and tag, nothing else) stays in the
// server's environment; the resident never sees it.
import { execFile } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

export interface EthoOptions {
  bin: string;
  url: string;
  key: string;
  machine: string;
  /** Host PATH for the etho CLI (node). */
  path?: string;
  /** Tag attempts after the upload (the hub parses on upload; a retry covers a slow parse). */
  tagAttempts?: number;
  tagDelayMs?: number;
}

export interface EthoResult {
  uploaded: boolean;
  tagged: boolean;
  session_id: string | null;
  tags: string[];
  error?: string;
}

export interface EthoUploader {
  upload(input: { home: string; harness: string; sessionId: string | null; slug: string }): Promise<EthoResult>;
}

function sh(bin: string, args: string[], env: Record<string, string>, timeoutMs = 120_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export function residentTags(slug: string): string[] {
  return ["specbook", `resident:${slug}`];
}

export function ethoUploader(o: EthoOptions): EthoUploader {
  return {
    async upload({ home, harness, sessionId, slug }) {
      const tags = residentTags(slug);
      const res: EthoResult = { uploaded: false, tagged: false, session_id: sessionId, tags };
      // A config file in the resident's home could redirect the collector (extra databases, other
      // roots); the session must be collected with the server's settings only.
      const cfg = join(home, ".etho", "config.json");
      if (existsSync(cfg)) rmSync(cfg, { force: true });
      const env = { PATH: o.path ?? process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: home, ETHO_URL: o.url, ETHO_KEY: o.key, ETHO_MACHINE: o.machine };
      const source = harness === "codex" ? "codex" : "claude-code";
      const c = await sh(o.bin, ["collect", "--source", source, "--json"], env);
      if (c.code !== 0) {
        res.error = `etho collect exited ${c.code}: ${(c.stderr || c.stdout).trim().slice(-400)}`;
        return res;
      }
      res.uploaded = true;
      if (!sessionId) {
        res.error = "no session id from the harness; uploaded but not tagged";
        return res;
      }
      const attempts = o.tagAttempts ?? 4;
      let last = "";
      for (let i = 0; i < attempts; i++) {
        const t = await sh(o.bin, ["note", sessionId, "--tag", tags.join(","), "--json"], env, 30_000);
        if (t.code === 0) {
          res.tagged = true;
          delete res.error;
          return res;
        }
        last = (t.stderr || t.stdout).trim().slice(-300);
        await new Promise((r) => setTimeout(r, o.tagDelayMs ?? 5000));
      }
      res.error = `etho note failed: ${last}`;
      return res;
    },
  };
}

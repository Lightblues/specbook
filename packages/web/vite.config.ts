import { execFileSync } from "node:child_process";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const api = { target: `http://127.0.0.1:${process.env.SPECBOOK_DEV_API_PORT ?? 33049}` };

function git(...args: string[]): string {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** The build stamp: constant for the lifetime of a loaded page (`__BUILD__`), and written to `dist/version.json`
 *  so an open page can tell that the server now serves a newer one (src/lib/version.ts). */
const build = {
  id: Date.now().toString(36),
  commit: git("rev-parse", "--short", "HEAD") || null,
  dirty: git("status", "--porcelain", "--", ".") !== "",
  time: new Date().toISOString(),
};

const versionFile = (): Plugin => ({
  name: "specbook-version",
  apply: "build",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify(build) });
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), versionFile()],
  define: { __BUILD__: JSON.stringify(build) },
  server: { host: "127.0.0.1", port: 33149, strictPort: true, proxy: { "/api": api, "/health": api, "/demos": api, "/version.json": api } },
});

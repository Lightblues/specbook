import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = { target: `http://127.0.0.1:${process.env.SPECBOOK_DEV_API_PORT ?? 33049}` };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { host: "127.0.0.1", port: 33149, strictPort: true, proxy: { "/api": api, "/health": api, "/demos": api } },
});

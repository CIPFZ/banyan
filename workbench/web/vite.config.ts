import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
// In development the page is served by Vite with live reloading; the workbench it talks to is
// elsewhere, so its API and sockets are proxied. The proxy names the workbench's own origin, which
// the workbench requires; only the development server does this, never the workbench itself.
const target = process.env.BANYAN_DEV_TARGET ?? "http://127.0.0.1:7681";
const proxied = { target, changeOrigin: true, ws: true, headers: { origin: target } };

export default defineConfig({
  root: here,
  plugins: [react(), tailwindcss()],
  build: {
    outDir: join(here, "..", "dist", "public"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": proxied, "/ws": proxied },
  },
  resolve: {
    alias: { "@": join(here, "src") },
  },
  clearScreen: false,
});

// Bundles the browser client into dist/public. No CDN: everything is served by the local server.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist", "public");
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [join(root, "client", "main.ts")],
  bundle: true,
  format: "esm",
  target: "es2022",
  outfile: join(out, "app.js"),
  logLevel: "warning",
});
copyFileSync(join(root, "client", "index.html"), join(out, "index.html"));
copyFileSync(join(root, "client", "style.css"), join(out, "style.css"));
copyFileSync(join(root, "node_modules", "@xterm", "xterm", "css", "xterm.css"), join(out, "xterm.css"));
// A 96 px copy of the official icon (assets/brand/banyan-icon.png), made once for the page header.
copyFileSync(join(root, "client", "banyan-icon.png"), join(out, "banyan-icon.png"));

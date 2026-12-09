// Where the page's time goes when the workbench's state arrives: a processor profile of the page
// while 20 changes of state a second arrive, with the sessions there are, grouped by function.
//
//   node experiments/perf/profile-pushes.mjs
//
//   BANYAN_CDP, BANYAN_PORT, BANYAN_PASSPHRASE as for bench-page.mjs; BANYAN_SECONDS for how long.
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP ?? "http://127.0.0.1:9222";
const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const SECONDS = Number(process.env.BANYAN_SECONDS ?? 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = context.pages().find((p) => p.url().startsWith(ORIGIN)) ?? (await context.newPage());
await page.bringToFront();
const api = (method, path, body) =>
  page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
const nodes = (await api("GET", "/api/state")).nodes;
console.log("nodes:", nodes.length, "| view:", await page.evaluate(() => (document.querySelector('[data-slot="node-header"]') ? "session" : document.querySelector('[data-slot="tree-view"]') ? "tree" : "pages")));
const cdp = await context.newCDPSession(page);
await cdp.send("Profiler.enable");
await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
await cdp.send("Profiler.start");
const t0 = Date.now();
let pushes = 0;
while (Date.now() - t0 < SECONDS * 1000) {
  await api("POST", `/api/nodes/${nodes[pushes % nodes.length].id}/seen`, {});
  pushes++;
  await sleep(40);
}
const { profile } = await cdp.send("Profiler.stop");
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const self = new Map();
const total = profile.samples.length;
for (const id of profile.samples) self.set(id, (self.get(id) ?? 0) + 1);
// Group by function and file (the bundle has no names to speak of: line and column tell).
const groups = new Map();
for (const [id, n] of self) {
  const node = byId.get(id);
  const f = node.callFrame;
  const file = f.url.replace(/^.*\/assets\//, "").slice(0, 30);
  const key = `${f.functionName || "(anonymous)"}  ${file}:${f.lineNumber + 1}:${f.columnNumber + 1}`;
  groups.set(key, (groups.get(key) ?? 0) + n);
}
const sorted = [...groups].sort((a, b) => b[1] - a[1]);
console.log(`pushes: ${pushes} in ${SECONDS} s; samples: ${total} (${((total * 200) / 1000).toFixed(0)} ms of processor time sampled)`);
for (const [key, n] of sorted.slice(0, 28)) console.log(`${((n / total) * 100).toFixed(1).padStart(5)}%  ${(n * 0.2).toFixed(0).padStart(5)} ms  ${key}`);
process.exit(0);

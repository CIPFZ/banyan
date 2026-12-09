// Where the page's time goes while a long output is drawn: a processor profile of the page from
// the start of a burst of lines until the last is on screen, grouped by function (the page's
// script must be built unminified for the names to show: `vite build --minify false`).
//
//   node experiments/perf/profile-burst.mjs [lines]
//
//   BANYAN_CDP, BANYAN_PORT, BANYAN_PASSPHRASE as for bench-page.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP ?? "http://127.0.0.1:9222";
const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-perf";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const LINES = Number(process.argv[2] ?? 20000);
const TOP = Number(process.argv[3] ?? 24);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
let page = context.pages().find((p) => p.url().startsWith(ORIGIN));
if (!page) page = await context.newPage();
await page.goto(`${ORIGIN}/`);
await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
if (await page.$("[data-page=enter] input")) {
  await page.fill("[data-page=enter] input", PASSPHRASE);
  await page.click("[data-page=enter] button[type=submit]");
}
await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
await sleep(300);
const api = (method, path, body) =>
  page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
const project = (await api("POST", "/api/projects", { name: `profile ${new Date().toTimeString().slice(0, 8)}` })).project;
const made = (await api("POST", "/api/requirements", { projectId: project.id, title: "profile", brief: "" }));
const id = made.root.id;
mkdirSync(join(DATA, "node-options"), { recursive: true });
writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "burst", count: LINES }));
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: made.requirement.id, node: id });
await page.waitForSelector(".term-pane.active.ready", { timeout: 15000 });
await sleep(500);
const cdp = await context.newCDPSession(page);
await cdp.send("Profiler.enable");
await cdp.send("Profiler.setSamplingInterval", { interval: 250 });
await cdp.send("Profiler.start");
const t0 = Date.now();
await api("POST", `/api/nodes/${id}/start`, {});
// Read about ten times a second, so that the reading itself costs little of what is measured.
await page.waitForFunction((n) => window.__banyan.text(window.__banyan.active()).includes(`[stand-in] done ${n} lines`), LINES, { timeout: 120000, polling: 100 });
const ms = Date.now() - t0;
const { profile } = await cdp.send("Profiler.stop");
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const self = new Map();
for (const id2 of profile.samples) self.set(id2, (self.get(id2) ?? 0) + 1);
const total = profile.samples.length;
const groups = new Map();
for (const [id2, n] of self) {
  const f = byId.get(id2).callFrame;
  const file = f.url.replace(/^.*\/assets\//, "").slice(0, 24);
  const key = `${f.functionName || "(anonymous)"}  ${file}:${f.lineNumber + 1}`;
  groups.set(key, (groups.get(key) ?? 0) + n);
}
const sorted = [...groups].sort((a, b) => b[1] - a[1]);
console.log(`renderer: ${await page.evaluate(() => window.__banyan.renderer?.() ?? "dom")}; ${LINES} lines on screen in ${ms} ms; samples: ${total}`);
for (const [key, n] of sorted.slice(0, TOP)) console.log(`${((n / total) * 100).toFixed(1).padStart(5)}%  ${((n / total) * ms).toFixed(0).padStart(5)} ms  ${key}`);
// The time by file, to tell the terminal library from the page and from the browser's own drawing.
const byFile = new Map();
for (const [id2, n] of self) {
  const url = byId.get(id2).callFrame.url;
  const file = url.includes("/assets/") ? url.replace(/^.*\/assets\//, "").split("-")[0] : url ? url.slice(0, 40) : "(browser, without a file)";
  byFile.set(file, (byFile.get(file) ?? 0) + n);
}
console.log("by file:", [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, n]) => `${k} ${((n / total) * ms).toFixed(0)} ms`).join(" | "));
await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
process.exit(0);

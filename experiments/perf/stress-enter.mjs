// Entering a session from its card, again and again: each time the session's screen must arrive
// (the pane becomes ready). Records what the page's sockets sent when it did not.
//
//   node experiments/perf/stress-enter.mjs [times]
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
const TIMES = Number(process.argv[2] ?? 20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
let page = context.pages().find((p) => p.url().startsWith(ORIGIN));
if (!page) page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
const frames = [];
page.on("websocket", (ws) => {
  ws.on("framesent", (f) => frames.push(`> ${String(f.payload).slice(0, 70)}`));
  ws.on("framereceived", (f) => frames.push(`< ${String(f.payload).slice(0, 70)}`));
  ws.on("close", () => frames.push("x closed"));
});
page.on("pageerror", (e) => frames.push(`PAGEERROR ${String(e?.stack ?? e).slice(0, 300)}`));
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") frames.push(`CONSOLE ${m.type()} ${m.text().slice(0, 200)}`);
});
await page.goto("about:blank");
await page.goto(`${ORIGIN}/`);
await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
if (await page.$("[data-page=enter] input")) {
  await page.fill("[data-page=enter] input", PASSPHRASE);
  await page.click("[data-page=enter] button[type=submit]");
}
await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
const api = (method, path, body) =>
  page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
mkdirSync(join(DATA, "node-options"), { recursive: true });

let failed = 0;
const times = [];
for (let i = 0; i < TIMES; i++) {
  const project = (await api("POST", "/api/projects", { name: `stress ${i}` })).project;
  const made = (await api("POST", "/api/requirements", { projectId: project.id, title: `stress-${i}`, brief: "" }));
  const id = made.root.id;
  writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "echo" }));
  await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
  await api("POST", `/api/nodes/${id}/start`, {});
  await sleep(i % 2 ? 100 : 1500);
  // Half the times through the tree (as a person does), half straight to the session.
  frames.length = 0;
  const t0 = Date.now();
  if (i % 2) {
    await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}`), { project: project.id, requirement: made.requirement.id });
    await page.waitForSelector('[data-slot="tree-view"]');
    await sleep(400);
    await page.click(`[role="treeitem"][data-node="${id}"]`);
  } else {
    await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: made.requirement.id, node: id });
  }
  const ok = await page
    .waitForSelector(".term-pane.active.ready", { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  const shown = ok && (await page.evaluate((n) => window.__banyan.text(n).includes("[stand-in] echo"), id));
  times.push(Date.now() - t0);
  if (!shown) {
    failed++;
    console.log(`#${i}: the screen did not arrive (pane: ${await page.evaluate(() => document.querySelector(".term-pane")?.className)}); sockets:\n  ${frames.join("\n  ")}`);
  }
  // Leave it the way the person does, half the times by the tree.
  if (i % 3 === 0) {
    await page.click('[data-slot="node-header"] [data-action="back-to-tree"]');
    await sleep(300);
  }
}
const sorted = [...times].sort((a, b) => a - b);
console.log(JSON.stringify({ times: TIMES, failed, ms: { p50: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) }, terminalsInPage: await page.evaluate(() => document.querySelectorAll(".term-pane").length), canvases: await page.evaluate(() => document.querySelectorAll("canvas").length) }));
process.exit(0);

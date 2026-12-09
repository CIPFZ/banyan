// What entering a session costs in the page, from the click on its card to its screen being shown:
// the terminal for the session on screen is made when it is entered (one terminal per page). Said
// for both ways of drawing, since making the faster one is part of the cost.
//
//   node experiments/perf/enter-cost.mjs [entries per way, default 20]
//
//   BANYAN_CDP, BANYAN_PORT, BANYAN_DATA, BANYAN_PASSPHRASE as for bench-page.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP ?? "http://127.0.0.1:9222";
const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-perf";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const COUNT = Number(process.argv[2] ?? 20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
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
const project = (await api("POST", "/api/projects", { name: `enter ${new Date().toTimeString().slice(0, 8)}` })).project;
const made = await api("POST", "/api/requirements", { projectId: project.id, title: "enter", brief: "" });
const id = made.root.id;
writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "stream", rate: 5, lines: 12, width: 118, scroll: 1 }));
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
await api("POST", `/api/nodes/${id}/start`, {});
const go = (n) => page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: made.requirement.id, node: n });
const middle = (xs, part) => Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * part))]);
const out = {};
for (const way of ["webgl", "dom"]) {
  await page.evaluate((w) => localStorage.setItem("banyan.terminal.renderer", w), way);
  await go(null);
  await sleep(300);
  const times = [];
  for (let i = 0; i < COUNT; i++) {
    await sleep(200);
    // The click on the card of the session, from the requirement's tree.
    const t0 = Date.now();
    await go(i % 2 ? id : null);
    if (i % 2) await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
    else await page.waitForFunction(() => window.__banyan.active() === null);
    times.push(Date.now() - t0);
  }
  const entering = times.filter((_, i) => i % 2 === 1);
  const leaving = times.filter((_, i) => i % 2 === 0);
  out[way] = {
    renderer: await page.evaluate(() => window.__banyan.renderer()),
    enterP50: middle(entering, 0.5),
    enterMax: Math.max(...entering),
    leaveP50: middle(leaving, 0.5),
    leaveMax: Math.max(...leaving),
    canvases: await page.evaluate(() => document.querySelectorAll("canvas").length),
  };
}
console.log(JSON.stringify(out));
// The browser's storage keeps what was asked for: nothing is left there.
await page.evaluate(() => localStorage.removeItem("banyan.terminal.renderer"));
await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
process.exit(0);

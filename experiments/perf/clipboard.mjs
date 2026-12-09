// Claude Code puts its own mouse selection on the clipboard with a terminal sequence (OSC 52), which
// the page honours. It must still do so after sessions were switched and after one was continued:
// the terminal is made anew on those occasions.
//
//   node experiments/perf/clipboard.mjs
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
let page = context.pages().find((p) => p.url().startsWith(ORIGIN));
if (!page) page = await context.newPage();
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
const project = (await api("POST", "/api/projects", { name: `clipboard ${new Date().toTimeString().slice(0, 8)}` })).project;
const made = (await api("POST", "/api/requirements", { projectId: project.id, title: "clipboard", brief: "" }));
const id = made.root.id;
writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "echo", osc52: true }));
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
await api("POST", `/api/nodes/${id}/start`, {});
const show = async () => {
  await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: made.requirement.id, node: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
const typeAndCount = async (key) => {
  await page.keyboard.press(key);
  await sleep(700);
  return page.evaluate(() => window.__banyan.osc52().length);
};
const out = {};
await show();
out.firstShowing = await typeAndCount("a");
// To the tree and back: the terminal is made anew.
await page.click('[data-slot="node-header"] [data-action="back-to-tree"]');
await sleep(500);
await show();
out.afterTheTree = await typeAndCount("b");
// Ended and continued: the terminal is made anew for the new run.
await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
await sleep(1200);
await page.click('[data-slot="active-controls"] [data-action="start"], [data-slot="active-controls"] [data-action="resume"], [data-page="no-screen"] [data-action="start"], [data-page="no-screen"] [data-action="resume"]');
for (let i = 0; i < 80 && !(await page.evaluate(() => !!document.querySelector(".term-pane.active.ready") && window.__banyan.text(window.__banyan.active()).includes("[stand-in] echo"))); i++) await sleep(250);
await sleep(600);
await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
out.afterANewRun = await typeAndCount("c");
out.everyTime = out.firstShowing === 1 && out.afterTheTree === 2 && out.afterANewRun === 3;
out.terminalsInPage = await page.evaluate(() => document.querySelectorAll(".term-pane").length);
out.canvases = await page.evaluate(() => document.querySelectorAll(".term-pane canvas").length);
console.log(JSON.stringify(out));
await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
process.exit(0);

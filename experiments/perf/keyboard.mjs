// Does the keyboard go to the session's terminal when a person enters the session from its card?
// For a session seen for the first time in this page (its screen has yet to arrive) and for one
// seen before. Also by the driver's way (selecting through the page's own state).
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
const project = (await api("POST", "/api/projects", { name: `focus ${new Date().toTimeString().slice(0, 8)}` })).project;
const made = await api("POST", "/api/requirements", { projectId: project.id, title: "focus", brief: "" });
const id = made.root.id;
mkdirSync(join(DATA, "node-options"), { recursive: true });
writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "echo" }));
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
await api("POST", `/api/nodes/${id}/start`, {});
await sleep(500);

const where = () =>
  page.evaluate(() => ({
    inTerminal: document.activeElement?.classList?.contains("xterm-helper-textarea") ?? false,
    active: window.__banyan.active(),
    pane: document.querySelector(".term-pane")?.className ?? "none",
  }));

// On the requirement's tree; a click on the session's card enters it, as a person does.
await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}`), { project: project.id, requirement: made.requirement.id });
await page.waitForSelector('[data-slot="tree-view"]');
await sleep(500);
await page.click(`[role="treeitem"][data-node="${id}"]`);
await sleep(1200);
console.log("first entry, by a click on the card:", JSON.stringify(await where()));
await page.keyboard.press("x");
await sleep(500);
console.log("  an x typed now is on screen:", await page.evaluate((n) => /\[stand-in\][^]*x/.test(window.__banyan.text(n)), id));
// Back to the tree and in again: the session has been seen in this page by now.
await page.click('[data-slot="node-header"] [data-action="back-to-tree"]');
await sleep(600);
await page.click(`[role="treeitem"][data-node="${id}"]`);
await sleep(600);
console.log("second entry, by a click on the card:", JSON.stringify(await where()));
process.exit(0);

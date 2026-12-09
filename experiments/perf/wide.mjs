// A session's screen when it is entered again: lines as wide as the terminal have to come back as
// they were, not wrapped at the width the terminal has before it is fitted. The stand-in here
// redraws only every four seconds, so a wrong first screen would stay visible until its next frame.
//
//   node experiments/perf/wide.mjs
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
const project = (await api("POST", "/api/projects", { name: `wide ${new Date().toTimeString().slice(0, 8)}` })).project;
const made = await api("POST", "/api/requirements", { projectId: project.id, title: "wide", brief: "" });
const id = made.root.id;
writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "stream", rate: 0.25, lines: 12, width: 118, scroll: 0 }));
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
await api("POST", `/api/nodes/${id}/start`, {});
const show = async () => {
  await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: made.requirement.id, node: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
};
// The screen as the person sees it: whether the wide lines are whole (their box-drawing end is on the same line).
const look = () =>
  page.evaluate((n) => {
    const lines = window.__banyan.text(n).split("\n");
    const wide = lines.filter((l) => l.includes("令牌续期的处理"));
    return { wideLines: wide.length, whole: wide.filter((l) => /╰/.test(l)).length, size: window.__banyan.size(n) };
  }, id);
const whole = (x) => x.wideLines > 0 && x.wideLines === x.whole;
const out = {};
await show();
await page.waitForFunction((n) => window.__banyan.text(n).includes("Working"), id, { timeout: 20000 });
out.firstEntry = await look();
// Entered again while the screen stays as it is for four seconds: this is where the width matters.
const samples = [];
for (let i = 0; i < 4; i++) {
  await page.click('[data-slot="node-header"] [data-action="back-to-tree"]');
  await sleep(300);
  await show();
  const at = [];
  at.push(await look());
  await sleep(60);
  at.push(await look());
  await sleep(500);
  at.push(await look());
  samples.push(at.map(whole));
}
out.wholeAt_0_60_560ms = samples;
// To another session and back, without the tree in between.
const other = (await api("POST", "/api/requirements", { projectId: project.id, title: "wide 2", brief: "" })).root.id;
writeFileSync(join(DATA, "node-options", `${other}.json`), JSON.stringify({ mode: "stream", rate: 0.25, lines: 12, width: 118, scroll: 0 }));
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), other);
await api("POST", `/api/nodes/${other}/start`, {});
const samples2 = [];
for (let i = 0; i < 4; i++) {
  for (const [n, q] of [[other, made.requirement.id], [id, made.requirement.id]]) {
    await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: q, node: n });
    await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
    const at = [whole(await look())];
    await sleep(60);
    at.push(whole(await look()));
    await sleep(500);
    at.push(whole(await look()));
    samples2.push(at);
  }
}
out.betweenSessions = samples2;
out.everWrapped = samples.flat().some((x) => !x) || samples2.flat().some((x) => !x);
await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
await api("POST", `/api/nodes/${other}/stop`, { method: "terminate" });
console.log(JSON.stringify(out));
process.exit(0);

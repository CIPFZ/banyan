// The watch on a session's screen: when the workbench is reached but the screen never arrives, the
// terminal is made anew and the screen is asked for again. Simulated by a page in which the first
// socket's answer is swallowed.
//
//   node experiments/perf/watchdog.mjs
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
const errors = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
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
const project = (await api("POST", "/api/projects", { name: `watchdog ${new Date().toTimeString().slice(0, 8)}` })).project;
const made = (await api("POST", "/api/requirements", { projectId: project.id, title: "watchdog", brief: "" }));
const id = made.root.id;
mkdirSync(join(DATA, "node-options"), { recursive: true });
writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "echo" }));
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
await api("POST", `/api/nodes/${id}/start`, {});
// The first socket of the session's terminal gets no answer: its messages are swallowed.
await page.evaluate(() => {
  const Orig = window.WebSocket;
  let swallowed = 0;
  window.WebSocket = function (url, protocols) {
    const ws = new Orig(url, protocols);
    if (!String(url).includes("/ws/term/")) return ws;
    if (swallowed++ === 0) {
      ws.addEventListener("message", (e) => e.stopImmediatePropagation(), { capture: true });
      // stopImmediatePropagation in the capture phase on the target itself does not stop the
      // target's own handler, so that handler is replaced below instead.
    }
    return ws;
  };
  window.WebSocket.prototype = Orig.prototype;
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  const desc = Object.getOwnPropertyDescriptor(Orig.prototype, "onmessage");
  let first = true;
  Object.defineProperty(Orig.prototype, "onmessage", {
    configurable: true,
    get() {
      return desc.get.call(this);
    },
    set(handler) {
      const swallow = first && String(this.url).includes("/ws/term/");
      if (String(this.url).includes("/ws/term/")) first = false;
      desc.set.call(this, swallow ? () => undefined : handler);
    },
  });
});
const t0 = Date.now();
await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: made.requirement.id, node: id });
await page.waitForSelector(".term-pane.active.ready", { timeout: 15000 });
const ms = Date.now() - t0;
await sleep(300);
await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
await page.keyboard.press("k");
await sleep(400);
console.log(JSON.stringify({ screenAfterMs: ms, renderer: await page.evaluate(() => window.__banyan.renderer()), shown: await page.evaluate((n) => window.__banyan.text(n).includes("[stand-in] echo"), id), typedEchoed: await page.evaluate((n) => window.__banyan.text(n).includes("k"), id), errors, terminalsInPage: await page.evaluate(() => document.querySelectorAll(".term-pane").length) }));
process.exit(0);

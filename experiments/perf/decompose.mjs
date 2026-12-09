// Where the time of one key goes, on the page, exactly: from the key press to the echo's arrival
// from the workbench (the socket's message), to the terminal's buffer holding it (the terminal
// library parses what it receives either at once or a task later), and to the frames that follow.
// One echoing session on screen. It wraps the page's socket handlers to see the arrival.
//
//   node experiments/perf/decompose.mjs
//
//   BANYAN_CDP, BANYAN_PORT, BANYAN_PASSPHRASE as for bench-page.mjs; BANYAN_KEYS for how many keys.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP ?? "http://127.0.0.1:9222";
const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-perf";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const KEYS = Number(process.env.BANYAN_KEYS ?? 40);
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
const project = (await api("POST", "/api/projects", { name: `decompose ${new Date().toTimeString().slice(0, 8)}` })).project;
const made = await api("POST", "/api/requirements", { projectId: project.id, title: "decompose", brief: "" });
const id = made.root.id;
mkdirSync(join(DATA, "node-options"), { recursive: true });
writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "echo" }));
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
await api("POST", `/api/nodes/${id}/start`, {});

// Before the page opens the session's socket: every message's arrival is written down, with whether
// the terminal's buffer holds the new character by the time the page's own handling of it returned.
await page.evaluate(() => {
  const P = (window.__d = { arrived: 0, heldAfterHandler: false, t0: 0, letter: "", count: 0 });
  const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
  Object.defineProperty(WebSocket.prototype, "onmessage", {
    configurable: true,
    get() {
      return this.__handler;
    },
    set(handler) {
      this.__handler = handler;
      desc.set.call(this, function (event) {
        P.arrived = performance.now();
        handler.call(this, event);
        P.heldAfterHandler = P.t0 > 0 && window.__banyan.text(window.__banyan.route().nodeId).split(P.letter).length - 1 > P.count;
      });
    },
  });
});

await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: made.requirement.id, node: id });
await page.waitForSelector(".term-pane.active.ready", { timeout: 15000 });
await sleep(300);
await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
await sleep(500);

const samples = [];
for (let i = 0; i < KEYS; i++) {
  const letter = "abcdefghijklmnopqrstuvwxyz"[i % 26];
  await page.evaluate(
    ([node, k]) => {
      const P = window.__d;
      const count = () => window.__banyan.text(node).split(k).length - 1;
      const s = (window.__one = { t0: 0, arrived: 0, heldAfterHandler: false, frame1: 0, frame2: 0, frame3: 0, parsedByFrame: [false, false, false] });
      Object.assign(P, { t0: 0, letter: k, count: count(), arrived: 0, heldAfterHandler: false });
      document.addEventListener(
        "keydown",
        (e) => {
          if (e.key !== k || s.t0) return;
          s.t0 = P.t0 = performance.now();
          let n = 0;
          const frame = () => {
            n++;
            if (n <= 3) {
              s[`frame${n}`] = performance.now() - s.t0;
              s.parsedByFrame[n - 1] = count() > P.count;
              requestAnimationFrame(frame);
            }
          };
          requestAnimationFrame(frame);
        },
        { capture: true, once: true },
      );
    },
    [id, letter],
  );
  await sleep(20);
  await page.keyboard.press(letter);
  await page.waitForFunction(() => window.__one.frame3 > 0, null, { timeout: 5000, polling: 50 });
  samples.push(
    await page.evaluate(() => {
      const { t0, ...rest } = window.__one;
      const P = window.__d;
      return { ...rest, arrived: P.arrived && P.t0 ? +(P.arrived - P.t0).toFixed(1) : null, heldAfterHandler: P.heldAfterHandler };
    }),
  );
  await sleep(80);
}
const stats = (xs) => {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  const q = (p) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
  return { p50: q(0.5), p95: q(0.95), min: +s[0].toFixed(1), max: +s.at(-1).toFixed(1) };
};
const shown = samples.map((s) => [s.frame1, s.frame2, s.frame3][s.parsedByFrame.findIndex(Boolean)] ?? null).filter((x) => x !== null);
const out = {
  // The build says how it draws (since the one terminal); before that it was the document.
  renderer: await page.evaluate(() => window.__banyan.renderer?.() ?? "dom"),
  keyToCharacterOnScreen: stats(shown),
  keys: samples.length,
  echoArrives: stats(samples.map((s) => s.arrived)),
  /** The share of keys whose echo was already in the terminal's buffer when the page's handling of the message returned. */
  parsedAtOnce: +(samples.filter((s) => s.heldAfterHandler).length / samples.length).toFixed(2),
  frame1: stats(samples.map((s) => s.frame1)),
  frame2: stats(samples.map((s) => s.frame2)),
  /** In which frame after the key the buffer first held the character (1, 2 or 3; 0 if none). */
  firstFrameHolding: samples.reduce((a, s) => ((a[s.parsedByFrame.findIndex(Boolean) + 1] = (a[s.parsedByFrame.findIndex(Boolean) + 1] ?? 0) + 1), a), {}),
};
console.log(JSON.stringify(out, null, 1));
console.log("first samples:", JSON.stringify(samples.slice(0, 5)));
process.exit(0);

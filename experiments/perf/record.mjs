// A real Claude Code session, written down as it happens: what the person types, what Claude Code
// draws, and when. The workbench must be started with --tap <dir> (instance.sh does that for the
// stand-in; for Claude Code start it with the real program). What is written goes to the analysis
// (analyze.mjs) and is what the replay stand-in can play back.
//
//   BANYAN_PORT=7694 BANYAN_PASSPHRASE=<its passphrase> node experiments/perf/record.mjs
//
// It types like a person: letters one by one, Chinese through an input method, then prompts that
// make Claude Code read a file, run the tests and answer.
import { mkdirSync } from "node:fs";
import { connect, observe, steps } from "../phase1/drive.mjs";
import * as ui from "../phase1/page.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REPO = process.env.BANYAN_SAMPLES ?? "/root/.banyan-verify-samples-run10";
const DIR = `${REPO}/sample-backend`;
const log = (...a) => console.log(`[${new Date().toTimeString().slice(0, 8)}]`, ...a);
const { page, context, origin } = await connect();
await page.setViewportSize({ width: 1400, height: 900 });
await steps.login({ page, origin });
const api = (method, path, body) =>
  page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);

const project = (await api("POST", "/api/projects", { name: `record ${new Date().toTimeString().slice(0, 8)}`, dir: DIR })).project;
const made = (await api("POST", "/api/requirements", { projectId: project.id, title: "record", brief: "" }));
const id = made.root.id;
await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
mkdirSync("/tmp/banyan-candidate/perf", { recursive: true });
await api("POST", `/api/nodes/${id}/start`, {});
// Before the page opens the session's socket: every message's arrival is written down.
await page.evaluate(() => {
  const P = (window.__d = { t0: 0, first: 0 });
      const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
      Object.defineProperty(WebSocket.prototype, "onmessage", {
        configurable: true,
        get() {
          return this.__handler;
        },
        set(handler) {
          this.__handler = handler;
          desc.set.call(this, function (event) {
            if (P.t0 && !P.first) P.first = performance.now() - P.t0;
            handler.call(this, event);
          });
        },
      });
});
await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: made.requirement.id, node: id });
await page.waitForSelector(".term-pane.active.ready", { timeout: 15000 });
// Claude Code asks once per directory whether the person trusts it.
try {
  await steps.wait({ page }, id, "Yes, I trust this folder|manual mode on|bypass permissions on|accept edits on", 60000);
  if (/Yes, I trust this folder/.test(await steps.screen({ page }, id))) {
    await page.keyboard.press("ArrowDown");
    await sleep(250);
    await page.keyboard.press("Enter");
  }
} catch {
  /* it may already be up */
}
await steps.wait({ page }, id, "manual mode on|bypass permissions on|accept edits on", 120000);
await sleep(1500);
await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
log("Claude Code is up; typing");

/**
 * For each key: when the first output after it reaches the page from the workbench (the program's
 * echo: program, workbench and network), and when the screen has changed in a frame (a person can
 * see it then). The page's socket handlers are wrapped to see the arrival.
 */
async function typed(text, { between = 90 } = {}) {
  const rows = [];
  for (const k of text) {
    await page.evaluate(
      ([node, key]) => {
        const P = (window.__d = window.__d ?? { t0: 0 });
        const textOf = () => window.__banyan.text(node);
        const s = (window.__one = { t0: 0, first: 0, shown: 0, before: textOf() });
        Object.assign(P, { t0: 0, first: 0 });
        document.addEventListener(
          "keydown",
          (e) => {
            if (e.key !== key || s.t0) return;
            s.t0 = P.t0 = performance.now();
            const frame = () => {
              // The screen changed in this frame, and it shows the key somewhere it was not shown in
              // that many places before (a line was redrawn with it).
              if (textOf() !== s.before && textOf().split(key).length > s.before.split(key).length) return void (s.shown = performance.now() - s.t0);
              if (performance.now() - s.t0 < 4000) requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
          },
          { capture: true, once: true },
        );
      },
      [id, k],
    );
    await sleep(15);
    await page.keyboard.press(k);
    await page.waitForFunction(() => window.__one.shown > 0 || performance.now() - window.__one.t0 > 4200 || (!window.__one.t0 && false), null, { timeout: 8000, polling: 50 }).catch(() => undefined);
    rows.push(await page.evaluate(() => ({ ...window.__one, first: window.__d.first, before: undefined })));
    await sleep(between);
  }
  return rows;
}

const letters = await typed("abcdefghijklmnopqrstuvwxyz", { between: 70 });
for (let i = 0; i < 26; i++) {
  await page.keyboard.press("Backspace");
  await sleep(40);
}
await sleep(1500);
// Chinese through an input method, then the prompt.
await steps.ime({ context, page }, "这个仓库是做什么的");
await sleep(600);
await steps.ime({ context, page }, "？请读一下 README.md 和 src/accounts.js，用三句话说明。不要修改任何文件。");
await sleep(1500);
await page.keyboard.press("Enter");
const settle = async () => {
  for (;;) {
    const n = (await observe(page)).nodes.find((x) => x.id === id);
    if (n.status === "exited") return;
    if (n.status === "running" && n.agent === "waiting" && !n.attention) return;
    if (n.status === "running" && n.attention) {
      await page.keyboard.press("Enter");
    }
    await sleep(700);
  }
};
await settle();
log("first answer");
await sleep(2000);
await steps.ime({ context, page }, "把 src/accounts.js 整个文件原样打印出来，不要省略任何一行。");
await page.keyboard.press("Enter");
await settle();
log("file printed");
await sleep(2000);
await steps.ime({ context, page }, "运行 npm test，并把输出原样贴给我。");
await page.keyboard.press("Enter");
await settle();
log("tests run");
await sleep(3000);
await steps.ime({ context, page }, "用三句话总结这个仓库，每句不超过二十个字。");
await page.keyboard.press("Enter");
await settle();
await sleep(1500);
await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
await sleep(1500);

if (process.env.BANYAN_SHOT) await page.screenshot({ path: process.env.BANYAN_SHOT });
const stats = (xs) => {
  const s = xs.filter((x) => x > 0).sort((a, b) => a - b);
  if (!s.length) return { n: 0 };
  const q = (p) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: +s.at(-1).toFixed(1) };
};
console.log(
  JSON.stringify(
    {
      node: id,
      keyToFirstOutput: { ...stats(letters.map((l) => l.first)), of: letters.length },
      keyToCharacterOnScreen: { ...stats(letters.map((l) => l.shown)), of: letters.length },
    },
    null,
    1,
  ),
);
process.exit(0);

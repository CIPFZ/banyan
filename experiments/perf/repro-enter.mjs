// What the page sends when a key is typed into a session that was just entered again and resumed,
// the way step l of the scenario does after a restart of the workbench. Reproduces the failure of
// that step on 2026-12-09: the first Enter after an input-method composition went in as a newline
// instead of submitting. Everything the page sent to the session's socket is written down.
//
//   BANYAN_CDP, BANYAN_PORT, BANYAN_PASSPHRASE as for bench-page.mjs; BANYAN_RESTART=1 to stop and
//   start the workbench first (as step l does); BANYAN_VIA_TREE=1 to leave to the tree and come back.
import { spawn, execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP ?? "http://127.0.0.1:9222";
const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-verify-ui";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "ui-verify-7690";
const WORKBENCH = new URL("../../workbench/", import.meta.url).pathname;
const RESTART = process.env.BANYAN_RESTART === "1";
const VIA_TREE = process.env.BANYAN_VIA_TREE === "1";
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
// Everything the page sends on the session's socket, with the key events that led to it.
await page.evaluate(() => {
  const L = (window.__sent = []);
  const show = (s) => JSON.stringify(s).slice(0, 120);
  // What the workbench sends on a session's socket (the type of each message).
  const Orig = window.WebSocket;
  window.WebSocket = function (url, protocols) {
    const ws = new Orig(url, protocols);
    if (String(url).includes("/ws/term/")) {
      L.push(`${performance.now().toFixed(0)} socket opened`);
      ws.addEventListener("message", (e) => {
        const d = String(e.data);
        const at = d.indexOf('"t":"');
        L.push(`${performance.now().toFixed(0)} received ${at < 0 ? d.slice(0, 30) : d.slice(at + 5, d.indexOf('"', at + 5))}`);
      });
      ws.addEventListener("close", () => L.push(`${performance.now().toFixed(0)} socket closed`));
    }
    return ws;
  };
  window.WebSocket.prototype = Orig.prototype;
  Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    if (String(this.url).includes("/ws/term/")) L.push(`${performance.now().toFixed(0)} sent ${show(String(data))}`);
    return send.call(this, data);
  };
  for (const type of ["keydown", "keyup", "compositionstart", "compositionupdate", "compositionend", "input", "paste"]) {
    document.addEventListener(type, (e) => L.push(`${performance.now().toFixed(0)} ${type} ${e.key ?? ""} shift=${e.shiftKey ?? ""} isComposing=${e.isComposing ?? ""} data=${show(e.data ?? "")}`), true);
  }
});
const api = (method, path, body) =>
  page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
const state = () => page.evaluate(() => window.__banyan.state());
const screen = (id) => page.evaluate((n) => window.__banyan.text(n), id);

const serverPid = () => Number(readFileSync(`${DATA}/server.pid`, "utf8").trim().split(/\s+/)[0]);
const stopServer = () => {
  process.kill(serverPid(), "SIGKILL");
  for (let i = 0; i < 60; i++) {
    try {
      process.kill(serverPid(), 0);
    } catch {
      return;
    }
    sleepSync(500);
  }
};
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
async function startServer() {
  const out = openSync(`${DATA}/server.log`, "a");
  const child = spawn("node", ["dist/src/server.js", "--port", String(PORT), "--data", DATA, "--permission-mode", "default", "--peer-messages", "off", "--listen", "127.0.0.1"], {
    cwd: WORKBENCH,
    detached: true,
    stdio: ["ignore", out, out],
    env: { HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.LOGNAME, SHELL: "/bin/bash", PATH: "/root/.nvm/versions/node/v22.23.3/bin:/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin", TZ: "Asia/Shanghai", LANG: "C.UTF-8" },
  });
  child.unref();
  closeSync(out);
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(ORIGIN, { headers: { origin: ORIGIN } });
      if (res.status === 200) return;
    } catch {
      /* not yet */
    }
    await sleep(500);
  }
  throw new Error("the workbench did not start");
}

if (RESTART) {
  stopServer();
  await sleep(500);
  await startServer();
  await sleep(2500);
}
let s = await state();
const find = (name) => s.nodes.find((n) => n.name === name);
const root = s.nodes.find((n) => n.kind === "project");
const target = find(process.env.BANYAN_TARGET ?? "expiry-display") ?? find("account-export") ?? root;
console.log("after the restart:", root.name, root.status, "|", target.name, target.status);

const go = async (n) => {
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: s.requirements.find((r) => r.id === n.requirementId).projectId, q: n.requirementId, n: n.id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(350);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
await go(root);
if (VIA_TREE) {
  await page.click('[data-slot="node-header"] [data-action="back-to-tree"]');
  await sleep(600);
  await page.click(`[role="treeitem"][data-node="${root.id}"]`);
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(500);
}
await go(target);
if (process.env.BANYAN_END_FIRST === "1" && (await state()).nodes.find((n) => n.id === target.id).status === "running") {
  await api("POST", `/api/nodes/${target.id}/stop`, { method: "terminate" });
  await sleep(1500);
}
if ((await state()).nodes.find((n) => n.id === target.id).status !== "running") {
  await page.click('[data-slot="active-controls"] [data-action="resume"], [data-page="no-screen"] [data-action="resume"]');
  for (let i = 0; i < 120 && (await state()).nodes.find((n) => n.id === target.id).status !== "running"; i++) await sleep(250);
}
for (let i = 0; i < 360 && !/manual mode on|bypass permissions on|accept edits on/.test(await screen(target.id)); i++) await sleep(500);
await sleep(Number(process.env.BANYAN_WAIT_MS ?? 0));
await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
const received = await page.evaluate(() => window.__sent.filter((l) => /received|socket/.test(l)).join("\n"));
await page.evaluate(() => (window.__sent.length = 0));
const text = process.env.BANYAN_TEXT ?? "只回复两个字：收到";
const cdp = await context.newCDPSession(page);
for (let i = 1; i <= text.length; i++) {
  await cdp.send("Input.imeSetComposition", { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
  await sleep(50);
}
await cdp.send("Input.insertText", { text });
await cdp.detach();
await sleep(Number(process.env.BANYAN_BEFORE_ENTER_MS ?? 0));
await page.keyboard.press("Enter");
await sleep(2500);
const lines = await page.evaluate(() => window.__sent.splice(0));
console.log("on the session's socket up to then:\n" + received);
const node = (await state()).nodes.find((n) => n.id === target.id);
const timeline = await api("GET", `/api/nodes/${target.id}/timeline`);
console.log(lines.join("\n"));
console.log("node after:", node.status, node.agentState, "| last events:", timeline.timeline.slice(-3).map((e) => `${e.at.slice(11, 19)} ${e.event}${e.matched ? "" : " (not matched)"}`).join(" ; "));
console.log("screen tail:", (await screen(target.id)).split("\n").map((l) => l.trim()).filter(Boolean).slice(-5).join(" / ").slice(0, 400));
await page.screenshot({ path: "/tmp/banyan-candidate/lc-shots/perf-enter-repro.png" });
process.exit(0);

// The copy the owner uses: selecting text in a Claude Code session on the page puts it on the
// clipboard. Claude Code takes the selection itself (it has the terminal's mouse) and asks the
// terminal to copy (OSC 52); on a page that is not a secure origin the browser has no Clipboard
// API, and until 2026-12-11 nothing reached the clipboard there. Checked with real Claude Code on
// an origin that is not secure (see keys.mjs for how such an origin is served):
//
//   BANYAN_ORIGIN=http://<a name>:<port> BANYAN_PASSPHRASE=… node experiments/clipboard/in-claude-code.mjs
//
// BANYAN_CDP, BANYAN_DATA (a directory with a trusted local clone of sample-backend), BANYAN_PORT as
// for experiments/perf. The session is stopped at the end, also when something fails.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const ORIGIN = (process.env.BANYAN_ORIGIN ?? "").replace(/\/$/, "");
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-verify-samples";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CDP || !PASSPHRASE || !/^http:\/\//.test(ORIGIN) || /localhost|127\.0\.0\.1|\[::1\]/.test(ORIGIN)) {
  console.error("要 BANYAN_CDP、BANYAN_PASSPHRASE，和一个不是本机安全来源的 BANYAN_ORIGIN（例如 http://banyan.test:7694）");
  process.exit(2);
}
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 200)));
await page.goto(`${ORIGIN}/`);
await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
if (await page.$("[data-page=enter] input")) {
  await page.fill("[data-page=enter] input", PASSPHRASE);
  await page.click("[data-page=enter] button[type=submit]");
}
await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
const api = (method, path, body) =>
  page.evaluate(
    ([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()),
    [method, path, body],
  );
const state = () => api("GET", "/api/state");
const screen = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const show = async (id) => {
  const n = (await state()).nodes.find((x) => x.id === id);
  const requirement = (await state()).requirements.find((x) => x.id === n.requirementId);
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: requirement.projectId, q: requirement.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(400);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
/** Waits until Claude Code is up (the question of trust is answered with yes) and echoes a key. */
const listening = async (id) => {
  for (let i = 0; i < 100; i++) {
    const t = await screen(id);
    if (/manual mode on|bypass permissions on|accept edits on/.test(t)) break;
    if (/Yes, I trust this folder/.test(t)) {
      await page.keyboard.press("ArrowDown");
      await sleep(250);
      await page.keyboard.press("Enter");
    }
    await sleep(500);
  }
  for (let i = 0; i < 40; i++) {
    await page.keyboard.type("x");
    await sleep(300);
    const lines = (await screen(id)).split("\n").filter(Boolean);
    const box = (lines.findLast((l) => /^\s*❯/.test(l)) ?? "").replace(/^\s*❯\s*/, "").trim();
    if (/x/.test(box)) {
      for (let k = 0; k < box.length; k++) await page.keyboard.press("Backspace");
      await sleep(400);
      return true;
    }
  }
  return false;
};
const out = { origin: ORIGIN, errors };
const project = (await api("POST", "/api/projects", { name: `copy ${new Date().toTimeString().slice(0, 8)}`, dir: DATA })).project;
const made = await api("POST", "/api/requirements", { projectId: project.id, title: "copy", brief: "" });
const id = made.root.id;
try {
  await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id, { timeout: 20000 });
  await api("POST", `/api/nodes/${id}/start`, {});
  // The page must know the session before it is shown there, or its place falls back to the list.
  await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n && x.status === "running"), id, { timeout: 20000 });
  await show(id);
  out.listening = await listening(id);
  out.page = await page.evaluate(() => ({ isSecureContext, clipboard: typeof navigator.clipboard }));
  const cdp = await context.newCDPSession(page);
  for (let i = 1; i <= "只回答一句话：用中文介绍一下你自己。".length; i++) {
    await cdp.send("Input.imeSetComposition", { text: "只回答一句话：用中文介绍一下你自己。".slice(0, i), selectionStart: i, selectionEnd: i });
    await sleep(25);
  }
  await cdp.send("Input.insertText", { text: "只回答一句话：用中文介绍一下你自己。" });
  await cdp.detach();
  await sleep(400);
  await page.keyboard.press("Enter");
  // Until it has replied and is idle.
  for (let i = 0; i < 240; i++) {
    const n = (await state()).nodes.find((x) => x.id === id);
    if (n.agentState === "waiting" && !n.attention && i > 8) break;
    await sleep(500);
  }
  const lines = (await screen(id)).split("\n");
  // The answer is the bullet line right above the line that says the turn is done (the footer has a
  // bullet of its own, for the model).
  let row = -1;
  const done = lines.findLastIndex((l) => /^\s*✻\s/.test(l));
  for (let i = (done > 0 ? done : lines.length - 1) - 1; i > 0; i--) {
    if (/^\s*●\s/.test(lines[i] ?? "")) {
      row = i;
      break;
    }
  }
  out.replyRow = row;
  out.replyLine = (lines[row] ?? "").trim().slice(0, 60);
  out.lastLines = lines.slice(-8).map((l) => l.trimEnd().slice(0, 70));
  const box = await page.evaluate(
    (n) => {
      const r = document.querySelector(".term-pane.active .xterm-screen").getBoundingClientRect();
      const size = window.__banyan.size(n);
      return { left: r.left, top: r.top, cellW: r.width / size.cols, cellH: r.height / size.rows };
    },
    id,
  );
  // Selecting on a line of the answer, at a hand's pace: when Claude Code takes the selection it asks
  // the terminal to copy. Not every drag is taken, so a few lines are tried.
  const select = async (onRow) => {
    const y = box.top + box.cellH * (onRow + 0.5);
    await page.mouse.move(box.left + box.cellW * 3, y);
    await sleep(80);
    await page.mouse.down();
    await sleep(80);
    await page.mouse.move(box.left + box.cellW * 26, y, { steps: 14 });
    await sleep(80);
    await page.mouse.up();
    for (let i = 0; i < 12 && !(await page.evaluate(() => window.__banyan.osc52().length)); i++) await sleep(250);
    await sleep(300);
  };
  out.rowsTried = [];
  for (const candidate of [row, row + 1, row - 1, row + 2]) {
    if (candidate < 0 || !(lines[candidate] ?? "").trim()) continue;
    await select(candidate);
    out.rowsTried.push(candidate);
    if (await page.evaluate(() => window.__banyan.osc52().length)) break;
  }
  out.requests = await page.evaluate(() => window.__banyan.osc52());
  out.holds = {
    notSecure: out.page?.isSecureContext === false && out.page?.clipboard === "undefined",
    replied: row > 0 && (out.replyLine?.length ?? 0) > 4,
    // What Claude Code asked to copy is on the clipboard: a request of some length, and the copy command took it.
    copiedToClipboard: out.requests.length > 0 && out.requests.at(-1)?.ok === true && (out.requests.at(-1)?.length ?? 0) > 2,
    nothingThrew: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
  await page.screenshot({ path: join(new URL("./evidence/", import.meta.url).pathname, `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-in-claude-code.png`) });
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 400);
  out.atError = await page.evaluate(() => ({ hash: location.hash, shown: document.body.innerText.replace(/\s+/g, " ").slice(0, 160) })).catch(() => null);
  out.timeline = await api("GET", `/api/nodes/${id}/timeline`).then((r) => r.timeline.slice(-6).map((e) => `${e.at.slice(11, 19)} ${e.event} ${e.detail ?? ""}`.slice(0, 80)), () => null);} finally {
  await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
}
await api("DELETE", `/api/projects/${project.id}`).catch(() => undefined);
const file = new URL("./evidence/", import.meta.url).pathname;
await (await import("node:fs")).mkdirSync(file, { recursive: true });
writeFileSync(join(file, `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-in-claude-code.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

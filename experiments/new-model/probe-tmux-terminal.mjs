// The page's terminal with real Claude Code held by tmux (the default holder since 2026-12-22):
//   - Chinese typed through an input method reaches Claude Code and is submitted with Enter;
//   - Shift+Enter makes a new line in the input box and does not submit;
//   - a pasted text with a line break lands in the input box whole and is not submitted early;
//   - Esc interrupts a turn that is working;
//   - a long reply can be scrolled back to in the page, every line of it.
//
//   BANYAN_CDP=… BANYAN_PASSPHRASE=… BANYAN_PORT=7704 BANYAN_SAMPLES=~/.banyan-verify-samples-new \
//     node experiments/new-model/probe-tmux-terminal.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7704";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${process.env.HOME}/.banyan-verify-samples-new`;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(EVIDENCE, { recursive: true });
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
const named = async (id) => (await api("GET", "/api/state")).nodes.find((n) => n.id === id);
const text = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const waitFor = async (fn, what, ms = 120_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const idle = (id, ms = 180_000) => waitFor(async () => {
  const n = await named(id);
  return n.status === "running" && n.agentState === "waiting" ? n : undefined;
}, "the session to be idle", ms);
/** The text in Claude Code's input box (the lines after the last prompt marker). */
const inputBox = async (id) => {
  const lines = (await text(id)).split("\n");
  const at = lines.findLastIndex((l) => /^\s*❯/.test(l));
  return lines.slice(at, at + 6).join("\n");
};
const ime = async (s) => {
  const cdp = await context.newCDPSession(page);
  for (let i = 1; i <= s.length; i++) {
    await cdp.send("Input.imeSetComposition", { text: s.slice(0, i), selectionStart: i, selectionEnd: i });
    await sleep(25);
  }
  await cdp.send("Input.insertText", { text: s });
  await cdp.detach();
};

const out = { at: new Date().toISOString() };
let id;
try {
  const project = (await api("POST", "/api/projects", { name: `tmux 终端 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
  const { requirement, root } = await api("POST", "/api/requirements", { projectId: project.id, title: "tmux 下的终端" });
  id = root.id;
  await api("POST", `/api/nodes/${id}/start`, {});
  await page.waitForFunction((n) => window.__banyan?.state?.()?.nodes?.some((x) => x.id === n), id);
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: project.id, q: requirement.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 30000 });
  await idle(id, 60_000);
  out.holder = (await named(id)).holder;
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());

  // Chinese through an input method, then Enter.
  let prompts = (await named(id)).run.prompts;
  await ime("请只回复：收到中文");
  await sleep(400);
  await page.keyboard.press("Enter");
  await waitFor(async () => ((await named(id)).run.prompts === prompts + 1 ? true : undefined), "the Chinese prompt to be submitted", 30_000);
  await idle(id);
  out.chinese = /请只回复：收到中文/.test(await text(id)) && /收到中文/.test((await text(id)).split("请只回复：收到中文").pop());

  // Shift+Enter: a second line in the box, nothing submitted.
  prompts = (await named(id)).run.prompts;
  await page.keyboard.type("first-line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second-line");
  await sleep(1500);
  const box = await inputBox(id);
  out.shiftEnter = { box, prompts: (await named(id)).run.prompts };
  out.shiftEnterHolds = /first-line/.test(box) && /second-line/.test(box) && out.shiftEnter.prompts === prompts;
  // Clear the box (Ctrl+U twice clears both lines).
  for (let i = 0; i < 4; i++) await page.keyboard.press("Control+U");
  await sleep(500);

  // A paste with a line break: whole in the box, not submitted; Enter then submits it once.
  await page.evaluate((s) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", s);
    document.querySelector(".term-pane.active .xterm-helper-textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, "只回复：粘贴收到\n这是粘贴的第二行");
  await sleep(1500);
  out.paste = { box: await inputBox(id), prompts: (await named(id)).run.prompts };
  const pastedNotSubmitted = out.paste.prompts === prompts;
  await page.keyboard.press("Enter");
  await waitFor(async () => ((await named(id)).run.prompts === prompts + 1 ? true : undefined), "the paste to be submitted", 30_000);
  await idle(id);
  out.pasteHolds = pastedNotSubmitted && (await named(id)).run.prompts === prompts + 1;

  // Esc interrupts a working turn.
  prompts = (await named(id)).run.prompts;
  await ime("请用 Bash 执行 sleep 40，然后回复：睡完了");
  await page.keyboard.press("Enter");
  await waitFor(async () => ((await named(id)).agentState === "working" ? true : undefined), "the turn to be working", 30_000);
  await sleep(6000);
  await page.keyboard.press("Escape");
  const stoppedAt = Date.now();
  await waitFor(async () => (/Interrupted|interrupted/.test(await text(id)) ? true : undefined), "the interruption to show", 20_000);
  out.escSeconds = Math.round((Date.now() - stoppedAt) / 100) / 10;
  out.escHolds = !/睡完了\s*$/.test(await text(id));
  await sleep(1500);

  // A long reply: every line of it can be scrolled back to.
  await ime("请输出数字 1 到 150，每行一个，只要数字，不要别的文字，不要调用工具。");
  await page.keyboard.press("Enter");
  await sleep(3000);
  await idle(id);
  const all = (await text(id)).split("\n").map((l) => l.replace(/^[\s●⎿]+/, "").trim());
  const numbers = new Set(all.filter((l) => /^\d{1,3}$/.test(l)).map(Number));
  const missing = [];
  for (let n = 1; n <= 150; n++) if (!numbers.has(n)) missing.push(n);
  out.scrollback = { viewport: await page.evaluate((n) => window.__banyan.viewport(n), id), missing: missing.slice(0, 20), missingCount: missing.length };
  out.scrollbackHolds = missing.length === 0;

  out.holds = {
    heldByTmux: out.holder === "tmux",
    chinese: out.chinese,
    shiftEnter: out.shiftEnterHolds,
    pasteNotSubmittedEarly: out.pasteHolds,
    escInterrupts: out.escHolds,
    scrollback: out.scrollbackHolds,
    nothingThrew: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  if (id) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
}
out.pageErrors = errors;
writeFileSync(join(EVIDENCE, `${STAMP}-probe-tmux-terminal.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

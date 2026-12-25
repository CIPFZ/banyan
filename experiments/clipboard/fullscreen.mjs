// Copy and paste in a real Claude Code session that runs fullscreen (`"tui": "fullscreen"`, the
// owner's setting) under tmux, on a page that is not a secure origin, as the owner uses it: what a
// drag, the copy keys and a real paste each do, and what ends up on the clipboard (read back from a
// secure page of the same browser).
//
//   BANYAN_ORIGIN=http://banyan.test:<port> BANYAN_SECURE_ORIGIN=http://127.0.0.1:<port> BANYAN_CDP=… \
//     BANYAN_PASSPHRASE=… BANYAN_DATA=<a git repository> [BANYAN_MAC=1] node experiments/clipboard/fullscreen.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const ORIGIN = (process.env.BANYAN_ORIGIN ?? "").replace(/\/$/, "");
const SECURE = (process.env.BANYAN_SECURE_ORIGIN ?? "").replace(/\/$/, "");
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const DATA = process.env.BANYAN_DATA;
const MAC = process.env.BANYAN_MAC === "1";
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(EVIDENCE, { recursive: true });
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: SECURE });
const secure = await context.newPage();
await secure.goto(`${SECURE}/`);
const clipboard = () => secure.evaluate(() => navigator.clipboard.readText().catch((e) => `!${e}`));
const setClipboard = (t) => secure.evaluate((x) => navigator.clipboard.writeText(x), t);
const page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
// One session to the browser for the page, kept: the Mac it pretends to be goes when a session detaches.
const cdp = await context.newCDPSession(page);
if (MAC) {
  await cdp.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36", platform: "MacIntel" });
}
const errors = [];
page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 200)));
await page.goto(`${ORIGIN}/`);
await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
if (await page.$("[data-page=enter] input")) {
  await page.fill("[data-page=enter] input", PASSPHRASE);
  await page.click("[data-page=enter] button[type=submit]");
}
await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
await page.evaluate(() => {
  window.__keys = [];
  document.addEventListener("keydown", (e) => setTimeout(() => window.__keys.push(`${e.code} ctrl=${e.ctrlKey} meta=${e.metaKey} prevented=${e.defaultPrevented}`)), true);
});
const api = (method, path, body) =>
  page.evaluate(
    ([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()),
    [method, path, body],
  );
const node = async (id) => (await api("GET", "/api/state")).nodes.find((n) => n.id === id);
const screen = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const inputBox = async (id) => {
  const lines = (await screen(id)).split("\n");
  return (lines.findLast((l) => /^\s*❯/.test(l)) ?? "").replace(/^\s*❯\s*/, "").trim();
};
const out = { origin: ORIGIN, mac: MAC, errors };
const project = (await api("POST", "/api/projects", { name: `copy ${STAMP}`, dir: DATA })).project;
const { requirement, root } = await api("POST", "/api/requirements", { projectId: project.id, title: "copy" });
const id = root.id;
try {
  await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id, { timeout: 20000 });
  await api("POST", `/api/nodes/${id}/start`, {});
  for (let i = 0; i < 180 && (await node(id))?.agentState !== "waiting"; i++) await sleep(500);
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: project.id, q: requirement.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(800);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
  out.page = await page.evaluate(() => ({ isSecureContext, clipboard: typeof navigator.clipboard, platform: navigator.platform }));
  out.mouseTracking = await page.evaluate(() => document.querySelector(".term-pane.active .xterm")?.classList.contains("enable-mouse-events"));

  // 1. A real paste: the clipboard is written from the secure page, then the paste chord.
  await setClipboard("粘贴测试 paste-check");
  const pasteKey = MAC ? "Meta+v" : "Control+v";
  await page.keyboard.press(pasteKey);
  await sleep(1500);
  out.pasteKey = await page.evaluate(() => window.__keys.at(-1));
  out.afterPaste = await inputBox(id);
  // Clear the input box.
  for (let i = 0; i < 30; i++) await page.keyboard.press("Backspace");
  await sleep(500);

  // 2. A reply to select in.
  await cdp.send("Input.insertText", { text: "只回答一句话：用中文介绍一下你自己。" });
  await sleep(400);
  await page.keyboard.press("Enter");
  for (let i = 0; i < 240; i++) {
    const n = await node(id);
    if (n.agentState === "waiting" && !n.attention && i > 8) break;
    await sleep(500);
  }
  for (let i = 0; i < 60 && !/✻ .* · done /.test(await screen(id)); i++) await sleep(500);
  await sleep(1000);
  const lines = (await screen(id)).split("\n");
  const row = lines.findLastIndex((l) => /^\s*●\s/.test(l) && !/\/effort/.test(l));
  out.replyRow = row;
  out.replyLine = (lines[row] ?? "").trim().slice(0, 60);
  const box = await page.evaluate((n) => {
    const r = document.querySelector(".term-pane.active .xterm-screen").getBoundingClientRect();
    const size = window.__banyan.size(n);
    return { left: r.left, top: r.top, cellW: r.width / size.cols, cellH: r.height / size.rows };
  }, id);
  await setClipboard("before-drag");
  const osc0 = await page.evaluate(() => window.__banyan.osc52().length);
  // Not every drag is taken by Claude Code, so a few tries.
  let y = 0;
  for (let i = 0; i < 4; i++) {
    y = box.top + box.cellH * (row + 0.5);
    await page.mouse.move(box.left + box.cellW * 3, y);
    await sleep(80);
    await page.mouse.down();
    await sleep(80);
    await page.mouse.move(box.left + box.cellW * 26, y, { steps: 14 });
    await sleep(80);
    await page.mouse.up();
    await sleep(2500);
    if ((await page.evaluate(() => window.__banyan.osc52().length)) > osc0) break;
  }
  out.drag = {
    termSelection: await page.evaluate((n) => window.__banyan.selection(n), id),
    osc52: (await page.evaluate(() => window.__banyan.osc52())).slice(osc0),
    clipboard: await clipboard(),
    toast: await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent.trim()).join(" | ")),
    screenAfter: (await screen(id)).split("\n").filter((l) => /copied|复制|selection|选/i.test(l)).map((l) => l.trim().slice(0, 80)),
  };
  out.drag.tries = await page.evaluate(() => window.__banyan.osc52().length);
  out.drag.screen = (await screen(id)).split("\n").map((l) => l.trimEnd().slice(0, 70)).filter(Boolean).slice(0, 12);
  await page.screenshot({ path: join(EVIDENCE, `${STAMP}-fullscreen-drag.png`) });

  // 3. The copy chord right after the drag.
  await setClipboard("before-copy-key");
  const osc1 = await page.evaluate(() => window.__banyan.osc52().length);
  const before = await node(id);
  out.focusBeforeChord = await page.evaluate(() => ({ active: document.activeElement?.className, hasFocus: document.hasFocus() }));
  await page.keyboard.press(MAC ? "Meta+c" : "Control+c");
  await sleep(2000);
  out.copyKey = {
    key: await page.evaluate(() => window.__keys.at(-1)),
    osc52: (await page.evaluate(() => window.__banyan.osc52())).slice(osc1),
    clipboard: await clipboard(),
    stillRunning: (await node(id))?.status === "running",
    stateBefore: before?.agentState,
    screenTail: (await screen(id)).split("\n").filter(Boolean).slice(-4).map((l) => l.trim().slice(0, 80)),
    toast: await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.textContent.trim()).join(" | ")),
  };

  // 4. A drag with ⌥ (Shift elsewhere) selects in the terminal itself; the copy chord copies that.
  await setClipboard("before-forced");
  await page.keyboard.down(MAC ? "Alt" : "Shift");
  await page.mouse.move(box.left + box.cellW * 3, y);
  await page.mouse.down();
  await page.mouse.move(box.left + box.cellW * 20, y, { steps: 10 });
  await page.mouse.up();
  await page.keyboard.up(MAC ? "Alt" : "Shift");
  await sleep(500);
  const forced = await page.evaluate((n) => window.__banyan.selection(n), id);
  await page.keyboard.press(MAC ? "Meta+c" : "Control+c");
  await sleep(800);
  out.forced = { termSelection: forced, clipboard: await clipboard() };
  out.holds = {
    notSecure: out.page.isSecureContext === false,
    // A browser on Linux pastes with Ctrl+V only: pretending to be a Mac, only that ⌘V is let through.
    pasted: MAC ? out.pasteKey?.endsWith("prevented=false") : /paste-check/.test(out.afterPaste ?? ""),
    dragCopied: out.drag.clipboard.length > 4 && out.drag.clipboard !== "before-drag",
    chordCopiesAgain: out.copyKey.clipboard === out.drag.clipboard,
    chordNotSentToClaudeCode: out.copyKey.key?.endsWith("prevented=true") && out.copyKey.stillRunning,
    toldPerson: /已复制/.test(out.copyKey.toast ?? ""),
    forcedSelectionCopied: forced.length > 4 && out.forced.clipboard === forced,
    nothingThrew: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 400);
} finally {
  await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
}
await api("DELETE", `/api/projects/${project.id}`).catch(() => undefined);
writeFileSync(join(EVIDENCE, `${STAMP}-fullscreen.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

// Copy and paste in a session's terminal on a page that is not a secure origin: the owner opens the
// workbench by this machine's address over http, where the browser has no Clipboard API (2026-12-11:
// nothing copied from a Claude Code session reached the clipboard, and Ctrl+Shift+V did nothing).
// Checked with stand-ins (no Claude Code needed), on Linux keys and with a Mac emulated:
//
//   - a program's request to copy what the person selected (OSC 52) puts it on the clipboard;
//   - Ctrl+Shift+C, ⌘C and Ctrl+C with something selected copy it, and Ctrl+C then does not reach
//     the program; Ctrl+C with nothing selected is the program's own interrupt;
//   - a paste the browser delivers is sent to the session; the keys for pasting are left to the
//     browser, and a real Ctrl+V pastes (when BANYAN_SECURE_ORIGIN names a secure origin of the
//     same workbench, from whose page the clipboard is written);
//   - nothing throws.
//
//   BANYAN_ORIGIN=http://<a name>:<port> BANYAN_PASSPHRASE=… node experiments/clipboard/keys.mjs
//
// The origin must not be secure, so it must not be localhost or 127.0.0.1: start the instance with
// `--listen 127.0.0.1 --allow-host banyan.test:<port>` and the browser with
// `--host-resolver-rules="MAP banyan.test 127.0.0.1"` (see README.md). BANYAN_CDP and BANYAN_DATA as
// for experiments/perf; BANYAN_SECURE_ORIGIN, when given, is that workbench as http://127.0.0.1:<port>.
// ⌘V is looked at with a Mac emulated; the paste itself of ⌘V is the browser's on a Mac and cannot
// be exercised on another system, where the browser pastes with Ctrl+V.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const ORIGIN = (process.env.BANYAN_ORIGIN ?? "").replace(/\/$/, "");
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-clip";
const SECURE = (process.env.BANYAN_SECURE_ORIGIN ?? "").replace(/\/$/, "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!CDP || !PASSPHRASE || !/^http:\/\//.test(ORIGIN) || /localhost|127\.0\.0\.1|\[::1\]/.test(ORIGIN)) {
  console.error("要 BANYAN_CDP、BANYAN_PASSPHRASE，和一个不是本机安全来源的 BANYAN_ORIGIN（例如 http://banyan.test:7693）");
  process.exit(2);
}
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const errors = [];
/** Enters the workbench on a page that is at its origin: the passphrase once, then the state. */
const enterOn = async (page) => {
  await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
  if (await page.$("[data-page=enter] input")) {
    await page.fill("[data-page=enter] input", PASSPHRASE);
    await page.click("[data-page=enter] button[type=submit]");
  }
  await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
};
/** A page of the workbench at an origin, entered; its page errors are kept with the others. */
const open = async (origin) => {
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 200)));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${origin}/`);
  await enterOn(page);
  return page;
};
const page = await open(ORIGIN);
const api = (method, path, body) =>
  page.evaluate(
    ([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()),
    [method, path, body],
  );
const state = () => api("GET", "/api/state");
const named = async (id) => (await state()).nodes.find((n) => n.id === id) ?? null;
const screen = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const show = async (id) => {
  const n = await named(id);
  const requirement = (await state()).requirements.find((x) => x.id === n.requirementId);
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: requirement.projectId, q: requirement.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(400);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
/** A moment for the session's screen to settle (a stand-in reads the keyboard from its first moment). */
const settled = async () => sleep(700);

/** What a copy command puts on the clipboard, recorded as the browser carries it out. */
const instrument = () =>
  page.evaluate(() => {
    window.__copied = [];
    const orig = document.execCommand.bind(document);
    document.execCommand = (cmd, ...rest) => {
      const el = document.activeElement;
      const text = el && "value" in el ? el.value.substring(el.selectionStart ?? 0, el.selectionEnd ?? 0) : String(window.getSelection());
      const ok = orig(cmd, ...rest);
      window.__copied.push({ cmd, ok, text: text.slice(0, 80), used: navigator.userActivation?.isActive ?? null });
      return ok;
    };
  });
const copies = () => page.evaluate(() => window.__copied.filter((c) => c.ok && c.text !== "x"));
/** Drags over the first line of the terminal, as a person selecting does (the stand-in asks for
 *  no mouse events, so no Shift is needed; in Claude Code, which does, the selection is its own and
 *  it asks the terminal to copy). Returns the selected text. */
const pick = async (id) => {
  const box = await page.evaluate(
    (n) => {
      const r = document.querySelector(".term-pane.active .xterm-screen").getBoundingClientRect();
      const size = window.__banyan.size(n);
      return { left: r.left, top: r.top, cellW: r.width / size.cols, cellH: r.height / size.rows };
    },
    id,
  );
  await page.mouse.move(box.left + box.cellW * 2, box.top + box.cellH * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.left + box.cellW * 12, box.top + box.cellH * 0.5, { steps: 6 });
  await page.mouse.up();
  await sleep(300);
  return page.evaluate(() => window.__banyan.selection(window.__banyan.active()));
};
/** The keys pressed from then on, and whether each was prevented. */
const recordKeys = () =>
  page.evaluate(() => {
    window.__keys = [];
    document.addEventListener(
      "keydown",
      (e) => queueMicrotask(() => window.__keys.push(`${e.code} ctrl=${e.ctrlKey} meta=${e.metaKey} shift=${e.shiftKey} prevented=${e.defaultPrevented}`)),
      false,
    );
  });
const pressed = () => page.evaluate(() => window.__keys.splice(0).filter((k) => /^(KeyV|KeyC)\b/.test(k)));

const out = { origin: ORIGIN, errors };
const project = (await api("POST", "/api/projects", { name: `clipboard ${new Date().toTimeString().slice(0, 8)}`, dir: DATA })).project;
mkdirSync(join(DATA, "node-options"), { recursive: true });
/** A requirement whose one session runs the stand-in with these options. */
const session = async (title, options) => {
  const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title, brief: "" })).requirement;
  const node = (await state()).nodes.find((n) => n.requirementId === requirement.id);
  writeFileSync(join(DATA, "node-options", `${node.id}.json`), JSON.stringify(options));
  await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), node.id);
  await api("POST", `/api/nodes/${node.id}/start`, {});
  return node.id;
};
// `a`: every key is followed by a request to copy, and one comes by itself every few seconds.
const a = await session("a", { mode: "echo", osc52: true, osc52EveryMs: 4000 });
// `h`: says in hexadecimal what it receives.
const h = await session("h", { mode: "echo", hex: true });
const made = [a, h];
try {
  out.page = await page.evaluate(() => ({ isSecureContext, clipboard: typeof navigator.clipboard, platform: navigator.platform }));
  await show(a);
  await settled();
  await instrument();
  // 1. A program asks the terminal to copy, right after a key of the person's.
  await page.keyboard.type("a");
  await sleep(800);
  out.onKey = { request: (await page.evaluate(() => window.__banyan.osc52())).at(-1) ?? null, copied: (await copies()).at(-1) ?? null };
  // 2. The same when nobody has touched the page for some seconds: the browser may then refuse.
  await sleep(8000);
  const count = await page.evaluate(() => window.__banyan.osc52().length);
  for (let i = 0; i < 40 && (await page.evaluate(() => window.__banyan.osc52().length)) === count; i++) await sleep(250);
  out.withoutGesture = { request: (await page.evaluate(() => window.__banyan.osc52())).at(-1) ?? null, copied: (await copies()).at(-1) ?? null };
  // 3. Something selected, then the keys for copying.
  await page.keyboard.press("Escape");
  await sleep(300);
  const selected = await pick(a);
  let count2 = (await copies()).length;
  await page.keyboard.press("Control+Shift+c");
  await sleep(400);
  const ctrlShiftC = (await copies()).slice(count2).at(-1)?.text ?? null;
  const selectedAgain = await pick(a);
  count2 = (await copies()).length;
  await page.keyboard.press("Control+c");
  await sleep(500);
  const ctrlC = (await copies()).slice(count2).at(-1)?.text ?? null;
  out.copied = { selected, ctrlShiftC, ctrlC, selectedAgain };
  // 4. In the session that says what it receives: Ctrl+C with nothing selected reaches the program;
  //    with something selected it copies and does not reach it.
  await show(h);
  await settled();
  await page.keyboard.press("Control+c");
  await sleep(600);
  out.interruptAlone = (await screen(h)).split("03").length > 1;
  const selectedHex = await pick(h);
  const interrupts = (await screen(h)).split("03").length - 1;
  await page.keyboard.press("Control+c");
  await sleep(500);
  out.interruptAfterCopy = (await screen(h)).split("03").length - 1 > interrupts;
  out.ctrlCHex = (await copies()).at(-1)?.text ?? null;
  out.selectedHex = selectedHex;
  // 5. A paste the browser delivers (what Ctrl+V and ⌘V end in where there is no Clipboard API).
  const pasted = "hello from the clipboard";
  await page.evaluate((text) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", text);
    document.querySelector(".term-pane.active .xterm-helper-textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, pasted);
  await sleep(700);
  out.pasteSent = (await screen(h)).includes(Buffer.from(pasted).toString("hex"));
  // The keys for pasting are left to the browser.
  await recordKeys();
  for (const k of ["Control+v", "Control+Shift+v"]) await page.keyboard.press(k);
  await sleep(300);
  out.pasteKeys = await pressed();
  // 5b. A real Ctrl+V: the clipboard is written from a page of this browser that is secure (where
  //     the Clipboard API is), then the key is pressed on the page that is not.
  if (SECURE) {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: SECURE });
    const secure = await open(SECURE);
    const real = "pasted with a real Ctrl+V";
    await secure.evaluate((t) => navigator.clipboard.writeText(t), real);
    await secure.waitForFunction((t) => navigator.clipboard.readText().then((x) => x === t), real).catch(() => undefined);
    await secure.close();
    await recordKeys();
    await page.keyboard.press("Control+v");
    await sleep(800);
    out.realCtrlV = (await screen(h)).includes(Buffer.from(real).toString("hex"));
    out.realCtrlVKey = (await pressed())[0] ?? null;
  }
  // 6. A Mac, where ⌘ is the key for copying and pasting and Ctrl+C is the interrupt alone.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36", platform: "MacIntel" });
  // The override holds only while this session is attached.
  await page.reload();
  await enterOn(page);
  out.mac = await page.evaluate(() => ({ platform: navigator.platform }));
  await show(h);
  await settled();
  await instrument();
  const macSelected = await pick(h);
  const macInterrupts = (await screen(h)).split("03").length - 1;
  const macBefore = (await copies()).length;
  await page.keyboard.press("Meta+c");
  await sleep(500);
  const macCmdC = (await copies()).slice(macBefore).at(-1)?.text ?? null;
  out.macCtrlC = { macSelected, macCmdC, reachedTheProgram: (await screen(h)).split("03").length - 1 > macInterrupts };
  // Nothing selected: ⌘C copies nothing, and Ctrl+C is the interrupt.
  await page.keyboard.press("Escape");
  await sleep(300);
  const macNone = (await copies()).length;
  await page.keyboard.press("Meta+c");
  await sleep(300);
  out.macCmdCNothingSelected = (await copies()).length > macNone;
  await page.keyboard.press("Control+c");
  await sleep(600);
  out.macCtrlCInterrupts = (await screen(h)).split("03").length - 1 > macInterrupts;
  await recordKeys();
  for (const k of ["Meta+v", "Meta+Shift+v"]) await page.keyboard.press(k);
  await sleep(300);
  out.macPasteKeys = await pressed();
  await cdp.detach();
  out.holds = {
    notSecure: out.page.isSecureContext === false && out.page.clipboard === "undefined",
    osc52AfterAKey: out.onKey.request?.ok === true && out.onKey.copied?.text === "copied:a",
    selectionCopied: (ctrlShiftC?.length ?? 0) > 0 && ctrlShiftC === selected?.trim(),
    ctrlCWithSelection: (ctrlC?.length ?? 0) > 0 && ctrlC === selectedAgain?.trim(),
    ctrlCAloneInterrupts: out.interruptAlone,
    ctrlCWithSelectionDoesNotInterrupt: (out.ctrlCHex?.length ?? 0) > 0 && !out.interruptAfterCopy,
    pasteDelivered: out.pasteSent,
    pasteKeysLeftToTheBrowser: out.pasteKeys?.length === 2 && out.pasteKeys.every((k) => k.endsWith("prevented=false")),
    macCmdC: (macCmdC?.length ?? 0) > 0 && macCmdC === macSelected?.trim() && !out.macCtrlC.reachedTheProgram,
    macCtrlCInterrupts: out.macCtrlCInterrupts,
    macPasteKeysLeft: out.macPasteKeys?.length === 2 && out.macPasteKeys.every((k) => k.endsWith("prevented=false")),
    // Only when a secure origin was named, from whose page the clipboard could be written.
    realCtrlV: SECURE ? out.realCtrlV === true && out.realCtrlVKey?.endsWith("prevented=false") : true,
    nothingThrew: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 400);
} finally {
  for (const node of made) await api("POST", `/api/nodes/${node}/stop`, { method: "terminate" }).catch(() => undefined);
}
const file = new URL("./evidence/", import.meta.url).pathname;
mkdirSync(file, { recursive: true });
writeFileSync(join(file, `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-keys.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

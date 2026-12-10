// Two Claude Code sessions that Banyan started on this machine: does Claude Code's own SendMessage
// reach from one to the other, with nobody touching the receiving one, and what do Banyan's hooks
// and the two screens show of it?
//
//   BANYAN_CDP=http://127.0.0.1:9225 BANYAN_PASSPHRASE=… node experiments/messaging/sessions-message-each-other.mjs
//
// It needs a verification instance with real Claude Code (experiments/phase1/README.md), a browser
// with a debugging port (BANYAN_CDP), BANYAN_PORT (default 7690), BANYAN_PASSPHRASE and a directory
// holding a local clone of a repository already trusted by Claude Code (BANYAN_SAMPLES, holding
// sample-backend). Two feature sessions are made in one requirement; the first lists the sessions
// it can message and sends to the second by the name Claude Code gave it (the name comes from the
// session's directory); the second is left alone. Screens, hook timelines and screenshots are kept.
//
// Cross-session messaging is on in these sessions: they see every Claude Code session of this user
// on this machine. The script sends only to the session it made, by the name it read, and ends
// both sessions before it exits, also when it fails.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7690";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${process.env.HOME}/.banyan-verify-samples`;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (t, n) => t.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-n).join("\n");

if (!CDP || !PASSPHRASE) {
  console.error("要 BANYAN_CDP（带调试端口的浏览器）和 BANYAN_PASSPHRASE（验证实例的进入口令）");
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
const nodeOf = async (id) => (await state()).nodes.find((n) => n.id === id) ?? null;
const screen = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const timeline = async (id) => (await api("GET", `/api/nodes/${id}/timeline`)).timeline ?? [];
/** The session on screen, its screen arrived, the keyboard in its terminal. */
const show = async (id) => {
  const n = await nodeOf(id);
  const q = (await state()).requirements.find((x) => x.id === n.requirementId);
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: q.projectId, q: q.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(400);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
/** Waits until Claude Code echoes a key: only then does it read the keyboard (a session just started or continued shows its last screen first). */
const listening = async (id) => {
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
/** Types the way an input method does and submits; waits for the turn to end (a permission prompt is answered with its first option). */
const ask = async (id, text) => {
  await show(id);
  const ready = await listening(id);
  const cdp = await context.newCDPSession(page);
  for (let i = 1; i <= text.length; i++) {
    await cdp.send("Input.imeSetComposition", { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
    await sleep(25);
  }
  await cdp.send("Input.insertText", { text });
  await cdp.detach();
  await sleep(400);
  const at = new Date().toISOString();
  await page.keyboard.press("Enter");
  const asked = [];
  for (let i = 0; i < 300; i++) {
    const n = await nodeOf(id);
    if (n.attention && !asked.some((x) => x === n.attention)) {
      asked.push(n.attention);
      await page.keyboard.press("Enter");
    }
    if (n.agentState === "waiting" && i > 12) break;
    await sleep(500);
  }
  return { ready, at, asked, screen: tail(await screen(id), 80) };
};

const out = { at: new Date().toISOString(), hooks: [], pageErrors: errors };
const project = (await api("POST", "/api/projects", { name: `sendmessage ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
const repo = (await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" })).repo;
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "sendmessage", brief: "" })).requirement;
const a = (await api("POST", `/api/requirements/${requirement.id}/features`, { repoId: repo.id, title: "sender" })).node;
const b = (await api("POST", `/api/requirements/${requirement.id}/features`, { repoId: repo.id, title: "receiver" })).node;
out.sessions = { a: { id: a.id, cwd: a.cwd }, b: { id: b.id, cwd: b.cwd } };
const end = async () => {
  for (const id of [a.id, b.id]) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
};
try {
  await api("POST", `/api/nodes/${a.id}/start`, {});
  await api("POST", `/api/nodes/${b.id}/start`, {});
  for (const id of [a.id, b.id]) {
    await show(id);
    for (let i = 0; i < 40; i++) {
      const t = await screen(id);
      if (/manual mode on|bypass permissions on|accept edits on/.test(t)) break;
      if (/Yes, I trust this folder/.test(t)) {
        await page.keyboard.press("ArrowDown");
        await sleep(250);
        await page.keyboard.press("Enter");
      }
      await sleep(500);
    }
  }
  // What the hooks of both sessions report, in the order it arrives.
  const seen = new Map();
  for (const id of [a.id, b.id]) for (const e of await timeline(id)) seen.set(`${id} ${e.at} ${e.event}`, true);
  const poll = async () => {
    for (const [id, who] of [[a.id, "sender"], [b.id, "receiver"]]) {
      for (const e of await timeline(id)) {
        const key = `${id} ${e.at} ${e.event}`;
        if (seen.has(key)) continue;
        seen.set(key, true);
        out.hooks.push({ who, at: e.at, event: e.event, detail: String(e.detail ?? "").slice(0, 120) });
      }
    }
  };
  // 1. Who can the sender message? Claude Code names a session after its directory: "f-<id>-<two characters>".
  const stem = b.featureId.replace(/^f_/, "");
  out.listed = await ask(a.id, "请调用 ListAgents 工具，把 Peer sessions 那一段原样完整告诉我（每一行都要），不要做别的。");
  const names = [...out.listed.screen.matchAll(new RegExp(`(f-${stem}-[a-z0-9]+)\\s*\\[`, "g"))].map((m) => m[1]);
  const receiverName = names.at(-1) ?? null;
  out.receiverName = receiverName;
  out.peers = out.listed.screen.slice(out.listed.screen.lastIndexOf("Peer sessions")).split("\n").filter((l) => /interactive|busy|idle/.test(l)).map((l) => l.replace(/^(.*?)\s*\[[a-z0-9]+\]\s*·.*$/, "$1"));
  if (!receiverName) throw new Error(`发送方看不到接收方（目录 f_${stem}）`);
  await poll();
  // 2. Send to it by that name; the receiving session is not touched from here on.
  const before = (await nodeOf(b.id)).run?.runId ?? null;
  out.sent = await ask(a.id, `请用 SendMessage 工具给 ${receiverName} 发一条消息，message 填“这是来自另一个会话的测试消息。请只回复两个字：收到”。发完把工具返回的原文完整告诉我，不要做别的。`);
  await poll();
  // The receiver starts a turn of its own and answers; the sender then gets the answer as a turn of its own.
  const settles = async (id, ms) => {
    let idle = 0;
    for (let i = 0; i < ms / 500; i++) {
      await poll();
      idle = (await nodeOf(id))?.agentState === "waiting" ? idle + 1 : 0;
      if (idle >= 4) return true;
      await sleep(500);
    }
    return false;
  };
  out.receiverSettled = await settles(b.id, 90_000);
  out.senderSettledAfterReply = await settles(a.id, 60_000);
  await poll();
  out.receiver = {
    sameRun: (await nodeOf(b.id)).run?.runId === before,
    state: (await nodeOf(b.id)).agentState,
    touchedByScript: false,
  };
  await show(b.id);
  out.receiver.screen = tail(await screen(b.id), 40);
  await page.screenshot({ path: join(EVIDENCE, `${STAMP}-sessions-message-each-other-receiver.png`) });
  await show(a.id);
  await page.screenshot({ path: join(EVIDENCE, `${STAMP}-sessions-message-each-other-sender.png`) });
  out.sent.screen = tail(await screen(a.id), 60);
  out.repliedInSender = /Message from @/.test(out.sent.screen);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 400);
} finally {
  await end();
}
mkdirSync(EVIDENCE, { recursive: true });
writeFileSync(join(EVIDENCE, `${STAMP}-sessions-message-each-other.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

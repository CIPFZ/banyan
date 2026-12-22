// Probe: what Claude Code does when a session sends SendMessage to an ended session, and what the
// hooks see. Run against a verification workbench with real Claude Code and a browser debugging port.
//
//   BANYAN_CDP=http://127.0.0.1:9225 BANYAN_PASSPHRASE=… BANYAN_PORT=7691 \
//     BANYAN_SAMPLES=~/.banyan-verify-samples-new node experiments/new-model/probe-sendmessage.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7691";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${process.env.HOME}/.banyan-verify-samples-new`;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (t, n) => t.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-n).join("\n");

if (!CDP || !PASSPHRASE) {
  console.error("要 BANYAN_CDP 和 BANYAN_PASSPHRASE");
  process.exit(2);
}
mkdirSync(EVIDENCE, { recursive: true });
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
const enterOn = async (target) => {
  await target.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
  if (await target.$("[data-page=enter] input")) {
    await target.fill("[data-page=enter] input", PASSPHRASE);
    await target.click("[data-page=enter] button[type=submit]");
  }
  await target.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
};
await page.goto(`${ORIGIN}/`);
await enterOn(page);
const api = (method, path, body) =>
  page.evaluate(
    ([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()),
    [method, path, body],
  );
const state = () => api("GET", "/api/state");
const named = async (id) => (await state()).nodes.find((n) => n.id === id) ?? null;
const screen = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const timeline = async (id) => (await api("GET", `/api/nodes/${id}/timeline`)).timeline ?? [];
const show = async (id) => {
  const n = await named(id);
  const requirement = (await state()).requirements.find((x) => x.id === n.requirementId);
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: requirement.projectId, q: requirement.id, n: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(400);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
const ready = async (id) => {
  for (let i = 0; i < 80; i++) {
    const t = await screen(id);
    if (/manual mode on|bypass permissions on|accept edits on/.test(t)) return true;
    if (/Yes, I trust this folder/.test(t)) {
      await page.keyboard.press("ArrowDown");
      await sleep(250);
      await page.keyboard.press("Enter");
    }
    await sleep(500);
  }
  return false;
};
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
const ask = async (id, text, { ms = 180_000 } = {}) => {
  await show(id);
  const up = await ready(id);
  const heard = await listening(id);
  const cdp = await context.newCDPSession(page);
  for (let i = 1; i <= text.length; i++) {
    await cdp.send("Input.imeSetComposition", { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
    await sleep(20);
  }
  await cdp.send("Input.insertText", { text });
  await cdp.detach();
  await sleep(300);
  await page.keyboard.press("Enter");
  let idle = 0;
  const until = Date.now() + ms;
  for (let i = 0; Date.now() < until; i++) {
    const n = await named(id);
    idle = n.agentState === "waiting" && !n.attention ? idle + 1 : 0;
    if (idle >= 4 && i > 12) return { up, heard, screen: tail(await screen(id), 80) };
    await sleep(500);
  }
  return { up, heard, screen: tail(await screen(id), 80), timedOut: true };
};
const settles = async (id, ms) => {
  let idle = 0;
  for (let i = 0; i < ms / 500; i++) {
    idle = (await named(id))?.agentState === "waiting" ? idle + 1 : 0;
    if (idle >= 4) return true;
    await sleep(500);
  }
  return false;
};
const answer = (result, question) => result.screen.slice(result.screen.lastIndexOf(question.slice(0, 20)));
const out = { at: new Date().toISOString() };
const project = (await api("POST", "/api/projects", { name: `探针消息 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" });
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "消息探针", brief: "测试给已退出会话发消息" })).requirement;
const planner = (await state()).nodes.find((n) => n.requirementId === requirement.id);
out.planner = { id: planner.id, name: planner.sessionName };
let worker;
const end = async () => {
  for (const id of [planner.id, worker].filter(Boolean)) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
};
try {
  await api("POST", `/api/nodes/${planner.id}/start`, {});
  out.plannerName = (await named(planner.id)).sessionName;
  const opened = await ask(
    planner.id,
    `请用 banyan 的 open_session 工具开一个新会话：title 填“消息接收方”，repository 填 backend，任务书只写这一句：“只回复‘已启动’，不要调用任何工具，不要改文件。”工具返回后把返回的原文完整告诉我，不要做别的。`,
    { ms: 240_000 },
  );
  const workerNode = (await state()).nodes.find((n) => n.requirementId === requirement.id && n.id !== planner.id);
  if (!workerNode) throw new Error("没有开出第二个会话");
  worker = workerNode.id;
  out.worker = { id: worker, name: workerNode.sessionName };
  await settles(worker, 120_000);
  const closed = await ask(planner.id, `用 banyan 的 close_session 工具结束会话「${out.worker.name}」。工具返回后把返回的原文完整告诉我，不要做别的。`);
  out.closedAnswer = answer(closed, "用 banyan 的 close_session");
  out.workerAfterClose = { status: (await named(worker)).status };
  const before = (await timeline(planner.id)).length;
  const sent = await ask(planner.id, `现在用 SendMessage 给会话「${out.worker.name}」发这条消息：“这是一条发给已退出会话的测试消息。”把 SendMessage 返回的原文完整告诉我，不要做别的。`);
  out.sendAnswer = answer(sent, "现在用 SendMessage");
  out.sendTimedOut = !!sent.timedOut;
  out.plannerTimelineAfterSend = (await timeline(planner.id)).slice(before).filter((e) => /SendMessage|message|PreToolUse|PostToolUse|Failure/.test(`${e.event} ${e.detail ?? ""}`));
  out.plannerAfterSend = { mail: (await named(planner.id)).mail, waitingFor: (await named(planner.id)).waitingFor, attention: (await named(planner.id)).attention };
  out.workerAfterSend = { status: (await named(worker)).status, timeline: (await timeline(worker)).slice(-8) };
  out.openedAnswer = answer(opened, "请用 banyan 的 open_session");
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  await end();
}
writeFileSync(join(EVIDENCE, `${STAMP}-probe-sendmessage.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

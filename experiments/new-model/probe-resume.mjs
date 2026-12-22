// Real Claude Code probe for resume_session in the new model: open a member, close it, resume it,
// then send it a message and see it answer in the same conversation.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7695";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${process.env.HOME}/.banyan-verify-samples-new`;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (t, n) => t.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-n).join("\n");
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
  await page.waitForFunction((nodeId) => window.__banyan?.state?.()?.nodes?.some((x) => x.id === nodeId), id, { timeout: 15000 });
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
const ask = async (id, text, { ms = 240_000 } = {}) => {
  await show(id);
  await ready(id);
  await listening(id);
  const cdp = await context.newCDPSession(page);
  for (let i = 1; i <= text.length; i++) {
    await cdp.send("Input.imeSetComposition", { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
    await sleep(15);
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
    if (idle >= 4 && i > 12) return { screen: tail(await screen(id), 80), timedOut: false };
    await sleep(500);
  }
  return { screen: tail(await screen(id), 80), timedOut: true };
};
const waitFor = async (fn, what, ms = 180_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const out = { at: new Date().toISOString() };
const project = (await api("POST", "/api/projects", { name: `继续验证 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" });
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "继续会话", brief: "验证 resume_session" })).requirement;
const lead = (await state()).nodes.find((n) => n.requirementId === requirement.id);
let child;
try {
  await api("POST", `/api/nodes/${lead.id}/start`, {});
  await ask(lead.id, "请用 banyan 的 open_session 工具开一个新会话：title 填“继续成员”，repository 填 backend，brief 写“只回复‘已启动’，不要调用任何工具，不要改文件。”工具返回后把返回的原文完整告诉我，不要做别的。");
  child = await waitFor(async () => (await state()).nodes.find((n) => n.requirementId === requirement.id && n.id !== lead.id), "member session");
  await waitFor(async () => {
    const n = await named(child.id);
    return n?.agentState === "waiting" && (n.run?.prompts ?? 0) > 0 ? n : undefined;
  }, "member to run its brief");
  out.opened = { name: child.sessionName, status: (await named(child.id)).status, prompts: (await named(child.id)).run.prompts };
  const closed = await ask(lead.id, `用 banyan 的 close_session 工具结束会话「${child.sessionName}」。把返回的原文完整告诉我。`);
  await waitFor(async () => ((await named(child.id)).status === "exited" ? true : undefined), "member to exit");
  out.closed = { screen: closed.screen.slice(-500), status: (await named(child.id)).status };
  const resumed = await ask(lead.id, `用 banyan 的 resume_session 工具让会话「${child.sessionName}」接着原来的对话运行。把返回的原文完整告诉我。`);
  await waitFor(async () => ((await named(child.id)).status === "running" ? true : undefined), "member to resume");
  const afterResume = await named(child.id);
  out.resumed = { screen: resumed.screen.slice(-500), status: afterResume.status, resumedFrom: afterResume.run?.resumedFrom ?? null };
  const messaged = await ask(lead.id, `用 SendMessage 给「${child.sessionName}」发消息：“接着刚才，只回复‘已继续’，不要调用任何工具。”把返回的原文完整告诉我。`, { ms: 120_000 });
  const received = await waitFor(async () => {
    const tl = await timeline(child.id);
    return tl.some((e) => e.event === "UserPromptSubmit" && /另一个会话/.test(String(e.detail))) ? true : undefined;
  }, "member to receive the message");
  await waitFor(async () => ((await named(child.id)).agentState === "waiting" ? true : undefined), "member to answer");
  await show(child.id);
  out.childScreen = tail(await screen(child.id), 30);
  out.holds = {
    opened: out.opened.status === "running" && out.opened.prompts > 0,
    closed: out.closed.status === "exited",
    resumedSameConversation: out.resumed.status === "running" && !!out.resumed.resumedFrom,
    receivedMessageAfterResume: received === true,
    answeredAfterResume: /已继续/.test(out.childScreen),
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  for (const id of [child?.id, lead.id].filter(Boolean)) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
}
writeFileSync(join(EVIDENCE, `${STAMP}-probe-resume.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

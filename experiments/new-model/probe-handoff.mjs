// Real Claude Code probe for handoff and the message ledger:
// - the lead opens a member; the member sends a report to the lead (message ledger records it);
// - the lead calls handoff_session; a new lead starts and the old lead ends;
// - the member sends to the old lead's name (SendMessage fails), becoming a pending message for the new lead;
// - the new lead receives it on its next prompt, and closes the member through close_session.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7693";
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
const typePrompt = async (id, text) => {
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
};
const ask = async (id, text, { ms = 240_000 } = {}) => {
  await typePrompt(id, text);
  let idle = 0;
  const until = Date.now() + ms;
  for (let i = 0; Date.now() < until; i++) {
    const n = await named(id);
    idle = n.agentState === "waiting" && !n.attention ? idle + 1 : 0;
    if (idle >= 4 && i > 12) return { screen: tail(await screen(id), 90), timedOut: false };
    await sleep(500);
  }
  return { screen: tail(await screen(id), 90), timedOut: true };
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
const project = (await api("POST", "/api/projects", { name: `接替验证 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" });
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "接替与消息", brief: "验证接替" })).requirement;
const lead = (await state()).nodes.find((n) => n.requirementId === requirement.id);
out.lead = { id: lead.id, name: lead.sessionName };
let child;
let newLead;
try {
  await api("POST", `/api/nodes/${lead.id}/start`, {});
  const leadName = lead.sessionName;
  const opened = await ask(
    lead.id,
    `请用 banyan 的 open_session 工具开一个新会话：title 填“成员”，repository 填 backend，brief 写“你是成员。请用 SendMessage 给会话「${leadName}」发一条消息：成员已启动。然后不要做别的。”工具返回后把返回的原文完整告诉我，不要做别的。`,
  );
  out.opened = opened;
  child = await waitFor(async () => (await state()).nodes.find((n) => n.requirementId === requirement.id && n.id !== lead.id), "member session");
  out.child = { id: child.id, name: child.sessionName, title: child.name, status: child.status, openerId: child.openerId };
  const report = await waitFor(async () => (await state()).messages.find((m) => m.requirementId === requirement.id && m.from === child.id && m.text.includes("成员已启动")), "member report message", 180_000);
  out.reportMessage = { from: report.fromName, to: report.toName, text: report.text, status: report.status };
  // Ask the old lead to hand off. The old session is stopped after the successor starts, so do not wait for its turn to end.
  const oldName = lead.sessionName;
  await typePrompt(lead.id, "请调用 banyan 的 handoff_session 工具，summary 写“交接：成员已启动，接下来由你负责。”调用后不用做别的。");
  newLead = await waitFor(async () => (await state()).nodes.find((n) => n.requirementId === requirement.id && n.id !== lead.id && n.id !== child.id && n.entry), "new lead");
  out.newLead = { id: newLead.id, name: newLead.sessionName, entry: newLead.entry, succeedsId: newLead.succeedsId, brief: newLead.brief, status: newLead.status };
  await waitFor(async () => ((await named(lead.id)).status === "exited" ? true : undefined), "old lead to exit");
  out.oldLeadAfterHandoff = { status: (await named(lead.id)).status, replacedBy: (await named(lead.id)).replacedBy };
  out.aliasWorks = (await state()).nodes.find((n) => n.id === newLead.id)?.succeedsId === lead.id;

  // The member sends to the old lead's name; it fails in Claude Code, and the hook records it pending for the new lead.
  const childName = child.sessionName;
  await ask(child.id, `用 SendMessage 给会话「${oldName}」发消息：“给旧名字的报告”。把返回的原文告诉我。`, { ms: 120_000 });
  const pending = await waitFor(async () => (await state()).messages.find((m) => m.requirementId === requirement.id && m.text === "给旧名字的报告"), "pending message to old name");
  out.pending = { to: pending.to, toName: pending.toName, status: pending.status, expectedTo: newLead.id };

  // The new lead's next prompt hands the pending message over.
  const answered = await ask(newLead.id, "请查看你收到的消息，然后只回复‘收到’。", { ms: 180_000 });
  out.newLeadAfterPrompt = answered;
  const delivered = await waitFor(async () => (await state()).messages.find((m) => m.text === "给旧名字的报告" && m.status === "delivered"), "pending delivered");
  out.delivered = { status: delivered.status, deliveredAt: delivered.deliveredAt };

  // The new lead inherits management of the old lead's children.
  const closed = await ask(newLead.id, `用 banyan 的 close_session 工具结束会话「${childName}」。把返回的原文完整告诉我。`, { ms: 180_000 });
  out.closed = closed;
  await waitFor(async () => ((await named(child.id)).status === "exited" ? true : undefined), "member to exit");
  out.childAfterClose = (await named(child.id)).status;
  out.holds = {
    openedMember: !!child && child.status === "running",
    reportRecorded: report.status === "delivered" && report.to === lead.id,
    handoffCreatedNewLead: !!newLead && newLead.entry === true && newLead.succeedsId === lead.id,
    oldLeadEnded: out.oldLeadAfterHandoff.status === "exited",
    pendingToNewLead: pending.status === "pending" && pending.to === newLead.id,
    deliveredOnNextPrompt: delivered.status === "delivered" && /收到/.test(answered.screen),
    newLeadClosedChild: out.childAfterClose === "exited",
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
  out.partial = { newLead, child };
} finally {
  for (const id of [newLead?.id, child?.id, lead.id].filter(Boolean)) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
}
writeFileSync(join(EVIDENCE, `${STAMP}-probe-handoff.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

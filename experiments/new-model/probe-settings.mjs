// Probe: preauthorizing banyan MCP tools through the session settings, and whether PreCompact
// hooks fire in this Claude Code build. Run against a verification workbench started with
// --permission-mode default and a browser debugging port.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7691";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${homedir()}/.banyan-verify-samples-new`;
const DATA = process.env.BANYAN_DATA ?? `${homedir()}/.banyan-verify-new`;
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
  // Wait until the page's own state has the new node; setting the route before that makes the
  // page fall back to the project and drop the node from the address bar.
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
const typeAndEnter = async (text) => {
  const cdp = await context.newCDPSession(page);
  for (let i = 1; i <= text.length; i++) {
    await cdp.send("Input.imeSetComposition", { text: text.slice(0, i), selectionStart: i, selectionEnd: i });
    await sleep(15);
  }
  await cdp.send("Input.insertText", { text });
  await cdp.detach();
  await sleep(250);
  await page.keyboard.press("Enter");
};
const ask = async (id, text, { ms = 180_000 } = {}) => {
  await show(id);
  await ready(id);
  await listening(id);
  await typeAndEnter(text);
  let idle = 0;
  const until = Date.now() + ms;
  for (let i = 0; Date.now() < until; i++) {
    const n = await named(id);
    idle = n.agentState === "waiting" && !n.attention ? idle + 1 : 0;
    if (idle >= 4 && i > 12) return { screen: tail(await screen(id), 80) };
    await sleep(500);
  }
  return { screen: tail(await screen(id), 80), timedOut: true };
};
const out = { at: new Date().toISOString() };
const project = (await api("POST", "/api/projects", { name: `设置探针 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" });
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "设置探针", brief: "测试预授权和压缩钩子" })).requirement;
const planner = (await state()).nodes.find((n) => n.requirementId === requirement.id);
out.planner = { id: planner.id, name: planner.sessionName };
try {
  // Edit the node's settings before starting it: allow the banyan sessions tool and register PreCompact.
  const settingsPath = join(DATA, "nodes", planner.id, "settings.json");
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  settings.permissions = { allow: ["mcp__banyan__sessions"] };
  settings.hooks = settings.hooks ?? {};
  settings.hooks.PreCompact = settings.hooks.SessionStart;
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  out.settingsEdited = { path: settingsPath, permissions: settings.permissions, hasPreCompact: !!settings.hooks.PreCompact };

  await api("POST", `/api/nodes/${planner.id}/start`, {});
  const result = await ask(planner.id, "请调用 banyan 的 sessions 工具，把返回的原文完整告诉我。");
  const afterTool = await named(planner.id);
  out.preauthorized = {
    attention: afterTool.attention,
    screen: result.screen,
    timeline: (await timeline(planner.id)).filter((e) => /sessions|Permission|PreToolUse|PostToolUse/.test(`${e.event} ${e.detail ?? ""}`)).slice(-15),
  };
  // Make a little conversation, then ask Claude Code to compact.
  await ask(planner.id, "请用一句话回答：1+1 等于几？不要调用工具。");
  await show(planner.id);
  await ready(planner.id);
  await listening(planner.id);
  const beforeCompact = (await timeline(planner.id)).length;
  await typeAndEnter("/compact");
  let compactEvent = null;
  for (let i = 0; i < 80; i++) {
    const tl = await timeline(planner.id);
    const hit = tl.slice(beforeCompact).find((e) => /PreCompact|PostCompact|compact/i.test(`${e.event} ${e.detail ?? ""}`));
    if (hit) { compactEvent = hit; break; }
    await sleep(500);
  }
  out.compact = {
    event: compactEvent,
    timelineAfter: (await timeline(planner.id)).slice(beforeCompact).slice(-15),
    screen: tail(await screen(planner.id), 50),
  };
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  await api("POST", `/api/nodes/${planner.id}/stop`, { method: "terminate" }).catch(() => undefined);
}
writeFileSync(join(EVIDENCE, `${STAMP}-probe-settings.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

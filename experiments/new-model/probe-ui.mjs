// Real browser walkthrough of the new UI: group view, new session dialog, terminal entry, reload,
// and archiving a requirement.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7694";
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
const waitFor = async (fn, what, ms = 30000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const out = { at: new Date().toISOString() };
const project = (await api("POST", "/api/projects", { name: `界面走查 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" });
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "界面走查", brief: "验证群视图和终端" })).requirement;
const lead = (await state()).nodes.find((n) => n.requirementId === requirement.id);
try {
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}`), { p: project.id, q: requirement.id });
  await page.waitForSelector('[data-slot="group-view"]', { timeout: 15000 });
  out.groupView = true;
  out.leadCard = await page.evaluate((id) => {
    const el = document.querySelector(`[data-node="${id}"]`);
    return el ? el.textContent.replace(/\s+/g, " ").trim().slice(0, 120) : null;
  }, lead.id);
  out.newSessionButton = !!(await page.$('[data-action="new-session"]'));

  // Create a session through the page's dialog (no repository, no brief: it starts in the project directory).
  await page.click('[data-action="new-session"]');
  await page.waitForSelector('[role="dialog"] #session-title', { timeout: 10000 });
  await page.fill("#session-title", "界面成员");
  await page.click('[role="dialog"] button[type="submit"]');
  const created = await waitFor(async () => (await state()).nodes.find((n) => n.requirementId === requirement.id && n.name === "界面成员"), "new session in state");
  out.createdSession = { id: created.id, name: created.sessionName, title: created.name, status: created.status, openerId: created.openerId };
  await page.waitForSelector('[data-slot="node-header"]', { timeout: 20000 });
  out.enteredTerminal = true;
  await page.waitForSelector(".term-pane.active.ready", { timeout: 30000 });
  out.terminalReady = true;
  out.nodeOnScreen = await page.evaluate(() => window.__banyan.state().nodes.find((n) => n.id === location.hash.split("/n/")[1])?.name ?? null);

  // Reload: the page returns to the same session and its terminal.
  await page.reload();
  await enterOn(page);
  await page.waitForSelector('[data-slot="node-header"]', { timeout: 20000 });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 30000 });
  out.reloadedToSession = (await page.evaluate(() => location.hash)).includes(created.id);
  out.terminalAfterReload = true;

  // Back to the group view.
  await page.click('[data-action="back-to-tree"]');
  await page.waitForSelector('[data-slot="group-view"]', { timeout: 15000 });
  out.backToGroup = true;

  // Stop all sessions, then archive the requirement through the menu.
  for (const n of (await state()).nodes.filter((n) => n.requirementId === requirement.id)) {
    if (n.status === "running" || n.status === "unverified") await api("POST", `/api/nodes/${n.id}/stop`, { method: "terminate" });
  }
  await waitFor(async () => (await state()).nodes.filter((n) => n.requirementId === requirement.id).every((n) => n.status !== "running" && n.status !== "unverified"), "sessions to stop");
  await page.click('[data-action="requirement-more"]');
  await page.waitForSelector('[data-action="archive-requirement"]', { timeout: 10000 });
  await page.click('[data-action="archive-requirement"]');
  const archived = await waitFor(async () => (await state()).requirements.find((r) => r.id === requirement.id && r.archivedAt), "archived requirement");
  out.archived = !!archived.archivedAt;
  out.holds = {
    groupView: out.groupView === true,
    leadCard: /负责人/.test(out.leadCard ?? ""),
    newSessionButton: out.newSessionButton === true,
    dialogCreatedSession: !!created && created.openerId === null,
    enteredTerminal: out.enteredTerminal === true && out.terminalReady === true,
    reloadedToSession: out.reloadedToSession === true && out.terminalAfterReload === true,
    backToGroup: out.backToGroup === true,
    archived: out.archived === true,
    noPageErrors: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  for (const n of (await state()).nodes.filter((n) => n.requirementId === requirement.id)) {
    if (n.status === "running" || n.status === "unverified") await api("POST", `/api/nodes/${n.id}/stop`, { method: "terminate" }).catch(() => undefined);
  }
}
out.pageErrors = errors;
writeFileSync(join(EVIDENCE, `${STAMP}-probe-ui.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

// Real browser walkthrough of requirement archive, restore and delete through the page menus.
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
const waitFor = async (fn, what, ms = 20000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const out = { at: new Date().toISOString() };
const project = (await api("POST", "/api/projects", { name: `生命周期走查 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" });
const requirement = (await api("POST", "/api/requirements", { projectId: project.id, title: "生命周期需求", brief: "归档、恢复、删除" })).requirement;
try {
  // Navigate only once the page's own state has the requirement; earlier, the page falls back to the project.
  await page.waitForFunction((id) => window.__banyan?.state?.()?.requirements?.some((r) => r.id === id), requirement.id, { timeout: 15000 });
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}`), { p: project.id, q: requirement.id });
  await page.waitForSelector('[data-slot="group-view"]', { timeout: 15000 });
  await page.click('[data-action="requirement-more"]');
  await page.waitForSelector('[data-action="archive-requirement"]', { timeout: 10000 });
  await page.click('[data-action="archive-requirement"]');
  await waitFor(async () => (await state()).requirements.find((r) => r.id === requirement.id && r.archivedAt), "archived");
  out.archived = true;

  // Open the archived requirement from the sidebar, then restore it through its menu.
  await page.waitForSelector('[data-action="toggle-archive"]', { timeout: 10000 });
  await page.click('[data-action="toggle-archive"]');
  await page.waitForSelector(`[data-slot="archived"] [data-req="${requirement.id}"]`, { timeout: 10000 });
  await page.click(`[data-slot="archived"] [data-req="${requirement.id}"]`);
  await page.waitForSelector('[data-slot="group-view"] [data-slot="archived-mark"]', { timeout: 15000 });
  // An archived requirement is restored by the button beside its title (the menu leaves it out).
  await page.click('[data-slot="group-view"] button[data-action="restore-requirement"]');
  await waitFor(async () => {
    const r = (await state()).requirements.find((x) => x.id === requirement.id);
    return r && !r.archivedAt ? true : undefined;
  }, "restored");
  out.restored = true;

  // Delete it through the menu and confirm dialog.
  await page.click('[data-action="requirement-more"]');
  await page.waitForSelector('[data-action="delete-requirement"]', { timeout: 10000 });
  await page.click('[data-action="delete-requirement"]');
  await page.waitForSelector('[role="alertdialog"] [data-action="confirm"]', { timeout: 10000 });
  await page.click('[role="alertdialog"] [data-action="confirm"]');
  await waitFor(async () => !(await state()).requirements.some((r) => r.id === requirement.id), "deleted");
  out.deleted = true;
  out.holds = { archived: out.archived, restored: out.restored, deleted: out.deleted, noPageErrors: errors.length === 0 };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
}
out.pageErrors = errors;
writeFileSync(join(EVIDENCE, `${STAMP}-probe-ui-lifecycle.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

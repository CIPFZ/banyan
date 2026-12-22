// Real browser: a session's commits and uncommitted files on its card and in the inspector, and its
// opener named by title. The session is made through the API and its worktree is changed with git
// directly (no Claude Code needed for what is shown).
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7697";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES ?? `${process.env.HOME}/.banyan-verify-samples-new`;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, "-c", "user.name=probe", "-c", "user.email=probe@localhost", ...args], { encoding: "utf8" }).trim();
mkdirSync(EVIDENCE, { recursive: true });
const browser = await chromium.connectOverCDP(CDP);
const page = await browser.contexts()[0].newPage();
await page.setViewportSize({ width: 1500, height: 900 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 200)));
const enter = async () => {
  await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
  if (await page.$("[data-page=enter] input")) {
    await page.fill("[data-page=enter] input", PASSPHRASE);
    await page.click("[data-page=enter] button[type=submit]");
  }
  await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
};
await page.goto(`${ORIGIN}/`);
await enter();
const api = (method, path, body) =>
  page.evaluate(
    ([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()),
    [method, path, body],
  );
const out = { at: new Date().toISOString() };
try {
  const project = (await api("POST", "/api/projects", { name: `成果走查 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
  const repo = (await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" })).repo;
  const created = await api("POST", "/api/requirements", { projectId: project.id, title: "成果可见", brief: "卡片和检查器" });
  const session = (await api("POST", `/api/requirements/${created.requirement.id}/sessions`, { title: "成员", repoId: repo.id })).node;
  writeFileSync(join(session.cwd, "a.txt"), "a\n");
  git(session.cwd, "add", "-A");
  git(session.cwd, "commit", "-q", "-m", "加了 a");
  writeFileSync(join(session.cwd, "dirty.txt"), "x\n");
  // A page that connects has the work read again.
  await page.reload();
  await enter();
  await page.waitForFunction((id) => window.__banyan?.state?.()?.requirements?.some((r) => r.id === id), created.requirement.id, { timeout: 15000 });
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}`), { p: project.id, q: created.requirement.id });
  await page.waitForSelector(`[data-node="${session.id}"] [data-slot="card-work"]`, { timeout: 20000 });
  out.card = await page.evaluate((id) => document.querySelector(`[data-node="${id}"]`)?.textContent.replace(/\s+/g, " ").trim(), session.id);
  out.cardWork = await page.evaluate((id) => document.querySelector(`[data-node="${id}"] [data-slot="card-work"]`)?.textContent.trim(), session.id);
  await page.screenshot({ path: join(EVIDENCE, `${STAMP}-ui-work-card.png`) });

  // Enter the session and open its details.
  await page.click(`[data-node="${session.id}"]`);
  await page.waitForSelector('[data-slot="node-header"]', { timeout: 15000 });
  await page.click('[data-action="more"]');
  await page.click('[data-action="toggle-inspector"]');
  await page.waitForSelector('[data-slot="work-commits"]', { timeout: 15000 });
  out.inspectorCommits = await page.evaluate(() => document.querySelector('[data-slot="work-commits"]')?.textContent.replace(/\s+/g, " ").trim());
  out.inspectorUncommitted = await page.evaluate(() => document.querySelector('[data-slot="work-uncommitted"]')?.textContent.trim());
  await page.screenshot({ path: join(EVIDENCE, `${STAMP}-ui-work-inspector.png`) });
  out.holds = {
    cardShowsWork: /已提交 1/.test(out.cardWork ?? "") && /未提交 1/.test(out.cardWork ?? ""),
    inspectorListsCommit: /加了 a/.test(out.inspectorCommits ?? ""),
    inspectorListsUncommitted: /dirty\.txt/.test(out.inspectorUncommitted ?? ""),
    noPageErrors: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
}
out.pageErrors = errors;
writeFileSync(join(EVIDENCE, `${STAMP}-probe-ui-work.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

// AT-12's bell, real Claude Code in the browser: a session asks the person a question (AskUserQuestion
// waits for a person even with bypassed permissions) while the person looks at another session.
// The bell counts it, lists it, and "前往" takes the person to that session; answering it clears it.
//
//   BANYAN_CDP=… BANYAN_PASSPHRASE=… BANYAN_PORT=7707 BANYAN_SAMPLES=<a dir with sample-backend> \
//     node experiments/new-model/probe-bell.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7707";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PASSPHRASE = process.env.BANYAN_PASSPHRASE;
const SAMPLES = process.env.BANYAN_SAMPLES;
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const STAMP = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(EVIDENCE, { recursive: true });
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = await context.newPage();
await page.setViewportSize({ width: 1500, height: 950 });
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
const named = async (id) => (await api("GET", "/api/state")).nodes.find((n) => n.id === id);
const waitFor = async (fn, what, ms = 180_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await sleep(700);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const go = async (r) => {
  await page.evaluate((x) => (location.hash = x.n ? `#/p/${x.p}/r/${x.q}/n/${x.n}` : `#/p/${x.p}/r/${x.q}`), r);
  if (r.n) await page.waitForSelector(".term-pane.active.ready", { timeout: 30000 });
  await sleep(500);
};
const out = { at: new Date().toISOString() };
const ids = [];
try {
  const project = (await api("POST", "/api/projects", { name: `铃铛 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
  const { requirement, root } = await api("POST", "/api/requirements", { projectId: project.id, title: "铃铛" });
  ids.push(root.id);
  const other = (await api("POST", `/api/requirements/${requirement.id}/sessions`, { title: "另一个会话" })).node;
  ids.push(other.id);
  for (const id of ids) await api("POST", `/api/nodes/${id}/start`, {});
  await waitFor(async () => ((await named(root.id))?.agentState === "waiting" ? true : undefined), "the lead to be up", 90_000);
  const at = { p: project.id, q: requirement.id };
  // The lead is told to ask; the person then goes to the other session and waits there.
  await go({ ...at, n: root.id });
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.insertText", { text: "请用 AskUserQuestion 工具问我一个问题：今天先做前端还是后端？给两个选项：前端、后端。拿到回答后只回复：好的。" });
  await cdp.detach();
  await sleep(300);
  await page.keyboard.press("Enter");
  await go({ ...at, n: other.id });
  const asked = await waitFor(async () => ((await named(root.id))?.attention ? (await named(root.id)).attention : undefined), "the question", 120_000);
  out.attention = asked;
  await sleep(1000);
  out.bellLabel = await page.evaluate(() => document.querySelector('[data-action="attention"]')?.getAttribute("aria-label"));
  out.screenStaysOnOther = await page.evaluate(() => location.hash);
  await page.click('[data-action="attention"]');
  await page.waitForSelector('[data-action="goto"]', { timeout: 10000 });
  out.bellList = await page.evaluate(() => document.querySelector('[data-action="goto"]')?.closest("li,div")?.textContent.replace(/\s+/g, " ").trim().slice(0, 200));
  await page.screenshot({ path: join(EVIDENCE, `${STAMP}-bell.png`) });
  await page.click('[data-action="goto"]');
  await sleep(1500);
  out.afterGoto = await page.evaluate(() => location.hash);
  // Answer it in the lead's terminal (the first choice), as the person would.
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
  await page.keyboard.press("Enter");
  await waitFor(async () => (!(await named(root.id))?.attention ? true : undefined), "the question to be answered", 60_000);
  await sleep(1500);
  out.bellAfter = await page.evaluate(() => document.querySelector('[data-action="attention"]')?.getAttribute("aria-label"));
  out.holds = {
    asked: asked?.kind === "question",
    bellCounts: /1 项/.test(out.bellLabel ?? ""),
    personNotMoved: out.screenStaysOnOther.includes(other.id),
    listed: /前端|后端|问题|待回答/.test(out.bellList ?? ""),
    gotoTakesThere: out.afterGoto.includes(root.id),
    clearedOnceAnswered: out.bellAfter === "待处理",
    nothingThrew: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  for (const id of ids) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" }).catch(() => undefined);
}
out.pageErrors = errors;
writeFileSync(join(EVIDENCE, `${STAMP}-probe-bell.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

// Real browser, real Claude Code (held by tmux): what the acceptance list asks of the page that no
// other probe looked at.
//   - AT-12: a member that ended with a message waiting for it shows the waiting message on its
//     card; after a handover the old lead is folded under 已退出 / 已接替 and the new one is on top;
//   - AT-09: the person hands the lead over from its card with the text left empty: the lead is
//     asked, summarises its work itself and calls handoff_session;
//   - AT-13: archiving while a session runs asks first, names the running sessions, and ends them.
//
//   BANYAN_CDP=… BANYAN_PASSPHRASE=… BANYAN_PORT=7706 BANYAN_SAMPLES=<a dir with sample-backend> \
//     node experiments/new-model/probe-ui-acceptance.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP;
const PORT = process.env.BANYAN_PORT ?? "7706";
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
const state = () => api("GET", "/api/state");
const named = async (id) => (await state()).nodes.find((n) => n.id === id);
const waitFor = async (fn, what, ms = 180_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await sleep(700);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const idle = (id, ms) => waitFor(async () => {
  const n = await named(id);
  return n?.status === "running" && n.agentState === "waiting" && !n.attention ? n : undefined;
}, `${id} to be idle`, ms);
const cardText = (id) => page.evaluate((n) => document.querySelector(`[data-slot="group-view"] [data-node="${n}"]`)?.textContent.replace(/\s+/g, " ").trim() ?? null, id);
const shot = (name) => page.screenshot({ path: join(EVIDENCE, `${STAMP}-ui-acceptance-${name}.png`) });

const out = { at: new Date().toISOString() };
let requirementId;
try {
  const project = (await api("POST", "/api/projects", { name: `验收走查 ${new Date().toTimeString().slice(0, 8)}`, dir: SAMPLES })).project;
  const repo = (await api("POST", `/api/projects/${project.id}/repos`, { kind: "local", location: join(SAMPLES, "sample-backend"), name: "backend", note: "" })).repo;
  const { requirement, root } = await api("POST", "/api/requirements", { projectId: project.id, title: "验收走查", brief: "接替、折叠、待送达、归档" });
  requirementId = requirement.id;
  await api("POST", `/api/nodes/${root.id}/start`, {});
  await idle(root.id, 90_000);
  // A member made from the page, ended at once: what is sent to it now waits for it.
  const member = (await api("POST", `/api/requirements/${requirement.id}/sessions`, { title: "暂停的成员", repoId: repo.id })).node;
  await api("POST", `/api/nodes/${member.id}/start`, {});
  await waitFor(async () => ((await named(member.id))?.status === "running" ? true : undefined), "the member to start");
  await sleep(4000);
  await api("POST", `/api/nodes/${member.id}/stop`, { method: "terminate" });
  await waitFor(async () => ((await named(member.id))?.status === "exited" ? true : undefined), "the member to end");
  const memberName = (await named(member.id)).sessionName;

  // The lead sends it a message (what the person types into the lead's terminal).
  await page.evaluate((r) => (location.hash = `#/p/${r.p}/r/${r.q}/n/${r.n}`), { p: project.id, q: requirement.id, n: root.id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 30000 });
  await sleep(500);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.insertText", { text: `用 SendMessage 给「${memberName}」发一句：回来以后先看一下 README。发完不要做别的。` });
  await cdp.detach();
  await sleep(300);
  await page.keyboard.press("Enter");
  await waitFor(async () => ((await state()).messages.some((m) => m.to === member.id && m.status === "pending") ? true : undefined), "the message to wait for the member", 120_000);
  await idle(root.id, 120_000);

  // AT-12: the waiting message on the member's card.
  await page.click('[data-action="back-to-tree"]');
  await page.waitForSelector('[data-slot="group-view"]');
  await page.click('[data-slot="folded"] summary');
  await sleep(500);
  out.memberCard = await cardText(member.id);
  await shot("pending");

  // AT-09: the person hands the lead over from its card, the text left empty.
  await page.click(`[data-slot="group-view"] [data-node="${root.id}"] [data-action="handoff"]`);
  await page.waitForSelector('[role="dialog"] #handoff-summary', { timeout: 10000 });
  out.handoffButton = await page.evaluate(() => document.querySelector('[role="dialog"] button[type="submit"]')?.textContent.trim());
  await page.click('[role="dialog"] button[type="submit"]');
  const successor = await waitFor(async () => (await state()).nodes.find((n) => n.requirementId === requirement.id && n.entry && n.succeedsId === root.id), "the new lead", 300_000);
  await waitFor(async () => ((await named(root.id))?.status === "exited" ? true : undefined), "the old lead to end", 60_000);
  out.successor = { name: successor.sessionName, briefStart: successor.brief?.slice(0, 200) ?? null };
  out.oldLeadTimeline = (await api("GET", `/api/nodes/${root.id}/timeline`)).timeline.filter((e) => e.event === "request").map((e) => e.detail);

  // AT-12: the new lead on top, the old one folded and marked.
  await sleep(1500);
  const folded = await page.evaluate(() => {
    const f = document.querySelector('[data-slot="folded"]');
    if (f && !f.open) f.querySelector("summary").click();
    return f?.querySelector("summary")?.textContent.trim() ?? null;
  });
  await sleep(500);
  out.groupAfterHandoff = {
    firstCard: await page.evaluate(() => document.querySelector('[data-slot="group-view"] [data-node]')?.getAttribute("data-node")),
    newLeadCard: await cardText(successor.id),
    folded,
    oldLeadCard: await page.evaluate((n) => document.querySelector(`[data-slot="folded"] [data-node="${n}"]`)?.textContent.replace(/\s+/g, " ").trim() ?? null, root.id),
  };
  await shot("after-handoff");

  // AT-13: archiving while the new lead runs asks first and names it.
  await idle(successor.id, 180_000).catch(() => undefined);
  await page.click('[data-action="requirement-more"]');
  await page.click('[data-action="archive-requirement"]');
  await page.waitForSelector('[role="alertdialog"][data-kind="archive-requirement"]', { timeout: 10000 });
  out.archiveDialog = await page.evaluate(() => document.querySelector('[role="alertdialog"]')?.textContent.replace(/\s+/g, " ").trim());
  await shot("archive-dialog");
  await page.click('[role="alertdialog"] [data-action="confirm"]');
  await waitFor(async () => ((await state()).requirements.find((r) => r.id === requirement.id)?.archivedAt ? true : undefined), "the requirement to be archived", 60_000);
  out.afterArchive = (await state()).nodes.filter((n) => n.requirementId === requirement.id).map((n) => n.status);

  out.holds = {
    pendingOnCard: /1 条待送达消息/.test(out.memberCard ?? ""),
    askedThenHandedOver: out.oldLeadTimeline.includes("handoff-asked") && out.oldLeadTimeline.includes("handoff-session") && !!out.successor.briefStart,
    newLeadOnTop: out.groupAfterHandoff.firstCard === successor.id && /入口负责人/.test(out.groupAfterHandoff.newLeadCard ?? ""),
    oldLeadFolded: /已由新会话接替/.test(out.groupAfterHandoff.oldLeadCard ?? ""),
    archiveAskedAndNamed: /还在运行/.test(out.archiveDialog ?? "") && out.afterArchive.every((s) => s !== "running"),
    nothingThrew: errors.length === 0,
  };
  out.allHold = Object.values(out.holds).every(Boolean);
} catch (e) {
  out.error = String(e?.message ?? e).slice(0, 500);
} finally {
  if (requirementId) for (const n of (await state()).nodes.filter((n) => n.requirementId === requirementId)) if (n.status === "running") await api("POST", `/api/nodes/${n.id}/stop`, { method: "terminate" }).catch(() => undefined);
}
out.pageErrors = errors;
writeFileSync(join(EVIDENCE, `${STAMP}-probe-ui-acceptance.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
process.exit(0);

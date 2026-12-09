// Nothing of one session's terminal state may reach the next one that is shown in the same
// place: when a session is entered after another left the terminal in an unusual state (mouse
// tracking, a graphics character set, no wrapping, application keys, the kitty keyboard protocol,
// the other screen…), keys must go out plainly and text must wrap as usual. One terminal serves
// the session on screen, so it has to be brought back to its first state every time.
//
//   node experiments/perf/modes.mjs
//
//   BANYAN_CDP, BANYAN_PORT, BANYAN_DATA, BANYAN_PASSPHRASE as for bench-page.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../workbench/node_modules/playwright-core/index.mjs";

const CDP = process.env.BANYAN_CDP ?? "http://127.0.0.1:9222";
const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-perf";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.connectOverCDP(CDP);
const context = browser.contexts()[0];
const page = await context.newPage();
await page.setViewportSize({ width: 1400, height: 900 });
await page.goto("about:blank");
await page.goto(`${ORIGIN}/`);
await page.waitForFunction(() => document.querySelector("[data-page=enter] input") || window.__banyan?.connected?.(), null, { timeout: 20000 });
if (await page.$("[data-page=enter] input")) {
  await page.fill("[data-page=enter] input", PASSPHRASE);
  await page.click("[data-page=enter] button[type=submit]");
}
await page.waitForFunction(() => window.__banyan?.connected?.() && window.__banyan.state?.(), null, { timeout: 20000 });
const api = (method, path, body) =>
  page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { authorization: `Bearer ${localStorage.getItem("banyan.session")}`, "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
mkdirSync(join(DATA, "node-options"), { recursive: true });
const project = (await api("POST", "/api/projects", { name: `modes ${new Date().toTimeString().slice(0, 8)}` })).project;
const make = async (title, options) => {
  const id = (await api("POST", "/api/requirements", { projectId: project.id, title, brief: "" })).root.id;
  writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify(options));
  await page.waitForFunction((n) => window.__banyan.state().nodes.some((x) => x.id === n), id);
  await api("POST", `/api/nodes/${id}/start`, {});
  return id;
};
const odd = await make("modes", { mode: "modes" });
const hex = await make("hex", { mode: "echo", hex: true });
const plain = await make("plain", { mode: "echo" });
const show = async (id) => {
  await page.evaluate((r) => (location.hash = `#/p/${r.project}/r/${r.requirement}/n/${r.node}`), { project: project.id, requirement: (await page.evaluate((n) => window.__banyan.state().nodes.find((x) => x.id === n).requirementId, id)), node: id });
  await page.waitForSelector(".term-pane.active.ready", { timeout: 20000 });
  await sleep(300);
  await page.evaluate(() => document.querySelector(".term-pane.active .xterm-helper-textarea")?.focus());
};
const text = (id) => page.evaluate((n) => window.__banyan.text(n), id);
const out = { ways: [] };
// The odd session, then the one typed into: straight after it, with the tree in between, and after
// another session was shown.
for (const [how, between] of [
  ["straight after", null],
  ["after the tree", "tree"],
  ["after another session", "plain"],
]) {
  if (between === "plain") await show(plain);
  await show(odd);
  if (between === "tree") {
    await page.click('[data-slot="node-header"] [data-action="back-to-tree"]');
    await sleep(400);
  }
  await show(hex);
  for (const key of ["q", "ArrowUp", "ArrowLeft", "Tab", "Enter"]) {
    await page.keyboard.press(key);
    await sleep(120);
  }
  // What a terminal in its first state sends: the character itself, the usual sequences of the
  // arrow keys and of Tab, and a carriage return.
  const keysPlain = /71 1b5b41 1b5b44 09 0d/.test((await text(hex)).replace(/\s+/g, " "));
  // 250 characters typed in one go wrap to the lines below (the session keeps what it echoed
  // before: only what was added counts), and a "q" is a "q" (the graphics character set would
  // draw a horizontal rule).
  await show(plain);
  const had = ((await text(plain)).match(/w/g) ?? []).length;
  await page.keyboard.type("w".repeat(250));
  await sleep(500);
  const wrappedOf = ((await text(plain)).match(/w/g) ?? []).length - had;
  await page.keyboard.press("q");
  await sleep(300);
  const graphicsLeft = /─/.test(await text(plain));
  const row = {
    how,
    keysPlain,
    mouse: await page.evaluate((n) => window.__banyan.mouseMode(n), plain),
    wrappedOf,
    graphicsLeft,
  };
  if (process.env.BANYAN_DEBUG) console.log("debug:", JSON.stringify(row));
  out.ways.push(row);
}
out.clean = out.ways.every((x) => x.keysPlain && x.mouse === "none" && x.wrappedOf === 250 && !x.graphicsLeft);
for (const id of [odd, hex, plain]) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
console.log(JSON.stringify(out));
process.exit(0);

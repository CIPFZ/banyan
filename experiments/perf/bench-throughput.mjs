// How long the workbench takes to pass a long output through, with no page: a client attached to a
// session that prints 20 000 lines at once, until the last of it has come.
//
//   node experiments/perf/bench-throughput.mjs [lines] [times]
//
//   BANYAN_PORT, BANYAN_DATA, BANYAN_PASSPHRASE as for bench-server.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "../../workbench/node_modules/ws/index.js";

const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-perf";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const LINES = Number(process.argv[2] ?? 20000);
const TIMES = Number(process.argv[3] ?? 5);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { session: token } = await (await fetch(`${ORIGIN}/api/login`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) })).json();
const api = async (method, path, body) => (await fetch(ORIGIN + path, { method, headers: { origin: ORIGIN, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
mkdirSync(join(DATA, "node-options"), { recursive: true });
const project = (await api("POST", "/api/projects", { name: `throughput ${new Date().toTimeString().slice(0, 8)}` })).project;

const cpu = () => {
  const pid = Number(readFileSync(join(DATA, "server.pid"), "utf8").trim().split(/\s+/)[0]);
  const f = readFileSync(`/proc/${pid}/stat`, "utf8");
  const rest = f.slice(f.lastIndexOf(")") + 2).split(" ");
  return (Number(rest[11]) + Number(rest[12])) / 100;
};
import { readFileSync } from "node:fs";

const rows = [];
for (let i = 0; i < TIMES; i++) {
  const made = await api("POST", "/api/requirements", { projectId: project.id, title: `burst-${i}`, brief: "" });
  const id = made.root.id;
  writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "burst", count: LINES }));
  // The client is attached first, as a page that watches a session is when its output begins.
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/term/${id}`, ["banyan.v1", `banyan.auth.${token}`], { origin: ORIGIN });
  let snapshot = false;
  let text = "";
  let messages = 0;
  let bytes = 0;
  let firstAt = 0;
  let done = () => undefined;
  const finished = new Promise((r) => (done = r));
  ws.on("message", (m, isBinary) => {
    const s = String(m);
    if (!snapshot) {
      if (s.startsWith('{"t":"snapshot"')) snapshot = true;
      return;
    }
    messages++;
    bytes += s.length;
    if (!firstAt) firstAt = performance.now();
    if (s.includes(`[stand-in] done ${LINES} lines`)) done();
  });
  await new Promise((r) => ws.on("open", () => setTimeout(r, 300)));
  const t0 = performance.now();
  const c0 = cpu();
  await api("POST", `/api/nodes/${id}/start`, {});
  await finished;
  const ms = performance.now() - t0;
  rows.push({ ms: Math.round(ms), firstOutputAfterMs: Math.round(firstAt - t0), messages, kB: Math.round(bytes / 1024), workbenchCpuMs: Math.round((cpu() - c0) * 1000) });
  ws.close();
  await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
  await sleep(300);
}
const mid = (k) => [...rows].map((r) => r[k]).sort((a, b) => a - b)[Math.floor(rows.length / 2)];
console.log(JSON.stringify({ lines: LINES, times: TIMES, median: { ms: mid("ms"), firstOutputAfterMs: mid("firstOutputAfterMs"), messages: mid("messages"), kB: mid("kB"), workbenchCpuMs: mid("workbenchCpuMs") } }));
process.exit(0);

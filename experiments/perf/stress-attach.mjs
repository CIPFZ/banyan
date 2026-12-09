// The workbench's own way of showing a session: a client attaches to a session, some time after it
// started, and must get its screen. Repeated, on fresh sessions, with next to no time between
// starting and attaching and with more.
//
//   node experiments/perf/stress-attach.mjs [times]
//
//   BANYAN_PORT, BANYAN_DATA, BANYAN_PASSPHRASE as for bench-server.mjs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "../../workbench/node_modules/ws/index.js";

const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-perf";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const TIMES = Number(process.argv[2] ?? 30);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { session: token } = await (await fetch(`${ORIGIN}/api/login`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) })).json();
const api = async (method, path, body) => (await fetch(ORIGIN + path, { method, headers: { origin: ORIGIN, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
mkdirSync(join(DATA, "node-options"), { recursive: true });

const project = (await api("POST", "/api/projects", { name: `attach ${new Date().toTimeString().slice(0, 8)}` })).project;
let failed = 0;
const times = [];
for (let i = 0; i < TIMES; i++) {
  const made = await api("POST", "/api/requirements", { projectId: project.id, title: `attach-${i}`, brief: "" });
  const id = made.root.id;
  writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify({ mode: "echo" }));
  await api("POST", `/api/nodes/${id}/start`, {});
  await sleep(i % 3 === 0 ? 0 : i % 3 === 1 ? 30 : 1500);
  const t0 = Date.now();
  const got = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/term/${id}`, ["banyan.v1", `banyan.auth.${token}`], { origin: ORIGIN });
    const timer = setTimeout(() => {
      ws.close();
      resolve(-1);
    }, 4000);
    ws.on("message", (m) => {
      if (String(m).startsWith('{"t":"snapshot"')) {
        clearTimeout(timer);
        resolve(Date.now() - t0);
        ws.close();
      }
    });
  });
  if (got < 0) {
    failed++;
    console.log(`#${i}: no screen came for ${id}`);
  } else times.push(got);
}
const sorted = [...times].sort((a, b) => a - b);
console.log(JSON.stringify({ times: TIMES, failed, ms: { p50: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) } }));
process.exit(0);

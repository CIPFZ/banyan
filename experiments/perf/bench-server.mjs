// What the workbench itself costs, without a browser: its sessions are stand-ins, and for each a
// plain WebSocket client drains what the page would get.
//
//   node experiments/perf/bench-server.mjs
//
// For each count of sessions (redrawing their screens 10 times a second):
//   mirrors    no client attached: the workbench reads the sessions and keeps their mirrors only
//   clients    a client attached to each, draining: the cost of encoding and sending as well
//   typing     with all of them attached: the way of one key to the echoing session and back
//   requests   with all of them attached: how fast the workbench answers a page's request
// and writes what it saw to evidence/<date>-server-<label>.json.
//
//   BANYAN_PORT        the workbench's port                   default 7693
//   BANYAN_DATA        the workbench's data directory         default /root/.banyan-perf
//   BANYAN_PASSPHRASE  its entry passphrase                   default perf-only
//   BANYAN_LABEL       a name for the build being measured    default before
//   BANYAN_COUNTS      the counts of sessions                 default 10,30,100
//   BANYAN_SECONDS     how long each window lasts             default 12
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "../../workbench/node_modules/ws/index.js";

const PORT = process.env.BANYAN_PORT ?? "7693";
const ORIGIN = `http://127.0.0.1:${PORT}`;
const DATA = process.env.BANYAN_DATA ?? "/root/.banyan-perf";
const PASSPHRASE = process.env.BANYAN_PASSPHRASE ?? "perf-only";
const LABEL = process.env.BANYAN_LABEL ?? "before";
const COUNTS = (process.env.BANYAN_COUNTS ?? "10,30,100").split(",").map(Number);
const SECONDS = Number(process.env.BANYAN_SECONDS ?? 12);
const EVIDENCE = new URL("./evidence/", import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toTimeString().slice(0, 8)}]`, ...a);
mkdirSync(join(DATA, "node-options"), { recursive: true });
mkdirSync(EVIDENCE, { recursive: true });

const { session: token } = await (await fetch(`${ORIGIN}/api/login`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ passphrase: PASSPHRASE }) })).json();
const api = async (method, path, body) => {
  const t0 = performance.now();
  const r = await fetch(ORIGIN + path, { method, headers: { origin: ORIGIN, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json();
  return { status: r.status, data, ms: performance.now() - t0 };
};

/** The workbench's own processor time, in hundredths of a second (as /proc counts it). */
const cpu = () => {
  const pid = Number(readFileSync(join(DATA, "server.pid"), "utf8").trim().split(/\s+/)[0]);
  const f = readFileSync(`/proc/${pid}/stat`, "utf8");
  const rest = f.slice(f.lastIndexOf(")") + 2).split(" ");
  return Number(rest[11]) + Number(rest[12]);
};
/** The workbench's memory as the kernel accounts it (resident), in MB. */
const memory = () => {
  const pid = Number(readFileSync(join(DATA, "server.pid"), "utf8").trim().split(/\s+/)[0]);
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  return Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) / 1024;
};

async function make(name, n, options) {
  const project = (await api("POST", "/api/projects", { name: `${name} ${new Date().toTimeString().slice(0, 8)}` })).data.project;
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const made = await api("POST", "/api/requirements", { projectId: project.id, title: `${name}-${i + 1}`, brief: "" });
    nodes.push(made.data.root.id);
  }
  for (const id of nodes) {
    writeFileSync(join(DATA, "node-options", `${id}.json`), JSON.stringify(typeof options === "function" ? options(id) : options));
    await api("POST", `/api/nodes/${id}/start`, {});
  }
  return nodes;
}

/** A client as the page's terminal socket: it counts what it is sent and can measure a key's way. */
function attach(id) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws/term/${id}`, ["banyan.v1", `banyan.auth.${token}`], { origin: ORIGIN });
    const c = { ws, id, messages: 0, bytes: 0, text: "", last: "" };
    ws.on("message", (data, isBinary) => {
      c.messages++;
      c.bytes += isBinary ? data.length : data.byteLength;
      // Only the stream after the snapshot is the live one.
      const s = isBinary ? "" : String(data);
      if (s.startsWith('{"t":"snapshot"')) {
        c.snapshot = true;
        return;
      }
      if (!c.snapshot) return;
      c.text += s;
      c.onOut?.(s);
    });
    ws.on("error", reject);
    c.ready = new Promise((r) => ws.on("open", () => setTimeout(r, 400)));
    resolve(c);
  });
}

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +s.at(-1).toFixed(1) };
};

async function typing(client, keys = 40) {
  const out = [];
  for (let i = 0; i < keys; i++) {
    const letter = "abcdefghijklmnopqrstuvwxyz"[i % 26];
    const t0 = performance.now();
    const done = new Promise((r) => (client.onOut = (s) => void (s.includes(letter) && r(performance.now() - t0))));
    client.ws.send(JSON.stringify({ t: "in", d: letter }));
    out.push(await done);
    client.onOut = null;
    await sleep(80);
  }
  return out;
}

const result = { label: LABEL, at: new Date().toISOString() };
for (const n of COUNTS) {
  const row = { sessions: n };
  const pid = Number(readFileSync(join(DATA, "server.pid"), "utf8").trim().split(/\s+/)[0]);
  const beforeMemory = memory();
  log(`${n} sessions redrawing 10 times a second, no client attached`);
  const streams = await make(`server${n}`, n, { mode: "stream", rate: 10, lines: 12 });
  await sleep(1500);
  let c0 = cpu();
  await sleep(SECONDS * 1000);
  row.mirrors = { cpuSecondsPer10: +((cpu() - c0) / 100 / SECONDS * 10).toFixed(2), memoryMB: Math.round(memory()) };
  log(`  mirrors: ${row.mirrors.cpuSecondsPer10} s of processor time per 10 s, ${row.mirrors.memoryMB} MB`);

  log("  a client attached to each");
  const clients = [];
  for (const id of streams) clients.push(await attach(id));
  await Promise.all(clients.map((c) => c.ready));
  const [echo] = await make(`echo${n}`, 1, { mode: "echo" });
  const echoClient = await attach(echo);
  await echoClient.ready;
  await sleep(1500);
  for (const c of clients) {
    c.messages = 0;
    c.bytes = 0;
  }
  c0 = cpu();
  const t0 = performance.now();
  await sleep(SECONDS * 1000);
  const wall = (performance.now() - t0) / 1000;
  const messages = clients.reduce((a, c) => a + c.messages, 0);
  const bytes = clients.reduce((a, c) => a + c.bytes, 0);
  row.clients = { cpuSecondsPer10: +((cpu() - c0) / 100 / wall * 10).toFixed(2), messagesPerSecond: Math.round(messages / wall), kBPerSecond: Math.round(bytes / wall / 1024), memoryMB: Math.round(memory()) };
  log(`  clients: ${row.clients.cpuSecondsPer10} s per 10 s, ${row.clients.messagesPerSecond} messages and ${row.clients.kBPerSecond} kB a second, ${row.clients.memoryMB} MB`);

  row.typing = stats(await typing(echoClient, 30));
  const requests = [];
  for (let i = 0; i < 30; i++) {
    requests.push((await api("GET", "/api/state")).ms);
    await sleep(50);
  }
  row.requests = stats(requests);
  row.requests.statekB = Math.round(JSON.stringify((await api("GET", "/api/state")).data).length / 1024);
  log(`  typing through the workbench: ${JSON.stringify(row.typing)}; a request for the state: ${JSON.stringify(row.requests)}`);

  for (const c of [...clients, echoClient]) c.ws.close();
  for (const id of [...streams, echo]) await api("POST", `/api/nodes/${id}/stop`, { method: "terminate" });
  await sleep(1500);
  row.memoryAfterStopMB = Math.round(memory());
  void pid;
  void beforeMemory;
  result[n] = row;
}
writeFileSync(`${EVIDENCE}${new Date().toISOString().slice(0, 10)}-server-${LABEL}.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
process.exit(0);

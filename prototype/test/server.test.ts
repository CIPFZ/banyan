// Access-gate and PTY plumbing tests. The node command here is a stand-in shell script (not Claude
// Code): these tests cover the server's own checks, not Agent behaviour.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startServer, type Running } from "../src/server.js";
import { loadConfig } from "../src/config.js";

let srv: Running;
let base: string;
let origin: string;
let host: string;
let session = "";

function loginToken(): string {
  const url = readFileSync(join(srv.cfg.runtimeDir, "login-url"), "utf8").trim();
  return url.split("#login=")[1]!;
}

function call(method: string, path: string, headers: Record<string, string> = {}, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const r = request(`${base}${path}`, { method, headers: { host, ...headers } }, (res) => {
      let data = "";
      res.on("data", (d) => (data += d));
      res.on("end", () => {
        let parsed: unknown = data;
        try {
          parsed = JSON.parse(data);
        } catch {
          /* html */
        }
        resolve({ status: res.statusCode!, body: parsed });
      });
    });
    r.on("error", reject);
    if (body !== undefined) r.end(JSON.stringify(body));
    else r.end();
  });
}

function ws(path: string, opts: { origin?: string; protocols?: string[]; host?: string }) {
  return new Promise<{ ok: boolean; status?: number; socket?: WebSocket; first?: any }>((resolve) => {
    const headers: Record<string, string> = { host: opts.host ?? host };
    if (opts.origin) headers.origin = opts.origin;
    const s = new WebSocket(`${base.replace("http", "ws")}${path}`, opts.protocols ?? [], { headers });
    s.on("unexpected-response", (_req, res) => resolve({ ok: false, status: res.statusCode }));
    s.on("error", () => resolve({ ok: false }));
    s.once("message", (m) => resolve({ ok: true, socket: s, first: JSON.parse(String(m)) }));
  });
}

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "banyan-proto-test-"));
  const fake = join(dir, "stand-in-node.sh");
  writeFileSync(fake, "#!/bin/sh\nexec cat\n");
  chmodSync(fake, 0o755);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const cfg = loadConfig(["--port", String(port), "--runtime", join(dir, "run"), "--workspace", join(dir, "work"), "--claude", fake]);
  srv = await startServer(cfg);
  base = `http://127.0.0.1:${port}`;
  origin = base;
  host = `127.0.0.1:${port}`;
});

after(async () => {
  for (const n of srv.nodes.values()) if (n.handle) await n.handle.terminate();
  await srv.close();
});

test("listens on loopback only", async () => {
  assert.equal(srv.address.address, "127.0.0.1");
  const { networkInterfaces } = await import("node:os");
  const external = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal);
  if (!external) return;
  const net = await import("node:net");
  const refused = await new Promise<boolean>((resolve) => {
    const s = net.connect(srv.address.port, external.address);
    s.on("connect", () => (s.destroy(), resolve(false)));
    s.on("error", () => resolve(true));
  });
  assert.ok(refused, `port must not accept connections on ${external.address}`);
});

test("login requires Origin, rejects bad tokens and is single-use", async () => {
  const token = loginToken();
  assert.equal((await call("POST", "/api/login", {}, { token })).status, 403);
  assert.equal((await call("POST", "/api/login", { origin: "http://evil.example" }, { token })).status, 403);
  assert.equal((await call("POST", "/api/login", { origin }, { token: "nope" })).status, 401);
  const ok = await call("POST", "/api/login", { origin }, { token });
  assert.equal(ok.status, 200);
  session = ok.body.session;
  assert.equal((await call("POST", "/api/login", { origin }, { token })).status, 401, "token reused");
  assert.notEqual(loginToken(), token, "a fresh login link is issued");
});

test("API rejects missing session, wrong Host and untrusted Origin before acting", async () => {
  const auth = { authorization: `Bearer ${session}` };
  assert.equal((await call("GET", "/api/nodes")).status, 401);
  assert.equal((await call("GET", "/api/nodes", { ...auth, host: "evil.example:80" })).status, 421);
  assert.equal((await call("GET", "/api/nodes", { ...auth, origin: "http://evil.example" })).status, 403);
  assert.equal((await call("GET", "/api/nodes", { ...auth, "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await call("POST", "/api/nodes/a/start", { ...auth }, {})).status, 403, "POST without Origin");
  assert.equal((await call("POST", "/api/nodes/a/start", { origin }, {})).status, 401, "POST without session");
  assert.equal(srv.nodes.get("a")!.status, "none", "no run was started by rejected requests");
  const ok = await call("GET", "/api/nodes", { ...auth });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.nodes.length, 2);
});

test("WebSocket handshakes are checked for Origin, Host and session", async () => {
  const good = ["banyan.v1", `banyan.auth.${session}`];
  assert.equal((await ws("/ws/term/a", { protocols: good })).status, 403, "missing Origin");
  assert.equal((await ws("/ws/term/a", { origin: "http://evil.example", protocols: good })).status, 403);
  assert.equal((await ws("/ws/term/a", { origin, protocols: good, host: "evil.example:80" })).status, 421);
  assert.equal((await ws("/ws/term/a", { origin, protocols: ["banyan.v1"] })).status, 401);
  assert.equal((await ws("/ws/term/a", { origin, protocols: ["banyan.v1", "banyan.auth.forged"] })).status, 401);
  const ok = await ws("/ws/control", { origin, protocols: good });
  assert.ok(ok.ok);
  assert.equal(ok.first.t, "nodes");
  ok.socket!.close();
});

test("terminal stream: input reaches the PTY, reconnect replays the screen, same process", async () => {
  const auth = { authorization: `Bearer ${session}`, origin };
  const started = await call("POST", "/api/nodes/a/start", auth, {});
  assert.equal(started.status, 200);
  const pid = started.body.run.pid;
  const first = await ws("/ws/term/a", { origin, protocols: ["banyan.v1", `banyan.auth.${session}`] });
  assert.ok(first.ok);
  const echoed = new Promise<void>((resolve) => {
    let seen = "";
    first.socket!.on("message", (m) => {
      const msg = JSON.parse(String(m));
      if (msg.t === "out") seen += msg.d;
      if (seen.includes("中文草稿")) resolve();
    });
  });
  first.socket!.send(JSON.stringify({ t: "in", d: "中文草稿" }));
  await echoed;
  first.socket!.close();
  const second = await ws("/ws/term/a", { origin, protocols: ["banyan.v1", `banyan.auth.${session}`] });
  assert.equal(second.first.t, "snapshot");
  assert.ok(second.first.d.includes("中文草稿"), "snapshot replays the visible draft");
  assert.equal(second.first.node.run.pid, pid, "reconnect did not start a new process");
  second.socket!.close();
  const nodes = await call("GET", "/api/nodes", auth);
  assert.equal(nodes.body.nodes.find((n: any) => n.id === "a").runCount, 1);
});

test("hook events with a foreign session id are ignored", async () => {
  const node = srv.nodes.get("a")!;
  const net = await import("node:net");
  await new Promise<void>((resolve) => {
    const s = net.connect(node.hookSocket, () =>
      s.end(JSON.stringify({ node: "a", run: "forged", payload: { hook_event_name: "PermissionRequest", session_id: "forged", tool_name: "Bash" } }) + "\n"),
    );
    s.on("close", () => resolve());
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(node.attention, null);
  assert.equal(node.timeline.at(-1)!.effect, "ignored");
});

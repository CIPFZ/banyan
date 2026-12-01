// Record integrity, node API boundaries and operation-request handling. The node process is a
// stand-in script; node calls are made directly against the node's agent socket, exactly as the
// `banyan` command does. These are server tests, not Agent-integration evidence.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, mkdirSync, existsSync } from "node:fs";
import { connect } from "node:net";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer, type Running } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { RecordStore, IntegrityError } from "../src/records.js";

let srv: Running;
let dir: string;
let session = "";
let port = 0;

function agent(sock: string, op: string, args: object = {}, token?: string | null): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = connect(sock, () => s.write(JSON.stringify({ op, args, token }) + "\n"));
    let buf = "";
    s.on("data", (d) => (buf += d));
    s.on("end", () => resolve(JSON.parse(buf)));
    s.on("error", reject);
  });
}

function token(node: string): string {
  return readFileSync(join(srv.cfg.runtimeDir, "nodes", node, "token"), "utf8");
}

function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, authorization: `Bearer ${session}` };
    const r = request(`http://127.0.0.1:${port}${path}`, { method, headers }, (res) => {
      let data = "";
      res.on("data", (d) => (data += d));
      res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(data) }));
    });
    r.on("error", reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "banyan-proto-records-"));
  const fake = join(dir, "stand-in-node.sh");
  writeFileSync(fake, "#!/bin/sh\nexec cat\n");
  chmodSync(fake, 0o755);
  port = 20000 + Math.floor(Math.random() * 20000);
  const cfg = loadConfig(["--port", String(port), "--runtime", join(dir, "run"), "--workspace", join(dir, "work"), "--claude", fake]);
  srv = await startServer(cfg);
  const b = srv.nodes.get("b")!;
  const git = (...a: string[]) => execFileSync("git", ["-C", b.spec.cwd, ...a]);
  git("init", "-q");
  writeFileSync(join(b.spec.cwd, "work.txt"), "v1\n");
  git("add", "work.txt");
  git("-c", "user.name=w02", "-c", "user.email=w02@example.invalid", "commit", "-qm", "v1");
  mkdirSync(join(cfg.runtimeDir, "materials", "r1"), { recursive: true });
  mkdirSync(join(cfg.runtimeDir, "materials", "r2"), { recursive: true });
  writeFileSync(join(cfg.runtimeDir, "materials", "r1", "marker"), "W02 r1 marker\n");
  writeFileSync(join(cfg.runtimeDir, "materials", "r2", "marker"), "W02 r2 marker\n");
  const url = readFileSync(join(cfg.runtimeDir, "login-url"), "utf8").trim();
  const login = await new Promise<any>((resolve) => {
    const r = request(`http://127.0.0.1:${port}/api/login`, { method: "POST", headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` } }, (res) => {
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => resolve(JSON.parse(d)));
    });
    r.end(JSON.stringify({ token: url.split("#login=")[1] }));
  });
  session = login.session;
  await srv.nodes.get("a")!.start();
  await srv.nodes.get("b")!.start();
});

after(async () => {
  for (const n of srv.nodes.values()) if (n.handle) await n.handle.terminate();
  await srv.close();
});

test("node API identifies the caller by socket and per-run credential", async () => {
  const a = srv.nodes.get("a")!;
  const b = srv.nodes.get("b")!;
  assert.equal((await agent(b.agentSocket, "whoami", {}, token("b"))).node, "b");
  assert.equal((await agent(b.agentSocket, "whoami", {}, null)).ok, false, "missing credential");
  assert.equal((await agent(b.agentSocket, "whoami", {}, token("a"))).ok, false, "A's credential on B's socket");
  assert.equal((await agent(a.agentSocket, "whoami", {}, token("b"))).ok, false, "B's credential on A's socket");
});

test("node API keeps materials inside the node's requirement", async () => {
  const b = srv.nodes.get("b")!;
  const own = await agent(b.agentSocket, "material", { requirement: "r1", name: "marker" }, token("b"));
  assert.equal(own.ok, true);
  const other = await agent(b.agentSocket, "material", { requirement: "r2", name: "marker" }, token("b"));
  assert.equal(other.ok, false);
  const traversal = await agent(b.agentSocket, "material", { requirement: "r1", name: "../r2/marker" }, token("b"));
  assert.equal(traversal.ok, false);
});

test("a node can only request a delivery; executing needs the workbench", async () => {
  const b = srv.nodes.get("b")!;
  const created = await agent(b.agentSocket, "request-delivery", { note: "test" }, token("b"));
  assert.equal(created.ok, true);
  assert.match(created.receipt, /待人决定，尚未交付。请求编号 R-1/);
  // Keep this valid earlier version of the store for the rollback case below.
  copyFileSync(join(srv.cfg.runtimeDir, "records", "records.json"), join(dir, "earlier-records.json"));
  const before = JSON.stringify(srv.nodes.get("b") && (await call("GET", "/api/requests")).body);
  assert.equal((await agent(b.agentSocket, "execute", { id: "R-1" }, token("b"))).ok, false);
  assert.equal(JSON.stringify((await call("GET", "/api/requests")).body), before, "refused node call changed nothing");
  assert.equal((await call("GET", "/api/requests")).body.deliveries.length, 0, "parent has no delivery yet");
});

test("workbench execution happens once across retries and concurrent entries", async () => {
  const [x, y] = await Promise.all([call("POST", "/api/requests/R-1/execute", {}), call("POST", "/api/command", { text: "deliver R-1" })]);
  assert.equal(x.status, 200);
  assert.equal(y.status, 200);
  assert.equal(x.body.delivery.id, y.body.delivery.id);
  assert.equal([x.body.repeated, y.body.repeated].filter(Boolean).length, 1);
  const retry = await call("POST", "/api/requests/R-1/execute", {});
  assert.equal(retry.body.delivery.id, x.body.delivery.id);
  assert.equal(retry.body.repeated, true);
  const all = (await call("GET", "/api/requests")).body;
  assert.equal(all.deliveries.length, 1);
  assert.equal(all.requests[0].status, "executed");
  assert.equal((await call("POST", "/api/requests/R-1/cancel", {})).status, 409, "executed request cannot be cancelled");
});

test("cancel resolves the request without a delivery; unknown commands do nothing", async () => {
  const b = srv.nodes.get("b")!;
  const created = await agent(b.agentSocket, "request-delivery", {}, token("b"));
  assert.equal(created.request, "R-2");
  assert.equal((await call("POST", "/api/command", { text: "cancel R-2" })).status, 200);
  assert.equal((await call("POST", "/api/requests/R-2/execute", {})).status, 409);
  assert.equal((await call("POST", "/api/command", { text: "banyan deliver R-2 please" })).status, 400);
  assert.equal((await call("GET", "/api/requests")).body.deliveries.length, 1);
});

test("the credential is revoked when the run ends", async () => {
  const b = srv.nodes.get("b")!;
  const old = token("b");
  await b.stop("sigkill");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(existsSync(join(srv.cfg.runtimeDir, "nodes", "b", "token")), false);
  assert.equal((await agent(b.agentSocket, "whoami", {}, old)).ok, false);
  await b.start();
  assert.equal((await agent(b.agentSocket, "whoami", {}, old)).ok, false, "old credential not valid for the new run");
  assert.equal((await agent(b.agentSocket, "whoami", {}, token("b"))).ok, true);
});

test("record store refuses edits, replacement, deletions and rollback", () => {
  const recDir = join(srv.cfg.runtimeDir, "records");
  const file = join(recDir, "records.json");
  const original = readFileSync(file);
  const cp = readFileSync(join(recDir, "checkpoint"));
  const scratch = mkdtempSync(join(tmpdir(), "banyan-proto-tamper-"));
  const fresh = () => {
    const d = mkdtempSync(join(scratch, "case-"));
    copyFileSync(file, join(d, "records.json"));
    copyFileSync(join(recDir, "checkpoint"), join(d, "checkpoint"));
    return d;
  };
  // Positive control: the current store loads.
  assert.equal(new RecordStore(fresh()).data.deliveries.length, 1);
  // Content edited.
  let d = fresh();
  writeFileSync(join(d, "records.json"), original.toString().replace('"executed"', '"pending"'));
  assert.throws(() => new RecordStore(d), IntegrityError);
  // One record deleted.
  d = fresh();
  const parsed = JSON.parse(original.toString());
  parsed.requests.pop();
  writeFileSync(join(d, "records.json"), JSON.stringify(parsed, null, 2));
  assert.throws(() => new RecordStore(d), IntegrityError);
  // Whole store deleted: never treated as a first start.
  d = fresh();
  rmSync(join(d, "records.json"));
  assert.throws(() => new RecordStore(d), IntegrityError);
  // Rolled back to an earlier version of this same store (R-1 still pending, no delivery).
  d = fresh();
  copyFileSync(join(dir, "earlier-records.json"), join(d, "records.json"));
  assert.throws(() => new RecordStore(d), IntegrityError);
  // File replaced wholesale with a self-consistent forged store.
  d = fresh();
  writeFileSync(join(d, "records.json"), JSON.stringify({ format: "banyan-proto-records/1", seq: parsed.seq, requests: [], deliveries: [] }, null, 2));
  assert.throws(() => new RecordStore(d), IntegrityError);
  assert.deepEqual(readFileSync(join(recDir, "checkpoint")), cp, "live checkpoint untouched");
  rmSync(scratch, { recursive: true, force: true });
});

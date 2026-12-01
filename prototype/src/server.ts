// W-02 prototype server. Loopback only; every API request and WebSocket handshake is checked for
// Host, Origin and a workbench session before any data is read or any action is taken.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { Auth, WS_PROTOCOL, type Rejection } from "./auth.js";
import { loadConfig, type Config } from "./config.js";
import { buildBaseEnv } from "./env.js";
import { DirectHolder, TmuxHolder, type Holder } from "./holders.js";
import { NodeRuntime, type StopMethod } from "./node-runtime.js";
import { StateStore } from "./state.js";
import { RecordStore, sessionHash, type Decision } from "./records.js";
import { own } from "./identity.js";

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, "..", "public");
const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/xterm.css": ["xterm.css", "text/css; charset=utf-8"],
};
const STOP_METHODS: StopMethod[] = ["esc", "ctrl-c", "sigint", "sigterm", "sigkill", "terminate"];

export interface Running {
  cfg: Config;
  auth: Auth;
  nodes: Map<string, NodeRuntime>;
  close(): Promise<void>;
  url: string;
  address: { address: string; port: number };
}

function log(msg: string): void {
  process.stdout.write(`[banyan-proto] ${new Date().toISOString()} ${msg}\n`);
}

export async function startServer(cfg: Config): Promise<Running> {
  mkdirSync(cfg.runtimeDir, { recursive: true, mode: 0o700 });
  // Nodes running as other users must be able to pass through to their own run directory only.
  chmodSync(cfg.runtimeDir, cfg.nodeIdentity === "inherit" ? 0o700 : 0o711);
  own(join(cfg.runtimeDir, "nodes"), null, cfg.nodeIdentity === "inherit" ? 0o700 : 0o711);
  // Fails (and the server refuses to start) when the store was edited, replaced, deleted or rolled back.
  const records = new RecordStore(join(cfg.runtimeDir, "records"));
  const loginFile = join(cfg.runtimeDir, "login-url");
  const url = `http://127.0.0.1:${cfg.port}/`;
  const auth = new Auth(cfg.port, (token) => {
    writeFileSync(loginFile, `${url}#login=${token}\n`, { mode: 0o600 });
  });
  const store = new StateStore(cfg.runtimeDir);
  const holder: Holder = cfg.holder === "tmux" ? new TmuxHolder(cfg.runtimeDir) : new DirectHolder();
  const baseEnv = buildBaseEnv(cfg.passEnv);
  const nodes = new Map<string, NodeRuntime>();
  const controlClients = new Set<WebSocket>();

  const snapshotMsg = () =>
    JSON.stringify({
      t: "nodes",
      nodes: [...nodes.values()].map((n) => n.toJSON()),
      requests: records.data.requests,
      deliveries: records.data.deliveries,
    });
  const broadcast = () => {
    const msg = snapshotMsg();
    for (const c of controlClients) c.send(msg);
  };
  const cwdOf = (id: string) => nodes.get(id)!.spec.cwd;
  const decide = (req: IncomingMessage, channel: Decision["channel"]): Decision => ({
    channel,
    at: new Date().toISOString(),
    session: sessionHash(auth.sessionFromHeader(req) ?? ""),
  });
  // A person's decision, verified as coming from the authenticated workbench (button or the
  // explicit Banyan command bar). It never passes through the node's terminal.
  const act = (req: IncomingMessage, id: string, what: "execute" | "cancel", channel: Decision["channel"]) => {
    if (what === "execute") {
      const r = records.execute(id, decide(req, channel), cwdOf);
      log(`request ${id} executed via ${channel}${r.repeated ? " (repeat: original result returned)" : ` -> ${r.delivery.id}`}`);
      broadcast();
      return { ok: true, delivery: r.delivery, repeated: r.repeated };
    }
    const r = records.cancel(id, decide(req, channel));
    log(`request ${id} cancelled via ${channel}`);
    broadcast();
    return { ok: true, request: r };
  };
  for (const spec of cfg.nodes) {
    const n = new NodeRuntime(spec, cfg, holder, store, baseEnv, records, broadcast);
    await n.listenHooks();
    await n.reconcile();
    nodes.set(spec.id, n);
  }

  const reject = (res: ServerResponse, r: Rejection, req: IncomingMessage) => {
    log(`reject ${req.method} ${(req.url ?? "").split("?")[0]} ${r.status} ${r.reason}`);
    res.writeHead(r.status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ error: r.reason }));
  };

  const readBody = (req: IncomingMessage): Promise<unknown> =>
    new Promise((resolve, rejectBody) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > 64 * 1024) {
          rejectBody(new Error("body too large"));
          req.destroy();
        } else chunks.push(c);
      });
      req.on("end", () => {
        if (size === 0) return resolve({});
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          rejectBody(new Error("invalid JSON"));
        }
      });
    });

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };

  const securityHeaders = {
    "content-security-policy": `default-src 'self'; connect-src 'self' ws://127.0.0.1:${cfg.port} ws://localhost:${cfg.port}; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  };

  const server = createServer(async (req, res) => {
    const path = (req.url ?? "/").split("?")[0]!;
    const hostBad = auth.checkHost(req);
    if (hostBad) return reject(res, hostBad, req);

    if (req.method === "GET" && STATIC[path]) {
      const originBad = auth.checkOrigin(req, false);
      if (originBad) return reject(res, originBad, req);
      const [file, type] = STATIC[path]!;
      res.writeHead(200, { "content-type": type, ...securityHeaders });
      return res.end(readFileSync(join(publicDir, file)));
    }
    if (!path.startsWith("/api/")) return reject(res, { status: 404, reason: "not found" }, req);

    const originBad = auth.checkOrigin(req, req.method !== "GET");
    if (originBad) return reject(res, originBad, req);

    if (path === "/api/login" && req.method === "POST") {
      let body: unknown;
      try {
        body = await readBody(req);
      } catch (e) {
        return reject(res, { status: 400, reason: (e as Error).message }, req);
      }
      const session = auth.login((body as { token?: unknown }).token);
      if (!session) return reject(res, { status: 401, reason: "invalid login token" }, req);
      log("workbench session created");
      return json(res, 200, { session });
    }

    const sessionBad = auth.checkSession(req);
    if (sessionBad) return reject(res, sessionBad, req);

    try {
      if (path === "/api/logout" && req.method === "POST") {
        auth.logout(auth.sessionFromHeader(req)!);
        return json(res, 200, { ok: true });
      }
      if (path === "/api/requests" && req.method === "GET") {
        return json(res, 200, { requests: records.data.requests, deliveries: records.data.deliveries });
      }
      const rq = /^\/api\/requests\/(R-\d+)\/(execute|cancel)$/.exec(path);
      if (rq && req.method === "POST") return json(res, 200, act(req, rq[1]!, rq[2] as "execute" | "cancel", "button"));
      if (path === "/api/command" && req.method === "POST") {
        const body = (await readBody(req)) as { text?: unknown };
        const m = /^\s*(deliver|cancel)\s+(R-\d+)\s*$/.exec(String(body.text ?? ""));
        if (!m) return json(res, 400, { error: "未识别的 Banyan 命令。可用：deliver R-编号、cancel R-编号" });
        return json(res, 200, act(req, m[2]!, m[1] === "deliver" ? "execute" : "cancel", "terminal-command"));
      }
      if (path === "/api/nodes" && req.method === "GET") {
        return json(res, 200, { holder: cfg.holder, nodes: [...nodes.values()].map((n) => n.toJSON()) });
      }
      const m = /^\/api\/nodes\/([a-z0-9-]+)\/(start|resume|stop|timeline|context)$/.exec(path);
      const node = m ? nodes.get(m[1]!) : undefined;
      if (!m || !node) return reject(res, { status: 404, reason: "not found" }, req);
      if (m[2] === "timeline" && req.method === "GET") return json(res, 200, { timeline: node.timeline });
      if (req.method !== "POST") return reject(res, { status: 405, reason: "method not allowed" }, req);
      const body = (await readBody(req)) as { method?: string; id?: string; text?: string };
      if (m[2] === "context") {
        if (typeof body.id !== "string" || typeof body.text !== "string" || body.text.length > 8000) {
          return reject(res, { status: 400, reason: "id and text required" }, req);
        }
        node.queueContext(body.id, body.text);
        return json(res, 200, { ok: true });
      }
      if (m[2] === "start" || m[2] === "resume") {
        const run = await node.start({ resume: m[2] === "resume" });
        log(`node ${node.spec.id}: ${m[2]} run ${run.runId}`);
        return json(res, 200, { run });
      }
      const method = body.method as StopMethod;
      if (!STOP_METHODS.includes(method)) return reject(res, { status: 400, reason: "unknown stop method" }, req);
      await node.stop(method);
      return json(res, 200, { ok: true });
    } catch (e) {
      return json(res, 409, { error: (e as Error).message });
    }
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1024 * 1024,
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? "/").split("?")[0]!;
    const deny = (r: Rejection) => {
      log(`reject WS ${path} ${r.status} ${r.reason}`);
      socket.write(`HTTP/1.1 ${r.status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    const bad = auth.checkHost(req) ?? auth.checkOrigin(req, true) ?? auth.checkWebSocket(req);
    if (bad) return deny(bad);
    const term = /^\/ws\/term\/([a-z0-9-]+)$/.exec(path);
    const node = term ? nodes.get(term[1]!) : undefined;
    if (path !== "/ws/control" && !node) return deny({ status: 404, reason: "not found" });

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!node) {
        controlClients.add(ws);
        ws.on("close", () => controlClients.delete(ws));
        ws.send(snapshotMsg());
        return;
      }
      ws.send(JSON.stringify({ t: "snapshot", d: node.snapshot(), node: node.toJSON() }));
      const off = node.subscribe((msg) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      });
      ws.on("message", (raw) => {
        let msg: { t?: string; d?: unknown; cols?: unknown; rows?: unknown };
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg.t === "in" && typeof msg.d === "string") node.input(msg.d);
        else if (msg.t === "resize") node.resize(Number(msg.cols), Number(msg.rows));
      });
      ws.on("close", off);
    });
  });

  await new Promise<void>((resolve) => server.listen(cfg.port, cfg.host, resolve));
  log(`listening on ${url} (holder=${cfg.holder}); login link written to ${loginFile}`);
  log(
    `node identity=${cfg.nodeIdentity}${cfg.nodeNamespaces ? "+namespaces" : ""} credential=${cfg.credential} ` +
      `model env names=${[...nodes.values()][0]?.modelEnvNames.join(",") || "none"}`,
  );

  if (cfg.autoStart) {
    for (const n of nodes.values()) if (n.status === "none" || n.status === "exited") await n.start();
  }

  return {
    cfg,
    auth,
    nodes,
    url,
    address: server.address() as { address: string; port: number },
    async close() {
      for (const n of nodes.values()) n.detachForShutdown();
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cfg = loadConfig();
  const running = await startServer(cfg);
  const shutdown = async (sig: string) => {
    log(`${sig}: shutting down (holder=${cfg.holder})`);
    await running.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

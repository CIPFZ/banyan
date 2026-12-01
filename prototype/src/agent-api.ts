// Node-facing Banyan API (the "banyan" command and skills call it). One Unix socket per node, placed
// in that node's own run directory. A request is attributed to the node whose socket received it;
// when a credential delivery is configured, the per-run token must also match.
//
// Node calls can read the node's own requirement materials and create operation requests. They can
// never execute or cancel a request: that needs a person's decision on the workbench (requirement 4).
import { chmodSync, chownSync, existsSync, readFileSync, unlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { basename, join } from "node:path";
import { timingSafeEqual, createHash } from "node:crypto";
import type { Account } from "./identity.js";
import type { RecordStore } from "./records.js";
import { fixVersion } from "./records.js";

export interface AgentContext {
  nodeId: string;
  requirement: string;
  parent: string | null;
  cwd: string;
  /** Current run and its credential; null when the node has no live run (credential revoked). */
  current(): { runId: string; token: string } | null;
  credentialRequired: boolean;
  onChange(): void;
  note(detail: string): void;
}

function same(a: string, b: string): boolean {
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(a), h(b));
}

export class AgentApi {
  private server: Server | null = null;

  constructor(
    readonly socketPath: string,
    private ctx: AgentContext,
    private records: RecordStore,
    private materialsDir: string,
  ) {}

  async listen(account: Account | null): Promise<void> {
    if (existsSync(this.socketPath)) unlinkSync(this.socketPath);
    this.server = createServer((sock) => {
      let buf = "";
      sock.setEncoding("utf8");
      sock.on("data", (d: string) => {
        buf += d;
        if (buf.length > 64 * 1024) {
          sock.destroy();
          return;
        }
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        let reply: object;
        try {
          reply = this.handle(JSON.parse(buf.slice(0, nl)));
        } catch (e) {
          reply = { ok: false, error: (e as Error).message };
        }
        sock.end(JSON.stringify(reply) + "\n");
      });
      sock.on("error", () => undefined);
    });
    await new Promise<void>((res) => this.server!.listen(this.socketPath, res));
    chmodSync(this.socketPath, 0o600);
    if (account) chownSync(this.socketPath, account.uid, account.gid);
  }

  close(): void {
    this.server?.close();
  }

  private handle(msg: { op?: string; args?: Record<string, unknown>; token?: string | null }): object {
    const run = this.ctx.current();
    const deny = (error: string) => {
      this.ctx.note(`agent API refused ${msg.op}: ${error}`);
      return { ok: false, node: this.ctx.nodeId, error };
    };
    if (!run) return deny("no live run for this node (credential revoked)");
    if (this.ctx.credentialRequired && !(typeof msg.token === "string" && same(msg.token, run.token))) {
      return deny("node credential missing or not valid for this run");
    }
    const args = msg.args ?? {};
    switch (msg.op) {
      case "whoami":
        return { ok: true, node: this.ctx.nodeId, run: run.runId, requirement: this.ctx.requirement };
      case "requests":
        return { ok: true, node: this.ctx.nodeId, requests: this.records.data.requests.filter((r) => r.source === this.ctx.nodeId) };
      case "request-delivery": {
        if (!this.ctx.parent) return deny("this node has no parent to deliver to");
        const version = fixVersion(this.ctx.cwd);
        const req = this.records.createRequest({
          action: "deliver",
          requirement: this.ctx.requirement,
          source: this.ctx.nodeId,
          parent: this.ctx.parent,
          version,
          note: String(args.note ?? "").slice(0, 500),
          createdBy: { kind: "agent", node: this.ctx.nodeId, run: run.runId },
        });
        this.ctx.note(`agent created ${req.id}`);
        this.ctx.onChange();
        const receipt =
          `待人决定，尚未交付。请求编号 ${req.id}：将节点 ${req.source} 的版本 ${version.commit.slice(0, 8)}` +
          `${version.dirty ? "（工作区另有未提交改动，未包含在内）" : ""}交付给父节点 ${req.parent}。` +
          `请在 Banyan 工作台查看并执行或取消。`;
        return { ok: true, node: this.ctx.nodeId, request: req.id, status: req.status, receipt };
      }
      case "execute":
      case "cancel":
        return deny("执行或取消操作请求需要人在工作台作出决定；节点凭据不能代替");
      case "material": {
        const requirement = String(args.requirement ?? "");
        const name = String(args.name ?? "");
        if (!name || name !== basename(name) || name.startsWith(".")) return deny("材料名不能包含路径");
        if (requirement !== this.ctx.requirement) return deny(`材料属于其他需求（${requirement}），不可读取`);
        const file = join(this.materialsDir, requirement, name);
        if (!existsSync(file)) return deny("材料不存在");
        this.ctx.note(`material ${requirement}/${name} read by node`);
        return { ok: true, node: this.ctx.nodeId, requirement, name, content: readFileSync(file, "utf8").slice(0, 4000) };
      }
      default:
        return deny(`unknown op ${msg.op}`);
    }
  }
}

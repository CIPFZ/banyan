// Operation requests and deliveries (T0.7) with a tamper checkpoint (AT-27 record integrity).
//
// The store and its checkpoint live in a directory only the service identity can write. On load the
// store must match the checkpoint: an edited, replaced, partially deleted or rolled-back store is
// refused, and a missing store is never treated as a first start while a checkpoint exists.
// The checkpoint only helps against writers that cannot also rewrite it, i.e. it relies on the
// service and the nodes running as different system identities.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Version {
  kind: "git";
  commit: string;
  dirty: boolean;
}

export interface Decision {
  channel: "button" | "terminal-command";
  at: string;
  /** Hash of the workbench session token, never the token itself. */
  session: string;
}

export interface OpRequest {
  id: string;
  action: "deliver";
  requirement: string;
  source: string;
  parent: string;
  version: Version;
  note: string;
  createdBy: { kind: "agent"; node: string; run: string };
  createdAt: string;
  status: "pending" | "executed" | "cancelled";
  decision?: Decision;
  deliveryId?: string;
  closedAt?: string;
}

export interface Delivery {
  id: string;
  request: string;
  requirement: string;
  source: string;
  parent: string;
  version: Version;
  decision: Decision;
  at: string;
}

interface StoreData {
  format: "banyan-proto-records/1";
  seq: number;
  requests: OpRequest[];
  deliveries: Delivery[];
}

export class IntegrityError extends Error {}

function sha256(b: Buffer | string): string {
  return createHash("sha256").update(b).digest("hex");
}

export function fixVersion(cwd: string): Version {
  const git = (...args: string[]) => execFileSync("git", ["-c", "safe.directory=*", "-C", cwd, ...args], { encoding: "utf8" }).trim();
  let commit: string;
  try {
    commit = git("rev-parse", "--verify", "HEAD");
  } catch {
    throw new Error("没有可固定的版本：节点目录还没有提交");
  }
  return { kind: "git", commit, dirty: git("status", "--porcelain").length > 0 };
}

export function versionReadable(cwd: string, v: Version): boolean {
  try {
    execFileSync("git", ["-c", "safe.directory=*", "-C", cwd, "cat-file", "-e", `${v.commit}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

export class RecordStore {
  readonly file: string;
  readonly checkpoint: string;
  data: StoreData;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = join(dir, "records.json");
    this.checkpoint = join(dir, "checkpoint");
    this.data = this.load();
  }

  private load(): StoreData {
    const hasStore = existsSync(this.file);
    const hasCheckpoint = existsSync(this.checkpoint);
    if (!hasStore && hasCheckpoint) throw new IntegrityError("record store is missing but a checkpoint exists; refusing to start empty");
    if (!hasStore) {
      const fresh: StoreData = { format: "banyan-proto-records/1", seq: 0, requests: [], deliveries: [] };
      this.write(fresh);
      return fresh;
    }
    const bytes = readFileSync(this.file);
    if (!hasCheckpoint) throw new IntegrityError("record store has no checkpoint");
    const cp = JSON.parse(readFileSync(this.checkpoint, "utf8")) as { seq: number; hash: string };
    if (cp.hash !== sha256(bytes)) throw new IntegrityError("record store does not match the checkpoint (edited, replaced or rolled back)");
    const data = JSON.parse(bytes.toString("utf8")) as StoreData;
    if (data.seq !== cp.seq) throw new IntegrityError("record sequence does not match the checkpoint");
    return data;
  }

  private write(data: StoreData): void {
    const bytes = JSON.stringify(data, null, 2);
    writeFileSync(`${this.file}.tmp`, bytes, { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
    writeFileSync(`${this.checkpoint}.tmp`, JSON.stringify({ seq: data.seq, hash: sha256(bytes) }), { mode: 0o600 });
    renameSync(`${this.checkpoint}.tmp`, this.checkpoint);
  }

  commit(): void {
    this.data.seq += 1;
    this.write(this.data);
  }

  createRequest(r: Omit<OpRequest, "id" | "createdAt" | "status">): OpRequest {
    const req: OpRequest = { ...r, id: `R-${this.data.requests.length + 1}`, createdAt: new Date().toISOString(), status: "pending" };
    this.data.requests.push(req);
    this.commit();
    return req;
  }

  request(id: string): OpRequest | undefined {
    return this.data.requests.find((r) => r.id === id);
  }

  /**
   * Executes a pending delivery request once. Retries and concurrent calls for the same request
   * return the original delivery; a cancelled request is never executed.
   */
  execute(id: string, decision: Decision, cwdOf: (node: string) => string): { delivery: Delivery; repeated: boolean } {
    const req = this.request(id);
    if (!req) throw new Error(`没有请求 ${id}`);
    if (req.status === "executed") {
      return { delivery: this.data.deliveries.find((d) => d.id === req.deliveryId)!, repeated: true };
    }
    if (req.status !== "pending") throw new Error(`请求 ${id} 已${req.status === "cancelled" ? "取消" : "关闭"}，不能执行`);
    if (!versionReadable(cwdOf(req.source), req.version)) throw new Error(`固定版本 ${req.version.commit.slice(0, 8)} 已不可读，不能执行`);
    const delivery: Delivery = {
      id: `D-${this.data.deliveries.length + 1}`,
      request: req.id,
      requirement: req.requirement,
      source: req.source,
      parent: req.parent,
      version: req.version,
      decision,
      at: new Date().toISOString(),
    };
    this.data.deliveries.push(delivery);
    req.status = "executed";
    req.decision = decision;
    req.deliveryId = delivery.id;
    req.closedAt = delivery.at;
    this.commit();
    return { delivery, repeated: false };
  }

  cancel(id: string, decision: Decision): OpRequest {
    const req = this.request(id);
    if (!req) throw new Error(`没有请求 ${id}`);
    if (req.status === "cancelled") return req;
    if (req.status !== "pending") throw new Error(`请求 ${id} 已执行，不能取消`);
    req.status = "cancelled";
    req.decision = decision;
    req.closedAt = new Date().toISOString();
    this.commit();
    return req;
  }
}

export function sessionHash(token: string): string {
  return sha256(token).slice(0, 12);
}

// Node identities for the W-02 isolation configurations (T0.6).
//
//   inherit   nodes run as the server's own user (the default single-user setup)
//   shared    every node runs as one dedicated non-root user (configurations 1 and 3)
//   per-node  each node runs as its own system user (configuration 2)
//
// With --node-ns (configuration 1) each node additionally gets its own PID and mount namespaces in
// which other nodes, the service data and other nodes' run directories are hidden.
import { execFileSync } from "node:child_process";
import { chownSync, chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "./config.js";

export interface Account {
  name: string;
  uid: number;
  gid: number;
}

export function lookup(name: string): Account {
  const id = (flag: string) => Number(execFileSync("id", [flag, name], { encoding: "utf8" }).trim());
  return { name, uid: id("-u"), gid: id("-g") };
}

export function accountFor(cfg: Config, nodeId: string): Account | null {
  switch (cfg.nodeIdentity) {
    case "inherit":
      return null;
    case "shared":
      return lookup(cfg.sharedUser);
    case "per-node":
      return lookup(`${cfg.perNodeUserPrefix}${nodeId}`);
  }
}

/** Gives a directory tree to the node account (or leaves it with the server when inheriting). */
export function own(path: string, account: Account | null, mode = 0o700): void {
  mkdirSync(path, { recursive: true, mode });
  chmodSync(path, mode);
  if (account) chownSync(path, account.uid, account.gid);
}

export function ownTree(path: string, account: Account | null): void {
  if (!account) return;
  execFileSync("chown", ["-R", `${account.uid}:${account.gid}`, path]);
}

/**
 * Reads the model gateway variables a node needs from a settings file (for example the one the
 * tclaude wrapper generates). Only names are ever logged.
 */
export function loadModelEnv(file: string | null): Record<string, string> {
  if (!file) return {};
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { env?: Record<string, string> };
  return parsed.env ?? {};
}

export function nodeRunDir(cfg: Config, nodeId: string): string {
  return join(cfg.runtimeDir, "nodes", nodeId);
}

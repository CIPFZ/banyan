// Entering the workbench, and request-origin checks (AT-27, workbench part).
//
// Design notes carried over from W-02 (docs/w02-report.md):
// - Cookies are not port-isolated on 127.0.0.1/localhost, so any other local web service on
//   another port would receive them. The session token therefore lives in localStorage (origin-scoped,
//   including the port) and travels in an Authorization header (HTTP) or a WebSocket subprotocol.
// - Cross-origin pages cannot set either without a CORS grant, which this server never gives.
//
// Entering was changed on 2026-12-04 by the owner's decision; W-02 used a one-time login link:
// - The owner sets an entry passphrase from a terminal that can write the data directory
//   (`banyan.sh passwd`). The data directory keeps only a scrypt hash of it.
// - The page sends it once and then holds a session token. Sessions outlive a workbench restart
//   (the data directory keeps their hashes), end 30 days after last use or at logout, and all end
//   when the passphrase is set again.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { checkPassphrase, isPassphraseHash } from "./passphrase.js";

export const WS_PROTOCOL = "banyan.v1";
const WS_AUTH_PREFIX = "banyan.auth.";
const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
/** How often the last-use time of sessions is written down. */
const SESSION_SAVE_MS = 10 * 60 * 1000;

interface Session {
  created: number;
  lastSeen: number;
}

export interface Rejection {
  status: number;
  reason: string;
}

export interface AuthFiles {
  /** The scrypt hash of the entry passphrase; absent until the owner sets one. */
  passphrase: string;
  /** The hashes of the sessions, so that they outlive a restart. */
  sessions: string;
}

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export class Auth {
  readonly allowedHosts: Set<string>;
  readonly allowedOrigins: Set<string>;
  /** The stored hash of the entry passphrase, null before the owner has set one. */
  private passphrase: string | null = null;
  /** The passphrase file as it was read: a change ends every session. */
  private passphraseStamp = "";
  /** Sessions by the hash of their token. The tokens themselves are kept only by the browsers. */
  private sessions = new Map<string, Session>();
  private sessionsWrittenAt = 0;
  private saveTimer: NodeJS.Timeout | null = null;
  /** Set when a file of the data directory could not be understood; nothing is guessed from it. */
  warning: string | null = null;

  constructor(readonly port: number, private files: AuthFiles, extraHosts: string[] = []) {
    this.allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, ...extraHosts]);
    this.allowedOrigins = new Set([...this.allowedHosts].map((h) => `http://${h}`));
    this.readPassphrase();
    this.readSessions();
  }

  /** Whether the owner has set an entry passphrase. Without one, nobody can enter. */
  get configured(): boolean {
    this.notePassphraseFile();
    return this.passphrase !== null;
  }

  /** A passphrase that matches gives a new session token for the browser that sent it. */
  async login(candidate: unknown): Promise<string | null> {
    this.notePassphraseFile();
    if (typeof candidate !== "string" || !this.passphrase) return null;
    const stored = this.passphrase;
    if (!(await checkPassphrase(stored, candidate))) return null;
    // The passphrase may have been set again while the hash was being computed.
    if (this.passphrase !== stored) return null;
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    this.sessions.set(digest(token), { created: now, lastSeen: now });
    this.saveSessionsSoon();
    return token;
  }

  logout(token: string): void {
    if (this.sessions.delete(digest(token))) this.saveSessionsSoon();
  }

  /** Host header must be this workbench (DNS-rebinding defence). */
  checkHost(req: IncomingMessage): Rejection | null {
    const host = req.headers.host;
    if (!host || !this.allowedHosts.has(host)) return { status: 421, reason: "unexpected Host" };
    return null;
  }

  /**
   * Origin rules. Browser control requests (all non-GET HTTP and every WebSocket handshake) must
   * carry an Origin equal to this server. GET requests may omit Origin (same-origin navigation),
   * but if a browser declares a cross-site fetch it is refused.
   */
  checkOrigin(req: IncomingMessage, required: boolean): Rejection | null {
    const origin = req.headers.origin;
    if (origin === undefined) {
      if (required) return { status: 403, reason: "missing Origin" };
      const site = req.headers["sec-fetch-site"];
      if (site !== undefined && site !== "same-origin" && site !== "none") {
        return { status: 403, reason: "cross-site fetch" };
      }
      return null;
    }
    if (!this.allowedOrigins.has(origin)) return { status: 403, reason: "untrusted Origin" };
    return null;
  }

  sessionFromHeader(req: IncomingMessage): string | null {
    const header = req.headers.authorization;
    if (typeof header !== "string" || !header.startsWith("Bearer ")) return null;
    return header.slice(7).trim() || null;
  }

  checkSession(req: IncomingMessage): Rejection | null {
    if (!this.validSession(this.sessionFromHeader(req))) return { status: 401, reason: "no valid workbench session" };
    return null;
  }

  /** WebSocket: the browser offers [WS_PROTOCOL, "banyan.auth.<session>"]; we only echo WS_PROTOCOL. */
  checkWebSocket(req: IncomingMessage): Rejection | null {
    const offered = String(req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((s) => s.trim());
    if (!offered.includes(WS_PROTOCOL)) return { status: 400, reason: "missing subprotocol" };
    const auth = offered.find((p) => p.startsWith(WS_AUTH_PREFIX));
    if (!this.validSession(auth ? auth.slice(WS_AUTH_PREFIX.length) : null)) {
      return { status: 401, reason: "no valid workbench session" };
    }
    return null;
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  /** Writes the sessions down; nothing keeps running afterwards. */
  close(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.writeSessions();
  }

  private validSession(token: string | null): boolean {
    this.notePassphraseFile();
    if (!token) return false;
    const key = digest(token);
    const record = this.sessions.get(key);
    if (!record) return false;
    const now = Date.now();
    if (now - record.lastSeen > SESSION_IDLE_MS) {
      this.sessions.delete(key);
      this.saveSessionsSoon();
      return false;
    }
    record.lastSeen = now;
    // The last-use time matters only after a restart; write it now and then.
    if (now - this.sessionsWrittenAt > SESSION_SAVE_MS) this.saveSessionsSoon();
    return true;
  }

  /** Picks up a passphrase that was set again, and ends every session when that happened. */
  private notePassphraseFile(): void {
    let stamp: string;
    try {
      const s = statSync(this.files.passphrase);
      stamp = `${s.mtimeMs} ${s.size} ${s.ino}`;
    } catch {
      stamp = "";
    }
    if (stamp === this.passphraseStamp) return;
    this.readPassphrase();
    this.sessions.clear();
    this.writeSessions();
  }

  private readPassphrase(): void {
    try {
      const s = statSync(this.files.passphrase);
      this.passphraseStamp = `${s.mtimeMs} ${s.size} ${s.ino}`;
    } catch {
      this.passphraseStamp = "";
    }
    if (!this.passphraseStamp) {
      this.passphrase = null;
      return;
    }
    const stored = readFileSync(this.files.passphrase, "utf8").trim();
    if (isPassphraseHash(stored)) {
      this.passphrase = stored;
    } else {
      this.passphrase = null;
      this.warning = "the passphrase file is not in the form this version understands; nobody can enter until it is set again";
    }
  }

  private readSessions(): void {
    this.sessions.clear();
    if (!existsSync(this.files.sessions)) return;
    try {
      const data = JSON.parse(readFileSync(this.files.sessions, "utf8")) as { format?: unknown; sessions?: unknown };
      if (data.format !== "banyan-sessions/1" || !Array.isArray(data.sessions)) throw new Error("format");
      const now = Date.now();
      for (const s of data.sessions as { hash?: unknown; created?: unknown; lastSeen?: unknown }[]) {
        if (typeof s?.hash !== "string" || !/^[0-9a-f]{64}$/.test(s.hash)) continue;
        const created = Number(s.created);
        const lastSeen = Number(s.lastSeen);
        if (!Number.isFinite(created) || !Number.isFinite(lastSeen) || now - lastSeen > SESSION_IDLE_MS) continue;
        this.sessions.set(s.hash, { created, lastSeen });
      }
    } catch {
      this.sessions.clear();
      this.warning = "the sessions file could not be read; browsers enter again with the passphrase";
    }
  }

  private saveSessionsSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.writeSessions();
    }, 2000);
    this.saveTimer.unref();
  }

  private writeSessions(): void {
    this.sessionsWrittenAt = Date.now();
    const body = JSON.stringify({
      format: "banyan-sessions/1",
      sessions: [...this.sessions].map(([hash, s]) => ({ hash, created: s.created, lastSeen: s.lastSeen })),
    });
    try {
      writeFileSync(`${this.files.sessions}.tmp`, body, { mode: 0o600 });
      renameSync(`${this.files.sessions}.tmp`, this.files.sessions);
    } catch {
      /* The sessions stay in memory; they are written at the next change or at shutdown. */
    }
  }
}

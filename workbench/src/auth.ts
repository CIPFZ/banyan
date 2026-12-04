// Workbench authentication and request-origin checks (AT-27, workbench part).
//
// Design notes (verified in W-02, see docs/w02-report.md):
// - Cookies are not port-isolated on 127.0.0.1/localhost, so any other local web service on another
//   port would receive them. The session token therefore lives in localStorage (origin-scoped,
//   including the port) and travels in an Authorization header (HTTP) or a WebSocket subprotocol.
//   Cross-origin pages cannot set either without a CORS grant, which this server never gives.
// - The login link carries a one-time token in the URL fragment, which browsers do not send to the
//   server or in Referer. It is exchanged once for a session token; a fresh link is then issued.
import { randomBytes, timingSafeEqual, createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

export const WS_PROTOCOL = "banyan.v1";
const WS_AUTH_PREFIX = "banyan.auth.";
const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

export interface Rejection {
  status: number;
  reason: string;
}

export class Auth {
  private loginToken: string;
  private sessions = new Map<string, { created: number; lastSeen: number }>();
  readonly allowedHosts: Set<string>;
  readonly allowedOrigins: Set<string>;

  constructor(
    readonly port: number,
    private onLoginToken: (token: string) => void,
    /** Other Host headers the operator allowed, e.g. a forwarded address they reach the workbench on. */
    extraHosts: string[] = [],
  ) {
    this.allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, ...extraHosts]);
    this.allowedOrigins = new Set([...this.allowedHosts].map((h) => `http://${h}`));
    this.loginToken = this.rotateLoginToken();
  }

  private rotateLoginToken(): string {
    this.loginToken = randomBytes(32).toString("base64url");
    this.onLoginToken(this.loginToken);
    return this.loginToken;
  }

  /** Exchanges the one-time login token for a session token. */
  login(candidate: unknown): string | null {
    if (typeof candidate !== "string" || candidate.length === 0) return null;
    if (!sameSecret(candidate, this.loginToken)) return null;
    this.rotateLoginToken();
    const session = randomBytes(32).toString("base64url");
    const now = Date.now();
    this.sessions.set(session, { created: now, lastSeen: now });
    return session;
  }

  logout(session: string): void {
    this.sessions.delete(session);
  }

  private validSession(token: string | null): boolean {
    if (!token) return false;
    for (const [candidate, record] of this.sessions) {
      if (sameSecret(candidate, token)) {
        const now = Date.now();
        if (now - record.lastSeen > SESSION_IDLE_MS) {
          this.sessions.delete(candidate);
          return false;
        }
        record.lastSeen = now;
        return true;
      }
    }
    return false;
  }

  /** Host header must name this loopback server (DNS-rebinding defence). */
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
}

// The workbench as this page knows it: the state the server pushes over one socket, whether that
// socket is up, and whether the person has entered. Components read it with useWorkbench().
import { useSyncExternalStore } from "react";
import { api, enter as enterWith, onAuthLost, request, authStatus, session, setSession, socketProtocols, type State } from "@/lib/api";
import { terminals } from "@/terminal/term";

export interface Workbench {
  state: State | null;
  connected: boolean;
  /** No usable session: the page shows the way in and nothing of the workbench. */
  loggedOut: boolean;
  /** Whether the owner has set an entry passphrase; null until the server answered. */
  configured: boolean | null;
}

let wb: Workbench = { state: null, connected: false, loggedOut: !session(), configured: null };
const listeners = new Set<() => void>();

function set(patch: Partial<Workbench>): void {
  wb = { ...wb, ...patch };
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getWorkbench(): Workbench {
  return wb;
}

export function useWorkbench(): Workbench {
  return useSyncExternalStore(subscribe, getWorkbench);
}

/** The workbench's state alone: components that read only it re-render only when it changes. */
export function useStateValue(): State | null {
  return useSyncExternalStore(subscribe, () => wb.state);
}

let control: WebSocket | null = null;
let attempt = 0;
let started = false;
/** Set once this document has told the workbench that it was loaded. */
let announced = false;
/** When the page last lost the workbench's state, to say how long it was gone. */
let lostAt: number | null = null;

/**
 * What the page knows about its own arrival, for the workbench's log: whether this document was
 * loaded anew and how (opened, reloaded, back or forward), how long after the previous document
 * in this tab, or, for a later connection, how long the page was without one.
 */
function arrival(): { t: "hello"; kind: "load" | "again"; navigation?: string; afterSeconds: number | null; loads: number; route: string } {
  const route = location.hash;
  if (announced && lostAt !== null) return { t: "hello", kind: "again", afterSeconds: Math.round((Date.now() - lostAt) / 1000), loads: 0, route };
  const now = Date.now();
  let afterSeconds: number | null = null;
  let loads = 1;
  try {
    const previous = JSON.parse(sessionStorage.getItem("banyan.arrival") ?? "null") as { at: number; loads: number } | null;
    if (previous) {
      afterSeconds = Math.round((now - previous.at) / 1000);
      loads = previous.loads + 1;
    }
    sessionStorage.setItem("banyan.arrival", JSON.stringify({ at: now, loads }));
  } catch {
    /* the log then says nothing about earlier documents */
  }
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return { t: "hello", kind: "load", navigation: navigation?.type, afterSeconds, loads, route };
}

/** Connects (and keeps reconnecting) to the workbench's state socket while the page is entered. */
function connect(): void {
  if (wb.loggedOut || !session()) return;
  control?.close();
  const ws = new WebSocket(`ws://${location.host}/ws/control`, socketProtocols());
  control = ws;
  ws.onopen = () => {
    attempt = 0;
    set({ connected: true });
    // The workbench logs it, so that a page that loads itself again can be told from one that
    // only looks as if it did.
    try {
      ws.send(JSON.stringify(arrival()));
    } catch {
      /* nothing turns on the log line */
    }
    announced = true;
    lostAt = null;
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.t === "state") set({ state: msg as State });
  };
  ws.onclose = () => {
    if (control !== ws) return;
    control = null;
    if (announced) lostAt = Date.now();
    set({ connected: false });
    if (wb.loggedOut) return;
    // A refused handshake gives no reason to the page; ask the API whether the session is valid.
    void api("/api/state").catch(() => undefined);
    setTimeout(connect, Math.min(5000, 300 * 2 ** attempt++));
  };
}

/** Call once when the page opens. */
export function start(): void {
  if (started) return;
  started = true;
  onAuthLost(() => {
    terminals.stopped = true;
    control?.close();
    control = null;
    set({ loggedOut: true, connected: false });
  });
  void authStatus()
    .then((s) => set({ configured: s.configured }))
    .catch(() => set({ configured: null }));
  if (session()) connect();
  else set({ loggedOut: true });
}

/** Sends the entry passphrase and starts receiving the workbench. */
export async function enter(passphrase: string): Promise<void> {
  const token = await enterWith(passphrase);
  setSession(token);
  terminals.resume();
  set({ loggedOut: false });
  connect();
}

export async function logout(): Promise<void> {
  set({ loggedOut: true, connected: false, state: null });
  terminals.stopped = true;
  control?.close();
  control = null;
  await request("POST", "/api/logout", {}).catch(() => undefined);
  setSession(null);
}

/** The person opened this session: replies and prompts in it are no longer news. */
export function markSeen(nodeId: string): void {
  void api(`/api/nodes/${nodeId}/seen`, {}).catch(() => undefined);
}

export async function fetchTimeline(nodeId: string) {
  return api<{ timeline: import("@/lib/api").TimelineEntry[] }>(`/api/nodes/${nodeId}/timeline`);
}

/** What has happened in a requirement's sessions, oldest first. */
export function fetchRequirementTimeline(requirementId: string) {
  return api<{ timeline: import("@/lib/activity").RequirementEvent[] }>(`/api/requirements/${requirementId}/timeline`);
}

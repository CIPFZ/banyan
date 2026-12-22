// The workbench as this page knows it: the state the server pushes over one socket, whether that
// socket is up, and whether the person has entered. Components read it with useWorkbench(), or,
// better, the part of it they need with useSelected().
//
// The workbench sends its whole state at every change, however many sessions it holds. What did not
// change between two of them is kept as it was (reconcile): an object that is equal to the one
// before it is the same object again, so that a component which asked for a part of the state sees
// nothing new when nothing of that part changed, and a push that changed one session costs what
// that one session costs.
import { useMemo, useRef, useSyncExternalStore } from "react";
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
  // Nothing to tell when nothing changed (a push of the state in which nothing of it did).
  if (Object.entries(patch).every(([k, v]) => (wb as unknown as Record<string, unknown>)[k] === v)) return;
  wb = { ...wb, ...patch };
  for (const l of listeners) l();
}

/** Whether two things the state holds are equal, all the way down. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const k in x) if (!(k in y) || !same(x[k], y[k])) return false;
  for (const k in y) if (!(k in x)) return false;
  return true;
}

/** The list as it was when it holds the same things, each of them equal to the one before it. */
function share<T>(before: T[] | undefined, next: T[]): T[] {
  if (before && before.length === next.length && next.every((x, i) => same(before[i], x))) return before;
  return next.map((x, i) => (before && same(before[i], x) ? before[i]! : x));
}

function reconcile(before: State | null, next: State): State {
  if (!before) return next;
  const projects = share(before.projects, next.projects);
  const repos = share(before.repos, next.repos);
  const requirements = share(before.requirements, next.requirements);
  const features = share(before.features, next.features);
  const nodes = share(before.nodes, next.nodes);
  const messages = share(before.messages, next.messages);
  if (projects === before.projects && repos === before.repos && requirements === before.requirements && features === before.features && nodes === before.nodes && messages === before.messages) return before;
  return { t: "state", projects, repos, requirements, features, nodes, messages };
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

export function useConnected(): boolean {
  return useSyncExternalStore(subscribe, () => wb.connected);
}

export function useLoggedOut(): boolean {
  return useSyncExternalStore(subscribe, () => wb.loggedOut);
}

/** Whether two lists hold the same things, each in the same place. */
export function sameList<T>(a: T[], b: T[]): boolean {
  return a === b || (a.length === b.length && a.every((x, i) => Object.is(x, b[i])));
}

/** Whether two things have the same values (compared as they are, not all the way down). */
export function sameFields<T extends object>(a: T, b: T): boolean {
  if (a === b) return true;
  for (const k in a) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  for (const k in b) if (!(k in a)) return false;
  return true;
}

/** A part of the workbench's state, as this component needs it. It is read again whenever the state
 *  changes, but it is the same value as before when that part did not change, so that what is
 *  memoised on it (a child component) is not drawn again. `select` may close over `deps`. */
export function useSelected<T>(select: (state: State | null) => T, deps: unknown[] = [], sameValue: (a: T, b: T) => boolean = Object.is): T {
  const state = useStateValue();
  const read = useMemo(() => select, deps); // eslint-disable-line react-hooks/exhaustive-deps
  const value = useMemo(() => read(state), [read, state]);
  const last = useRef(value);
  if (!sameValue(last.current, value)) last.current = value;
  return last.current;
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
    if (msg.t === "state") set({ state: reconcile(wb.state, msg as State) });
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

/** Tells the workbench something about this page, for its log; false when it is not connected. */
export function tell(message: object): boolean {
  if (!control || control.readyState !== WebSocket.OPEN) return false;
  control.send(JSON.stringify(message));
  return true;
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

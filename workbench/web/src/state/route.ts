// Where in the workbench the page is, kept in the address bar so that a refresh returns to the
// same session: `#/p/<project>/r/<requirement>/n/<session>`.
import { useSyncExternalStore } from "react";

export interface Route {
  projectId: string | null;
  requirementId: string | null;
  nodeId: string | null;
}

export const HOME: Route = { projectId: null, requirementId: null, nodeId: null };
/** Where the person last was, for a page opened without a place in the address bar. */
const ROUTE_KEY = "banyan.route";

export function parseHash(hash: string): Route {
  const r: Route = { ...HOME };
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const key = parts[i];
    const value = parts[i + 1];
    if (key === "p" && value) r.projectId = value;
    else if (key === "r" && value) r.requirementId = value;
    else if (key === "n" && value) r.nodeId = value;
    else continue;
    i++;
  }
  return r;
}

export function hashOf(r: Route): string {
  let s = "#/";
  if (r.projectId) {
    s += `p/${r.projectId}`;
    if (r.requirementId) {
      s += `/r/${r.requirementId}`;
      if (r.nodeId) s += `/n/${r.nodeId}`;
    }
  }
  return s;
}

let current = parseHash(location.hash);
const listeners = new Set<() => void>();

function read(): Route {
  return current;
}

function changed(): void {
  current = parseHash(location.hash);
  try {
    if (current.projectId) localStorage.setItem(ROUTE_KEY, hashOf(current));
  } catch {
    /* storage unavailable: the place still lives in the address bar */
  }
  for (const l of listeners) l();
}

window.addEventListener("hashchange", changed);

export function getRoute(): Route {
  return current;
}

export function useRoute(): Route {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
  );
}

export function navigate(r: Route, replace = false): void {
  const hash = hashOf(r);
  if (replace) {
    history.replaceState(null, "", hash);
    changed();
  } else if (location.hash === hash) changed();
  else location.hash = hash;
}

export function savedRoute(): Route | null {
  try {
    const saved = localStorage.getItem(ROUTE_KEY);
    return saved && parseHash(saved).projectId ? parseHash(saved) : null;
  } catch {
    return null;
  }
}

export function sameRoute(a: Route, b: Route): boolean {
  return a.projectId === b.projectId && a.requirementId === b.requirementId && a.nodeId === b.nodeId;
}

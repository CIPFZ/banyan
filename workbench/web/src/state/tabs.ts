// The sessions open in each requirement, as tabs above the terminal. Closing a tab only stops
// showing a session; its process and what the person typed there are untouched.
import { useSyncExternalStore } from "react";

const KEY = "banyan.tabs.v1";
/** Tabs beyond this are refused: a strip of many tabs cannot be read at a glance. */
const MAX_TABS = 12;

function load(): Record<string, string[]> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Record<string, unknown> | null;
    if (!saved || typeof saved !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(saved)) if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === "string");
    return out;
  } catch {
    return {};
  }
}

let tabs = load();
const listeners = new Set<() => void>();

function changed(): void {
  for (const l of listeners) l();
  try {
    localStorage.setItem(KEY, JSON.stringify(tabs));
  } catch {
    /* remembered only for this visit */
  }
}

/** The same empty list every time: a snapshot must not change identity between reads. */
const NONE: string[] = [];

export function getTabs(requirementId: string | null | undefined): string[] {
  return (requirementId && tabs[requirementId]) || NONE;
}

export function useTabs(requirementId: string | null | undefined): string[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => getTabs(requirementId),
  );
}

/** Opens a session as the last tab of its requirement, or brings nothing new if it is open. */
export function openTab(requirementId: string, nodeId: string): void {
  const list = tabs[requirementId] ?? [];
  if (list.includes(nodeId)) return;
  tabs = { ...tabs, [requirementId]: [...list.slice(-(MAX_TABS - 1)), nodeId] };
  changed();
}

/** Closes a tab. Returns the session to show instead: the one to its left, or right, or none. */
export function closeTab(requirementId: string, nodeId: string): string | null {
  const list = tabs[requirementId] ?? [];
  const at = list.indexOf(nodeId);
  if (at < 0) return null;
  const rest = list.filter((x) => x !== nodeId);
  tabs = { ...tabs, [requirementId]: rest };
  changed();
  return rest[Math.max(0, at - 1)] ?? null;
}

/** Forgets tabs of sessions that no longer exist (a feature was removed). */
export function pruneTabs(existing: (id: string) => boolean): void {
  let changedAny = false;
  const next: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(tabs)) {
    next[k] = v.filter(existing);
    if (next[k]!.length !== v.length) changedAny = true;
  }
  if (!changedAny) return;
  tabs = next;
  changed();
}

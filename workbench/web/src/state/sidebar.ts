// The sidebar's one fold of its own. The project the person is in shows what is under it until
// they click its row again; a further click shows it again. It is about the sidebar alone (the
// screen does not change), and it is kept for as long as the page lives, also while the sidebar is
// hidden.
import { useSyncExternalStore } from "react";

let folded: string | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The project the person folded by clicking its row again, if it is the one they folded last. */
function foldedProject(): string | null {
  return folded;
}

export function useFoldedProject(): string | null {
  return useSyncExternalStore(subscribe, foldedProject);
}

export function setFoldedProject(projectId: string | null): void {
  folded = projectId;
  for (const l of listeners) l();
}

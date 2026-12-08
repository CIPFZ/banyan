// Which panels are open and how wide, remembered between visits. Panels are the person's choice:
// the sidebar and the inspector each open and close, and focus mode closes both so that the
// terminal (or the tree) has the whole window.
import { useCallback, useSyncExternalStore } from "react";

export interface Layout {
  sidebar: boolean;
  inspector: boolean;
  focus: boolean;
  sidebarWidth: number;
  inspectorWidth: number;
}

const KEY = "banyan.layout.v1";
const DEFAULT: Layout = { sidebar: true, inspector: false, focus: false, sidebarWidth: 216, inspectorWidth: 300 };
export const LIMITS = {
  sidebarWidth: [168, 360],
  inspectorWidth: [260, 380],
} as const;

const clamp = (key: keyof typeof LIMITS, value: number) => {
  const [min, max] = LIMITS[key];
  return Math.min(max, Math.max(min, Math.round(value)));
};

function load(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Layout> | null;
    if (!saved) return DEFAULT;
    // Only what the layout has today is taken over: panels that once had a place here are not.
    return {
      ...DEFAULT,
      ...Object.fromEntries(Object.entries(DEFAULT).map(([k, d]) => [k, typeof saved[k as keyof Layout] === typeof d ? saved[k as keyof Layout] : d])),
    };
  } catch {
    return DEFAULT;
  }
}

let layout = load();
const listeners = new Set<() => void>();

function set(patch: Partial<Layout>): void {
  layout = { ...layout, ...patch };
  if ("sidebarWidth" in patch) layout.sidebarWidth = clamp("sidebarWidth", layout.sidebarWidth);
  if ("inspectorWidth" in patch) layout.inspectorWidth = clamp("inspectorWidth", layout.inspectorWidth);
  for (const l of listeners) l();
}

let saveTimer: number | undefined;

/** Writes the layout down now and then, not on every pixel of a drag. */
function persist(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(layout));
    } catch {
      /* remembered only for this visit */
    }
  }, 300);
}

window.addEventListener("pagehide", () => {
  clearTimeout(saveTimer);
  try {
    localStorage.setItem(KEY, JSON.stringify(layout));
  } catch {
    /* not remembered */
  }
});

export function getLayout(): Layout {
  return layout;
}

export function useLayout(): [Layout, (patch: Partial<Layout>) => void] {
  const value = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getLayout,
  );
  const update = useCallback((patch: Partial<Layout>) => {
    set(patch);
    persist();
  }, []);
  return [value, update];
}

// The page's colours: VS Code's dark theme or its light one, the person's choice, remembered in
// this browser. The choice is the `dark` class on the page's root (what the components' own
// `dark:` styles go by) and the colours in index.css under it; the terminal follows it too.
import { useSyncExternalStore } from "react";

export type Theme = "dark" | "light";

const KEY = "banyan.theme";
const listeners = new Set<() => void>();

function load(): Theme {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

let theme = load();

function apply(): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
}
// Before anything is drawn, so that the page does not first show in the other colours.
apply();

export function getTheme(): Theme {
  return theme;
}

export function setTheme(next: Theme): void {
  if (next === theme) return;
  theme = next;
  apply();
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* only for this visit */
  }
  for (const l of listeners) l();
}

export function onTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): Theme {
  return useSyncExternalStore(onTheme, getTheme);
}

// The whole workbench full screen, as a video player does it: the browser's tabs and address bar
// go, the page stays as it is. In full screen the browser keeps Esc for leaving it, so Esc does not
// reach Claude Code (where it interrupts); only a secure origin may lock the key for the page, and
// there it is locked. The person is told so when entering where it is not.
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { isMac } from "@/lib/clipboard";
import { getRoute } from "@/state/route";
import { terminals } from "@/terminal/term";

export const FULLSCREEN_KEYS = `${isMac() ? "⌘" : "Ctrl"} Shift Enter`;

type KeyboardLock = { lock?: (keys: string[]) => Promise<void> };

export const canFullscreen = (): boolean => typeof document.documentElement.requestFullscreen === "function" && document.fullscreenEnabled;

/** Enters or leaves full screen; the keyboard stays with the session on screen. */
export function toggleFullscreen(): void {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => undefined);
  } else if (canFullscreen()) {
    const keyboard = (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;
    void document.documentElement
      .requestFullscreen({ navigationUI: "hide" })
      .then(async () => {
        if (window.isSecureContext && keyboard?.lock) await keyboard.lock(["Escape"]).catch(() => undefined);
        else toast("已全屏", { id: "fullscreen", description: `按 Esc 或 ${FULLSCREEN_KEYS} 退出。全屏时 Esc 归浏览器，要中断 Claude Code 请用会话条上的“中断”。`, duration: 6000 });
      })
      .catch(() => toast.error("浏览器没有让页面全屏", { id: "fullscreen" }));
  }
  if (getRoute().nodeId) requestAnimationFrame(() => terminals.focus());
}

const subscribe = (l: () => void) => {
  document.addEventListener("fullscreenchange", l);
  return () => document.removeEventListener("fullscreenchange", l);
};

/** Whether the workbench is full screen now. */
export function useFullscreen(): boolean {
  return useSyncExternalStore(subscribe, () => !!document.fullscreenElement);
}

// Immersive work: the toolbar, the sidebar, a session's bar and the inspector step aside, and what
// is on screen (the session's terminal, usually) takes the whole window. A small bar in the top
// right corner keeps what waits for the person and the way back; it shows for a moment on entering,
// when the pointer comes to the top edge, and while something waits.
//
// The browser's own full screen is taken as well only where the page can keep Esc for itself
// (keyboard lock, which browsers give a secure origin only): elsewhere the browser leaves its full
// screen on Esc and the key never reaches Claude Code, where it interrupts. There the person is told
// the browser's key for it (⌃⌘F, F11), under which Esc stays with the page.
import { useEffect, useRef, useState } from "react";
import { Minimize2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";
import { IconButton } from "@/components/IconButton";
import { Attention, type Waiting } from "@/app/Attention";
import { getLayout, updateLayout } from "@/state/layout";
import { getRoute } from "@/state/route";
import { terminals } from "@/terminal/term";
import { isMac } from "@/lib/clipboard";

export const IMMERSIVE_KEYS = `${isMac() ? "⌘" : "Ctrl"} Shift Enter`;
/** How long the bar stays after entering, or after the pointer left the top edge. */
const SHOWN_MS = 2500;

type KeyboardLock = { lock?: (keys: string[]) => Promise<void> };

function enterScreen(): boolean {
  const keyboard = (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;
  if (!window.isSecureContext || !keyboard?.lock || !document.documentElement.requestFullscreen) return false;
  document.documentElement
    .requestFullscreen()
    .then(() => keyboard.lock?.(["Escape"]))
    .catch(() => undefined);
  return true;
}

function leaveScreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
}

/** Enters or leaves immersive work; the keyboard stays with the session on screen. */
export function toggleImmersive(): void {
  const on = !getLayout().immersive;
  updateLayout({ immersive: on });
  if (on) {
    if (!enterScreen()) toast("沉浸式工作", { id: "immersive", description: `${IMMERSIVE_KEYS} 或右上角的按钮退出。要占满整个屏幕，再按浏览器的 ${isMac() ? "⌃⌘F" : "F11"}。`, duration: 5000 });
  } else {
    leaveScreen();
  }
  if (getRoute().nodeId) requestAnimationFrame(() => terminals.focus());
}

export function ImmersiveBar({ waiting }: { waiting: Waiting[] }) {
  const [recent, setRecent] = useState(true);
  const [hover, setHover] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const showForAWhile = () => {
    setRecent(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setRecent(false), SHOWN_MS);
  };
  useEffect(() => {
    showForAWhile();
    return () => clearTimeout(timer.current);
  }, []);
  const shown = recent || hover || waiting.length > 0;
  return (
    <>
      <div className="fixed inset-x-0 top-0 z-40 h-1.5" aria-hidden="true" onMouseEnter={showForAWhile} />
      <div
        data-slot="immersive-bar"
        className={cn(
          "fixed top-2 right-3 z-40 flex items-center gap-0.5 rounded-lg border border-window-border bg-window p-0.5 shadow-lg transition-opacity select-none",
          shown ? "opacity-100" : "pointer-events-none opacity-0",
        )}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => {
          setHover(false);
          showForAWhile();
        }}
      >
        <Attention items={waiting} />
        <IconButton label={`退出沉浸式（${IMMERSIVE_KEYS}）`} data-action="leave-immersive" onClick={toggleImmersive}>
          <Minimize2 />
        </IconButton>
      </div>
    </>
  );
}

import type { PointerEvent as ReactPointerEvent } from "react";
import { cn } from "cn";

/** The edge between two panels: drag it to give one of them more room. Double-click resets it. */
export function SplitHandle({
  side,
  width,
  onChange,
  min,
  max,
  label,
}: {
  /** On which side of the handle the panel whose width changes is. */
  side: "left" | "right";
  width: number;
  onChange: (width: number) => void;
  min: number;
  max: number;
  label: string;
}) {
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startWidth = width;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const next = side === "left" ? startWidth + dx : startWidth - dx;
      onChange(Math.min(max, Math.max(min, next)));
    };
    const up = (ev: PointerEvent) => {
      move(ev);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      try {
        if (handle.hasPointerCapture(ev.pointerId)) handle.releasePointerCapture(ev.pointerId);
      } catch {
        /* the pointer was released by the browser already */
      }
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    const cancel = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      /* not supported: the window listeners still follow the pointer */
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      tabIndex={-1}
      onPointerDown={down}
      onDoubleClick={() => onChange(side === "left" ? 272 : 300)}
      className={cn("group relative w-px shrink-0 bg-window-border transition-colors", side === "left" ? "-ml-px" : "-mr-px")}
    >
      <div className="absolute inset-y-0 -left-1 -right-1 cursor-col-resize" />
      <div className="pointer-events-none absolute inset-y-0 left-0 w-px bg-transparent transition-colors group-hover:bg-foreground/25 group-active:bg-foreground/40" />
    </div>
  );
}

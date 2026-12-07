// A requirement is chosen but no session is on screen, because every tab was closed.
export function NoSession({ onSwitch }: { onSwitch: () => void }) {
  const mod = navigator.platform.includes("Mac") ? "⌘" : "Ctrl";
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 bg-window px-8 text-center select-none" data-page="no-session">
      <p className="text-[14px] font-medium">这个需求下没有打开的会话</p>
      <p className="mt-1 text-[13px] text-muted-foreground">从左边的协作树里选一个，或者：</p>
      <button type="button" data-action="switcher" className="mt-3 text-[13px] text-primary underline-offset-2 hover:underline" onClick={onSwitch}>
        切换会话…
        <span className="ml-2 text-xs text-muted-foreground">{mod} K</span>
      </button>
    </div>
  );
}

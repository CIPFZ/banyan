// The bar across the top: how to show and hide the panels, where the person is, what waits for
// them, and the way out. It stays clear of anything that belongs to the content below.
import { memo, useState } from "react";
import { ChevronRight, EllipsisVertical, Keyboard, LogOut, Maximize, Minimize, Moon, PanelLeft, PanelRight, Sun } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/IconButton";
import type { Layout } from "@/state/layout";
import { navigate } from "@/state/route";
import { setFoldedProject } from "@/state/sidebar";
import { setTheme, useTheme } from "@/state/theme";
import { Attention, type Waiting } from "@/app/Attention";
import { FULLSCREEN_KEYS, canFullscreen, toggleFullscreen, useFullscreen } from "@/app/Fullscreen";
import { backToTerminal } from "@/app/focus";
import { backToTree, openSession, type View } from "@/app/useView";

const mod = navigator.platform.includes("Mac") ? "⌘" : "Ctrl";

const SHORTCUTS: [string, string][] = [
  [`${mod} K`, "切换会话"],
  [`${mod} B`, "显示或隐藏边栏"],
  [FULLSCREEN_KEYS, "全屏或退出全屏（全屏时 Esc 也退出）"],
  ["Shift Enter", "在 Claude Code 的输入框里换行"],
  [`${mod} C / V`, "复制选中的 / 粘贴（Ctrl Shift C / V 同样）"],
  ["拖选", "Claude Code 里拖选即复制；之后按复制键再复制一次"],
  [`${navigator.platform.includes("Mac") ? "⌥" : "Shift"} 拖选`, "由终端自己选中，不经 Claude Code"],
];

// Drawn again only when what it shows changed: the place, the panels, what waits, not for every
// change in the workbench's state.
export const Toolbar = memo(function Toolbar({
  view,
  layout,
  setLayout,
  waiting,
  onSwitch,
  onLogout,
}: {
  view: View;
  layout: Layout;
  setLayout: (patch: Partial<Layout>) => void;
  /** What waits for the person in other sessions; sits at the trailing end. */
  waiting: Waiting[];
  onSwitch: () => void;
  onLogout: () => void;
}) {
  const { project, requirement } = view;
  const [keys, setKeys] = useState(false);
  const inRequirement = !!requirement;
  const fullscreen = useFullscreen();
  const theme = useTheme();

  return (
    <header data-slot="toolbar" className="flex h-12 shrink-0 items-center gap-0.5 border-b border-window-border bg-window px-2 select-none">
      <img src="/banyan-icon.png" alt="" className="ml-1.5 size-6 rounded-md" />

      <IconButton
        label={layout.sidebar ? "隐藏边栏" : "显示边栏"}
        on={layout.sidebar}
        data-action="toggle-sidebar"
        className="ml-1.5"
        // The keyboard goes back to the session on screen: the person was typing there, and a
        // button that keeps the keyboard would take the next keystrokes.
        onClick={() => {
          setLayout({ sidebar: !layout.sidebar });
          if (view.node) openSession(view.node.id);
        }}
      >
        <PanelLeft />
      </IconButton>

      <nav aria-label="当前位置" className="ml-1 flex min-w-0 items-center gap-0.5 text-[13px]">
        {project ? (
          <>
            <button
              type="button"
              data-action="open-project"
              className="max-w-48 truncate rounded-md px-1.5 py-0.5 font-medium transition-colors hover:bg-foreground/5"
              // Going to the project itself shows it open in the sidebar, also when it was folded.
              onClick={() => {
                navigate({ projectId: project.id, requirementId: null, nodeId: null });
                setFoldedProject(null);
              }}
            >
              {project.name}
            </button>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            {requirement ? (
              view.node ? (
                // In a session, the way back to the tree is also here.
                <button
                  type="button"
                  data-action="back-to-tree"
                  className="max-w-64 truncate rounded-md px-1 py-0.5 text-secondary-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
                  title="回到这个需求的群视图；会话继续运行"
                  onClick={backToTree}
                >
                  {requirement.title}
                </button>
              ) : (
                <span className="max-w-64 truncate px-1 py-0.5 text-secondary-foreground">{requirement.title}</span>
              )
            ) : (
              <span className="px-1 py-0.5 text-muted-foreground">概览</span>
            )}
          </>
        ) : (
          <span className="px-1.5 py-0.5 font-medium">项目</span>
        )}
      </nav>

      {/* At the right: what waits for the person, and the rest behind "more". A button here has to
          be used often; everything else lives in the menu. */}
      <div className="ml-auto flex items-center gap-0.5">
        {/* The colours: VS Code's dark theme or its light one. */}
        <IconButton
          label={theme === "dark" ? "换成亮色" : "换成暗色"}
          data-action="theme"
          data-theme={theme}
          onClick={() => {
            setTheme(theme === "dark" ? "light" : "dark");
            if (view.node) openSession(view.node.id);
          }}
        >
          {theme === "dark" ? <Sun /> : <Moon />}
        </IconButton>
        {canFullscreen() ? (
          <IconButton label={`${fullscreen ? "退出全屏" : "全屏"}（${FULLSCREEN_KEYS}）`} data-action="fullscreen" onClick={toggleFullscreen}>
            {fullscreen ? <Minimize /> : <Maximize />}
          </IconButton>
        ) : null}
        <Attention items={waiting} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton label="更多" data-action="more" className="ml-1">
              <EllipsisVertical />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={4} className="w-56" onCloseAutoFocus={backToTerminal}>
            {view.node ? (
              <>
                <DropdownMenuCheckboxItem
                  checked={layout.inspector}
                  onCheckedChange={(checked) => {
                    setLayout({ inspector: checked });
                    if (view.node) openSession(view.node.id);
                  }}
                  data-action="toggle-inspector"
                >
                  <PanelRight />
                  会话详情
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            {inRequirement ? (
              <>
                <DropdownMenuItem onSelect={onSwitch} data-action="switcher">
                  切换会话…
                  <span className="ml-auto pl-4 text-xs text-muted-foreground">{mod} K</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuItem onSelect={() => setKeys(true)} data-action="shortcuts">
              快捷键
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onLogout} data-action="logout">
              <LogOut />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <Dialog open={keys} onOpenChange={setKeys}>
        <DialogContent className="sm:max-w-sm" onCloseAutoFocus={backToTerminal}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <Keyboard className="size-4 text-muted-foreground" />
              快捷键
            </DialogTitle>
            <DialogDescription className="text-[13px]">在终端里输入时同样有效。</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-[13px]">
            {SHORTCUTS.map(([key, what]) => (
              <div key={key} className="contents">
                <dt>
                  <kbd className="kbd">{key}</kbd>
                </dt>
                <dd className="text-secondary-foreground">{what}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </header>
  );
});

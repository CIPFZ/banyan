// The page: a toolbar, the sidebar, and the main area. The main area shows the tree of the
// requirement; when the person enters a session from the tree, it shows that session's terminal
// with a bar above it, until they go back. Every panel can be closed. The terminals outlive
// every change around them.
import { useEffect, useState } from "react";
import { cn } from "cn";
import { Toaster } from "@/components/ui/sonner";
import { SplitHandle } from "@/components/SplitHandle";
import { Attention, waitingIn } from "@/app/Attention";
import { EnterPage } from "@/app/EnterPage";
import { Inspector } from "@/app/Inspector";
import { NodeHeader } from "@/app/NodeHeader";
import { RequirementTree } from "@/app/RequirementTree";
import { Sidebar, type DialogKind } from "@/app/Sidebar";
import { Switcher } from "@/app/Switcher";
import { TerminalStage } from "@/app/TerminalStage";
import { Toolbar } from "@/app/Toolbar";
import { NewFeatureDialog, NewProjectDialog, NewRequirementDialog, RepoDialog } from "@/app/dialogs";
import { LifecycleDialogs } from "@/app/lifecycle";
import { terminals } from "@/terminal/term";
import { Home } from "@/app/pages/Home";
import { Overview } from "@/app/pages/Overview";
import { useView } from "@/app/useView";
import { LIMITS, getLayout, useLayout } from "@/state/layout";
import { addChord, addPlain, isCommand } from "@/state/shortcuts";
import { logout, markSeen, start, useWorkbench } from "@/state/store";

export default function App() {
  useEffect(() => start(), []);
  const wb = useWorkbench();
  const view = useView();
  const [layout, setLayout] = useLayout();
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const { project, requirement, node } = view;

  const showSidebar = layout.sidebar;
  // The inspector tells about the session on screen; it is opened from the "more" menu.
  const showInspector = layout.inspector && !!node;
  // The tree is the main view of a requirement; a session on screen takes its place.
  const inTree = !!requirement && !node;

  // A session on screen has been seen: what waited in it is no longer news.
  useEffect(() => {
    if (node && (node.unseen || node.attention)) markSeen(node.id);
  }, [node?.id, node?.unseen, node?.attention?.since]);

  // ⌘/Ctrl K opens the session switcher from anywhere.
  useEffect(
    () =>
      addChord((e) => {
        if (isCommand(e) && !e.shiftKey && e.key.toLowerCase() === "k") {
          setSwitcher((open) => !open);
          return true;
        }
        return false;
      }),
    [],
  );

  // Outside forms: the sidebar.
  useEffect(
    () =>
      addPlain((e) => {
        if (isCommand(e) && !e.shiftKey && e.key.toLowerCase() === "b") {
          setLayout({ sidebar: !getLayout().sidebar });
          return true;
        }
        return false;
      }),
    [setLayout],
  );

  const waiting = waitingIn(wb.state?.nodes ?? [], node?.id ?? null);

  // A session that left the workbench (its feature, its requirement or its project was deleted)
  // has no terminal left to show: its pane is dropped, and its socket is not reopened.
  useEffect(() => {
    if (wb.state) terminals.forgetMissing(new Set(wb.state.nodes.map((n) => n.id)));
  }, [wb.state]);

  const closeDialog = () => setDialog(null);
  const repoForm = dialog && typeof dialog === "object" && dialog.kind === "repo" ? dialog : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-window text-foreground">
      <Toolbar view={view} layout={layout} setLayout={setLayout} onSwitch={() => setSwitcher(true)} onLogout={() => void logout()}>
        <Attention items={waiting} />
      </Toolbar>

      <div className="relative flex min-h-0 flex-1">
        {/* Over the panels, not between them: a connection that comes and goes must not move the
            whole page each time. */}
        {wb.state && !wb.connected && !wb.loggedOut ? (
          <div role="status" className="status-banner absolute inset-x-0 top-0 z-30 flex h-8 items-center gap-2 border-b px-3 text-[12px]">
            <span aria-hidden="true" className="status-mark attention" />
            与 Banyan 服务的连接已断开，正在重连。下面显示的是断开前的状态，不代表现在。
          </div>
        ) : null}
        {showSidebar ? (
          <>
            <Sidebar view={view} width={layout.sidebarWidth} onDialog={setDialog} />
            <SplitHandle side="left" width={layout.sidebarWidth} min={LIMITS.sidebarWidth[0]} max={LIMITS.sidebarWidth[1]} onChange={(w) => setLayout({ sidebarWidth: w })} label="调整边栏宽度" />
          </>
        ) : null}

        <main className="flex min-w-0 flex-1">
          {/* The main view: the requirement's tree, or the session entered from it. The inspector,
             when open, stands to the right of this whole view. */}
          <div className="relative min-w-0 flex-1">
            {/* The tree, where the person sees how the requirement's sessions are doing and enters one. */}
            {inTree ? <RequirementTree view={view} onNewFeature={() => setDialog("feature")} onDialog={setDialog} /> : null}

            {/* The session on screen, or the project's pages. It only lies under the tree: the
                terminals' host element stays in the page for as long as the page lives, so that a
                session is as it was when the person comes back to it. */}
            <section className={cn("absolute inset-0 flex-col", inTree ? "hidden" : "flex")} aria-label={node?.name ?? requirement?.title ?? project?.name ?? "项目"}>
              {node ? <NodeHeader state={wb.state} node={node} /> : null}
              <div className="relative min-h-0 flex-1 bg-terminal">
                <TerminalStage node={requirement ? node : null} />
                {wb.state && !requirement ? view.project ? <Overview view={view} onDialog={setDialog} /> : <Home onNewProject={() => setDialog("project")} onDialog={setDialog} /> : null}
                {!wb.state && !wb.loggedOut ? (
                  <div className="absolute inset-0 z-10 flex items-center justify-center bg-window text-[13px] text-muted-foreground" role="status">
                    正在连接 Banyan…
                  </div>
                ) : null}
              </div>
            </section>
          </div>

          {showInspector ? (
            <>
              <SplitHandle side="right" width={layout.inspectorWidth} min={LIMITS.inspectorWidth[0]} max={LIMITS.inspectorWidth[1]} onChange={(w) => setLayout({ inspectorWidth: w })} label="调整检查器宽度" />
              <Inspector view={view} width={layout.inspectorWidth} onClose={() => setLayout({ inspector: false })} />
            </>
          ) : null}
        </main>
      </div>

      <NewProjectDialog open={dialog === "project"} onOpenChange={(open) => !open && closeDialog()} />
      <NewRequirementDialog projectId={project?.id ?? null} open={dialog === "requirement"} onOpenChange={(open) => !open && closeDialog()} />
      <NewFeatureDialog requirement={requirement} open={dialog === "feature"} onOpenChange={(open) => !open && closeDialog()} />
      <RepoDialog
        projectId={project?.id ?? null}
        repo={repoForm?.repo ?? null}
        open={!!repoForm}
        onOpenChange={(open) => !open && closeDialog()}
        // "移除" in the form hands over to the confirmation, which is one of the life cycle's.
        onRemove={(repoId) => setDialog({ kind: "delete-repo", id: repoId })}
      />
      <LifecycleDialogs dialog={dialog} onClose={closeDialog} />
      <Switcher open={switcher} onOpenChange={setSwitcher} />
      <Toaster theme="dark" position="bottom-right" closeButton />

      {wb.loggedOut ? <EnterPage onEntered={() => undefined} /> : null}
    </div>
  );
}

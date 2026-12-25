// The page: a toolbar, the sidebar, and the main area. The main area shows the tree of the
// requirement; when the person enters a session from the tree, it shows that session's terminal
// with a bar above it, until they go back. Every panel can be closed. The terminals outlive
// every change around them.
import { useCallback, useEffect, useState } from "react";
import { cn } from "cn";
import { Toaster } from "@/components/ui/sonner";
import { SplitHandle } from "@/components/SplitHandle";
import { waitingIn } from "@/app/Attention";
import { EnterPage } from "@/app/EnterPage";
import { ImmersiveBar, toggleImmersive } from "@/app/Immersive";
import { Inspector } from "@/app/Inspector";
import { NodeHeader } from "@/app/NodeHeader";
import { RequirementTree } from "@/app/RequirementTree";
import { Sidebar, type DialogKind } from "@/app/Sidebar";
import { Switcher } from "@/app/Switcher";
import { TerminalStage } from "@/app/TerminalStage";
import { Toolbar } from "@/app/Toolbar";
import { NewProjectDialog, NewRequirementDialog, NewSessionDialog, RepoDialog } from "@/app/dialogs";
import { LifecycleDialogs } from "@/app/lifecycle";
import { terminals } from "@/terminal/term";
import { Home } from "@/app/pages/Home";
import { Overview } from "@/app/pages/Overview";
import { useView } from "@/app/useView";
import { LIMITS, getLayout, useLayout } from "@/state/layout";
import { addChord, addPlain, isCommand } from "@/state/shortcuts";
import { repoOf } from "@/lib/api";
import { logout, markSeen, start, useConnected, useLoggedOut, useSelected } from "@/state/store";

function logoutNow(): void {
  void logout();
}

export default function App() {
  useEffect(() => start(), []);
  // Read apart (not the whole workbench at once): the page is drawn again only for what it shows.
  const connected = useConnected();
  const loggedOut = useLoggedOut();
  const hasState = useSelected((s) => !!s);
  const view = useView();
  const [layout, setLayout] = useLayout();
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const { project, requirement, node } = view;

  // Immersive work sets every panel aside, the toolbar and the session's bar too.
  const immersive = layout.immersive;
  const showSidebar = layout.sidebar && !immersive;
  // The inspector tells about the session on screen; it is opened from the "more" menu.
  const showInspector = layout.inspector && !!node && !immersive;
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
        // ⌘/Ctrl Shift Enter enters and leaves immersive work, from the terminal too.
        if (isCommand(e) && e.shiftKey && e.key === "Enter") {
          toggleImmersive();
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

  // What waits in other sessions, for the bell: read again at every change of the state, and the
  // same list as before when nothing of it changed.
  const activeId = node?.id ?? null;
  const waiting = useSelected(
    (s) => waitingIn(s?.nodes ?? [], activeId),
    [activeId],
    (a, b) => a === b || (a.length === b.length && a.every((x, i) => x.node === b[i]!.node && x.kind === b[i]!.kind && x.text === b[i]!.text)),
  );
  // What the session's bar says of its repository: the same as before while it did not change.
  const repo = useSelected((s) => (node ? repoOf(s, node.repoId) : null), [node]);
  // The sessions there are, as one word that changes when one comes or goes.
  const live = useSelected((s) => s?.nodes.map((n) => n.id).join(" ") ?? "");

  // A session that left the workbench (its requirement or its project was deleted)
  // has no terminal left to show: what is kept of it is dropped, and nothing is asked of it again.
  useEffect(() => {
    if (live) terminals.forgetMissing(new Set(live.split(" ")));
  }, [live]);

  const newSession = useCallback(() => setDialog("session"), []);
  const handoff = useCallback((id: string) => setDialog({ kind: "handoff", id }), []);
  const openSwitcher = useCallback(() => setSwitcher(true), []);

  const closeDialog = () => setDialog(null);
  const repoForm = dialog && typeof dialog === "object" && dialog.kind === "repo" ? dialog : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-window text-foreground">
      {immersive ? <ImmersiveBar waiting={waiting} /> : <Toolbar view={view} layout={layout} setLayout={setLayout} waiting={waiting} onSwitch={openSwitcher} onLogout={logoutNow} />}

      <div className="relative flex min-h-0 flex-1">
        {/* Over the panels, not between them: a connection that comes and goes must not move the
            whole page each time. */}
        {hasState && !connected && !loggedOut ? (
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
            {inTree ? <RequirementTree view={view} onNewSession={newSession} onDialog={setDialog} /> : null}

            {/* The session on screen, or the project's pages. It only lies under the tree: the
                terminal's host element stays in the page for as long as the page lives. */}
            <section className={cn("absolute inset-0 flex-col", inTree ? "hidden" : "flex")} aria-label={node?.name ?? requirement?.title ?? project?.name ?? "项目"}>
              {node && !immersive ? <NodeHeader node={node} repo={repo} onHandoff={handoff} /> : null}
              <div className="relative min-h-0 flex-1 bg-terminal">
                <TerminalStage node={requirement ? node : null} />
                {hasState && !requirement ? view.project ? <Overview view={view} onDialog={setDialog} /> : <Home onNewProject={() => setDialog("project")} onDialog={setDialog} /> : null}
                {!hasState && !loggedOut ? (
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
      <NewSessionDialog requirement={requirement} open={dialog === "session"} onOpenChange={(open) => !open && closeDialog()} />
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

      {loggedOut ? <EnterPage onEntered={() => undefined} /> : null}
    </div>
  );
}

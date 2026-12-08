// The page: a toolbar, the sidebar, the sessions of the requirement, their terminals with tabs,
// and an inspector. Every panel can be closed; focus mode closes them all. The terminals outlive
// every change around them.
import { useEffect, useRef, useState } from "react";
import { Toaster } from "@/components/ui/sonner";
import { SplitHandle } from "@/components/SplitHandle";
import { Attention, waitingIn } from "@/app/Attention";
import { EnterPage } from "@/app/EnterPage";
import { Inspector } from "@/app/Inspector";
import { RequirementTree } from "@/app/RequirementTree";
import { SessionTabs } from "@/app/SessionTabs";
import { Sidebar, type DialogKind } from "@/app/Sidebar";
import { Switcher } from "@/app/Switcher";
import { TerminalStage } from "@/app/TerminalStage";
import { Toolbar } from "@/app/Toolbar";
import { NewFeatureDialog, NewProjectDialog, NewRequirementDialog, RepoDialog } from "@/app/dialogs";
import { Home } from "@/app/pages/Home";
import { NoSession } from "@/app/pages/NoSession";
import { Overview } from "@/app/pages/Overview";
import { openSession, useView } from "@/app/useView";
import { LIMITS, getLayout, useLayout } from "@/state/layout";
import { navigate } from "@/state/route";
import { addChord, addPlain, isCommand } from "@/state/shortcuts";
import { logout, markSeen, start, useWorkbench } from "@/state/store";
import { getTabs, useTabs } from "@/state/tabs";

export default function App() {
  useEffect(() => start(), []);
  const wb = useWorkbench();
  const view = useView();
  const [layout, setLayout] = useLayout();
  const [dialog, setDialog] = useState<DialogKind | null>(null);
  const [switcher, setSwitcher] = useState(false);
  const { project, requirement, node } = view;
  const tabs = useTabs(requirement?.id ?? null);
  const requirementId = requirement?.id ?? null;
  const requirementIdRef = useRef(requirementId);
  requirementIdRef.current = requirementId;

  const chrome = !layout.focus;
  const showSidebar = layout.sidebar && chrome;
  const showSessions = layout.sessions && !!requirement && chrome;
  const showInspector = layout.inspector && !!requirement && chrome;

  // Focus mode is about the terminal. Without a requirement on screen there is nothing to focus
  // on, and its panels would stay closed with no button to open them.
  useEffect(() => {
    if (!requirement && layout.focus) setLayout({ focus: false });
  }, [requirement, layout.focus, setLayout]);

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

  // Outside forms: panels, and the numbered tabs.
  useEffect(
    () =>
      addPlain((e) => {
        const key = e.key.toLowerCase();
        if (isCommand(e) && !e.shiftKey && key === "b") {
          setLayout({ sidebar: !getLayout().sidebar });
          return true;
        }
        if (isCommand(e) && !e.shiftKey && key === "i") {
          setLayout(getLayout().inspector ? { inspector: false } : { inspector: true, focus: false });
          return true;
        }
        if ((e.altKey || isCommand(e)) && !e.shiftKey && /^[1-9]$/.test(e.key)) {
          const id = getTabs(requirementIdRef.current)[Number(e.key) - 1];
          if (id) {
            openSession(id);
            return true;
          }
        }
        return false;
      }),
    [setLayout],
  );

  const waiting = waitingIn(wb.state?.nodes ?? [], node?.id ?? null);

  const closeDialog = () => setDialog(null);
  const showNode = (id: string | null) => navigate({ projectId: project?.id ?? null, requirementId, nodeId: id });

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
          {showSessions ? (
            <>
              <RequirementTree view={view} width={layout.sessionsWidth} onNewFeature={() => setDialog("feature")} />
              <SplitHandle side="left" width={layout.sessionsWidth} min={LIMITS.sessionsWidth[0]} max={LIMITS.sessionsWidth[1]} onChange={(w) => setLayout({ sessionsWidth: w })} label="调整会话列表宽度" />
            </>
          ) : null}

          <section className="relative flex min-w-0 flex-1 flex-col" aria-label={requirement?.title ?? project?.name ?? "项目"}>
            {requirement ? <SessionTabs state={wb.state} tabs={tabs} active={node} requirementId={requirement.id} onClosed={showNode} /> : null}
            <div className="relative min-h-0 flex-1 bg-terminal">
              <TerminalStage node={requirement ? node : null} />
              {wb.state && !requirement ? view.project ? <Overview view={view} onDialog={setDialog} /> : <Home onNewProject={() => setDialog("project")} /> : null}
              {wb.state && requirement && !node ? <NoSession onSwitch={() => setSwitcher(true)} /> : null}
              {!wb.state && !wb.loggedOut ? (
                <div className="absolute inset-0 z-10 flex items-center justify-center bg-window text-[13px] text-muted-foreground" role="status">
                  正在连接 Banyan…
                </div>
              ) : null}
            </div>
          </section>

          {showInspector ? (
            <>
              <SplitHandle side="right" width={layout.inspectorWidth} min={LIMITS.inspectorWidth[0]} max={LIMITS.inspectorWidth[1]} onChange={(w) => setLayout({ inspectorWidth: w })} label="调整检查器宽度" />
              <Inspector view={view} width={layout.inspectorWidth} onRemoved={() => showNode(getTabs(requirement.id)[0] ?? null)} />
            </>
          ) : null}
        </main>
      </div>

      <NewProjectDialog open={dialog === "project"} onOpenChange={(open) => !open && closeDialog()} />
      <NewRequirementDialog projectId={project?.id ?? null} open={dialog === "requirement"} onOpenChange={(open) => !open && closeDialog()} />
      <NewFeatureDialog requirement={requirement} open={dialog === "feature"} onOpenChange={(open) => !open && closeDialog()} />
      <RepoDialog
        projectId={project?.id ?? null}
        repo={dialog && typeof dialog === "object" ? dialog.repo : null}
        open={!!dialog && typeof dialog === "object"}
        onOpenChange={(open) => !open && closeDialog()}
      />
      <Switcher open={switcher} onOpenChange={setSwitcher} />
      <Toaster theme="dark" position="bottom-right" closeButton />

      {wb.loggedOut ? <EnterPage onEntered={() => undefined} /> : null}
    </div>
  );
}

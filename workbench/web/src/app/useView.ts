// What the page is looking at, derived from the address bar and the workbench's state, and
// kept pointing at something that exists.
import { useEffect } from "react";
import { nodeById, type NodeInfo, type Project, type Requirement } from "@/lib/api";
import { getRoute, navigate, savedRoute, useRoute } from "@/state/route";
import { getWorkbench, useWorkbench } from "@/state/store";
import { openTab, pruneTabs, useTabs } from "@/state/tabs";
import { terminals } from "@/terminal/term";

export interface View {
  project: Project | null;
  requirement: Requirement | null;
  /** The session on screen, if any. */
  node: NodeInfo | null;
  /** The requirement's entry session, under which the repository sessions hang. */
  entry: NodeInfo | null;
}

/** Whether the next session shown should receive the keyboard focus. */
let focusNext = false;

export function useView(): View {
  const wb = useWorkbench();
  const route = useRoute();
  const state = wb.state;
  const project = state?.projects.find((p) => p.id === route.projectId) ?? null;
  const requirement = project ? (state?.requirements.find((r) => r.id === route.requirementId && r.projectId === project.id) ?? null) : null;
  const node = requirement ? (nodeById(state, route.nodeId) ?? null) : null;
  const entry = requirement ? (state?.nodes.find((n) => n.kind === "project" && n.requirementId === requirement.id) ?? null) : null;
  const tabs = useTabs(requirement?.id ?? null);

  // A place in the address bar that no longer exists (another instance, a removed feature) falls
  // back to the nearest one that does.
  useEffect(() => {
    if (!state || wb.loggedOut || !route.projectId) return;
    if (!project) return navigate({ projectId: null, requirementId: null, nodeId: null }, true);
    if (route.requirementId && !requirement) return navigate({ projectId: project.id, requirementId: null, nodeId: null }, true);
    if (requirement && route.nodeId && !node) {
      const next = tabs.find((id) => !!nodeById(state, id)) ?? entry?.id ?? null;
      navigate({ projectId: project.id, requirementId: requirement.id, nodeId: next }, true);
    }
  }, [state, route, project, requirement, node, entry, tabs, wb.loggedOut]);

  // A session on screen is open as a tab.
  useEffect(() => {
    if (requirement && node) openTab(requirement.id, node.id);
  }, [requirement, node]);

  // Tabs of sessions that are gone are forgotten.
  useEffect(() => {
    if (state) pruneTabs((id) => state.nodes.some((n) => n.id === id));
  }, [state]);

  // A page opened without a place in the address bar returns to where the person last was.
  // A page opened at the top level (`#/`) stays there.
  useEffect(() => {
    if (restored || !state || wb.loggedOut || location.hash !== "") return;
    restored = true;
    const saved = savedRoute();
    if (saved) navigate(saved, true);
  }, [state, wb.loggedOut]);

  return { project, requirement, node, entry };
}

let restored = false;

/** Shows a session, as a tab of its requirement, and gives it the keyboard. */
export function openSession(id: string, focus = true): void {
  const state = getWorkbench().state;
  const n = nodeById(state, id);
  if (!n) return;
  // Choosing the session already on screen just gives it the keyboard.
  if (getRoute().nodeId === id) {
    if (focus) terminals.focus();
    return;
  }
  const requirement = state?.requirements.find((r) => r.id === n.requirementId);
  focusNext = focus;
  navigate({ projectId: requirement?.projectId ?? null, requirementId: n.requirementId, nodeId: id });
}

/** Hands out, once, whether the session about to be shown should take the keyboard focus. */
export function takeFocus(): boolean {
  const value = focusNext;
  focusNext = false;
  return value;
}

export function refitTerminals(): void {
  terminals.refitActive();
}

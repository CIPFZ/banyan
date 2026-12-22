// What the page is looking at, derived from the address bar and the workbench's state, and
// kept pointing at something that exists. A requirement shows its tree; a session on screen is
// the one the person chose in the tree, and only while they are in it.
import { useEffect, useMemo } from "react";
import { nodeById, type NodeInfo, type Project, type Requirement } from "@/lib/api";
import { getRoute, navigate, savedRoute, useRoute } from "@/state/route";
import { getWorkbench, useLoggedOut, useSelected, useStateValue } from "@/state/store";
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
  const state = useStateValue();
  const loggedOut = useLoggedOut();
  const route = useRoute();
  // Each is the same object as before while the workbench's state has the same thing for it, so
  // that the page is not drawn again for a change in some other session.
  const project = useSelected((s) => s?.projects.find((p) => p.id === route.projectId) ?? null, [route.projectId]);
  const requirement = useSelected((s) => (project ? (s?.requirements.find((r) => r.id === route.requirementId && r.projectId === project.id) ?? null) : null), [project, route.requirementId]);
  const node = useSelected((s) => (requirement ? (nodeById(s, route.nodeId) ?? null) : null), [requirement, route.nodeId]);
  const entry = useSelected((s) => (requirement ? (s?.nodes.find((n) => n.kind === "project" && n.requirementId === requirement.id) ?? null) : null), [requirement]);

  // A place in the address bar that no longer exists (another instance, a deleted requirement) falls
  // back to the nearest one that does.
  useEffect(() => {
    if (!state || loggedOut || !route.projectId) return;
    if (!project) return navigate({ projectId: null, requirementId: null, nodeId: null }, true);
    if (route.requirementId && !requirement) return navigate({ projectId: project.id, requirementId: null, nodeId: null }, true);
    if (requirement && route.nodeId && !node) navigate({ projectId: project.id, requirementId: requirement.id, nodeId: null }, true);
  }, [state, route, project, requirement, node, loggedOut]);

  // A page opened without a place in the address bar returns to where the person last was.
  // A page opened at the top level (`#/`) stays there.
  useEffect(() => {
    if (restored || !state || loggedOut || location.hash !== "") return;
    restored = true;
    const saved = savedRoute();
    if (saved) navigate(saved, true);
  }, [state, loggedOut]);

  return useMemo(() => ({ project, requirement, node, entry }), [project, requirement, node, entry]);
}

let restored = false;

/** Enters a session: its terminal takes the place of the tree until the person goes back. */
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

/** Leaves the session on screen and returns to the tree of its requirement. */
export function backToTree(): void {
  const route = getRoute();
  if (!route.requirementId) return;
  navigate({ projectId: route.projectId, requirementId: route.requirementId, nodeId: null });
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

import { compareKeys, isLimitStopped, shownState } from "../cuts";
import { type CombState, type CombThread } from "../types";
import type { FleetMapScope, MapNode } from "./fleetMapTypes";

/** The states that wait on the user: a request, or a run that stopped. */
export function isUrgentState(state: CombState): boolean {
  return state === "needsYou" || state === "failed";
}

/** Requests first, then runs stopped by a usage limit, then other failed ones. */
function urgentRank(thread: CombThread): number {
  if (shownState(thread) === "needsYou") return 0;
  return isLimitStopped(thread) ? 1 : 2;
}

/** The matching threads that wait on the user, in the order Pulse lists them. */
export function orderedUrgentNodes(nodes: readonly MapNode[]): readonly MapNode[] {
  return nodes
    .flatMap((node) => {
      const { kind, context, thread } = node;
      return kind === "thread" && !context && thread !== null && isUrgentState(shownState(thread))
        ? [{ node, thread, rank: urgentRank(thread) }]
        : [];
    })
    .toSorted(
      (a, b) =>
        a.rank - b.rank ||
        b.thread.activityAt - a.thread.activityAt ||
        compareKeys(a.thread, b.thread),
    )
    .map(({ node }) => node);
}

/** The one after the selected node, around to the first again. A lone one follows itself. */
export function nextUrgentNode(
  urgentNodes: readonly MapNode[],
  selectedId: string | null,
): MapNode | null {
  // Not found is -1, which leads to the first one.
  const index = urgentNodes.findIndex(({ id }) => id === selectedId);
  return urgentNodes[(index + 1) % urgentNodes.length] ?? null;
}

/** The narrowest scope, no narrower than the current one, that shows a thread in this state. */
export function widenScopeForState(current: FleetMapScope, state: CombState): FleetMapScope {
  if (current === "urgent" && isUrgentState(state)) return "urgent";
  if (current === "history") return current;
  return current !== "all" && (isUrgentState(state) || state === "working") ? "live" : "all";
}

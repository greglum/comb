/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { Button } from "../../components/ui/button";
import { isLimitStopped, shownState } from "../cuts";
import type { CombThread } from "../types";
import type { NeighborEntry } from "./fleetMapGraph";
import type { FleetMapWorkflow, MapNode } from "./fleetMapTypes";

const ACTION_ROW = "flex min-w-0 flex-wrap items-center gap-1";

/** Settling a thread stopped on a usage limit would cancel its auto-resume, so it needs the full view. */
export function canSettleThread(
  thread: CombThread,
  workflow?: FleetMapWorkflow | undefined,
): boolean {
  const state = shownState(thread);
  return (
    workflow?.onSettle !== undefined &&
    state !== "failed" &&
    state !== "settled" &&
    !isLimitStopped(thread)
  );
}

/** How a neighbor relates to the picked thread. Null for the hub a thread belongs to. */
export function neighborRoleLabel({ node, edge, direction }: NeighborEntry): string | null {
  if (direction === "parent") return node.kind === "thread" ? "Parent" : null;
  if (direction !== "child") return null;
  if (edge.kind === "delegation") return "Subagent";
  return edge.kind === "lineage" ? "Child" : null;
}

/** The secondary actions of a picked thread, beside the button that opens it. */
export function FleetMapThreadActions({
  thread,
  workflow,
}: {
  readonly thread: CombThread;
  readonly workflow?: FleetMapWorkflow | undefined;
}) {
  const settles = canSettleThread(thread, workflow);
  const onToggleSnoozed = shownState(thread) === "settled" ? undefined : workflow?.onToggleSnoozed;
  if (!settles && onToggleSnoozed === undefined) return null;
  return (
    <div role="group" aria-label="Thread actions" className={ACTION_ROW}>
      {settles ? (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            if (canSettleThread(thread, workflow)) workflow?.onSettle?.(thread);
          }}
        >
          Settle
        </Button>
      ) : null}
      {onToggleSnoozed === undefined ? null : (
        <Button size="xs" variant="ghost-muted" onClick={() => onToggleSnoozed(thread)}>
          {thread.state === "snoozed" ? "Wake" : "Snooze"}
        </Button>
      )}
    </div>
  );
}

/** What the queue can do with this hub. A provider is no queue filter and starts no thread. */
function queueFilterOf({ kind, key }: MapNode, workflow: FleetMapWorkflow | undefined) {
  if (kind !== "account" && kind !== "project") return null;
  const onFilter = kind === "account" ? workflow?.onFilterAccount : workflow?.onFilterProject;
  if (onFilter === undefined) return null;
  const active = kind === "account" ? workflow?.activeAccounts : workflow?.activeProjects;
  return { active: active?.length === 1 && active[0] === key, toggle: () => onFilter(key) };
}

/** Map and queue actions for the picked provider, account or project. */
export function FleetMapHubActions({
  node,
  filtered,
  workflow,
  onToggleFilter,
}: {
  readonly node: MapNode;
  /** The map already shows only this hub, so the button clears that. */
  readonly filtered: boolean;
  readonly workflow?: FleetMapWorkflow | undefined;
  readonly onToggleFilter: () => void;
}) {
  const { kind, key } = node;
  const queueFilter = queueFilterOf(node, workflow);
  const onNewThread = kind === "account" || kind === "project" ? workflow?.onNewThread : undefined;
  return (
    <div role="group" aria-label="Hub actions" className={ACTION_ROW}>
      {onNewThread === undefined ? null : (
        <Button
          size="xs"
          variant="secondary"
          onClick={(event) =>
            onNewThread(
              kind === "account"
                ? { kind: "explicit-account", accountKey: key }
                : { kind: "explicit-project", projectKey: key, manualEnvironment: true },
              event.currentTarget,
            )
          }
        >
          New thread
        </Button>
      )}
      {queueFilter === null ? null : (
        <Button size="xs" variant="ghost" onClick={queueFilter.toggle}>
          {queueFilter.active ? "Clear queue filter" : "Filter queue"}
        </Button>
      )}
      <Button size="xs" variant="ghost" onClick={onToggleFilter}>
        {filtered ? "Clear map filter" : "Isolate on map"}
      </Button>
    </div>
  );
}

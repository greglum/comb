import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type {
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

/** Totals for the whole thread. Needs complete `runs` and `attempts` slices. */
export function runMetrics({
  runs: unsorted,
  attempts,
}: Pick<OrchestrationV2ThreadProjection, "runs" | "attempts">) {
  const runs = unsorted.toSorted((a, b) => a.ordinal - b.ordinal);
  // A run cancelled in the queue never reached its model, so it is not a switch.
  const started = runs.filter((run) => run.startedAt !== null);
  // Not `workStartedAt`: a woken run inherits that from the run before it, which would count twice.
  const durations = started.flatMap((run) =>
    run.completedAt === null || run.startedAt === null
      ? []
      : [
          Math.max(
            0,
            DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.startedAt),
          ),
        ],
  );
  const changes: OrchestrationV2Run[] = [];
  let modelSwitches = 0;
  let accountSwitches = 0;
  let previous: OrchestrationV2Run | undefined;
  for (const run of started) {
    const model =
      previous !== undefined && run.modelSelection.model !== previous.modelSelection.model;
    const account =
      previous !== undefined && run.providerInstanceId !== previous.providerInstanceId;
    if (model) modelSwitches++;
    if (account) accountSwitches++;
    if (previous === undefined || model || account) changes.push(run);
    previous = run;
  }
  return {
    runs: runs.length,
    started: started.length,
    finished: durations.length,
    totalMs: durations.reduce((sum, ms) => sum + ms, 0),
    longestMs: durations.reduce((max, ms) => Math.max(max, ms), 0),
    retries: attempts.filter((attempt) => attempt.reason === "retry").length,
    recoveries: attempts.filter((attempt) => attempt.reason === "provider_recovery").length,
    continuations: runs.filter(
      (run) =>
        run.manualContinuationOfRunId !== undefined ||
        run.restartContinuationOfRunId !== undefined ||
        run.usageLimitContinuationOfRunId !== undefined,
    ).length,
    modelSwitches,
    accountSwitches,
    changes,
  };
}

/**
 * The last usage the active provider conversation reported, or null when it reported none. Pass
 * recent turn items when loaded: usage older than a compaction describes context it discarded.
 */
export function contextFullness(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "attempts" | "providerThreads" | "providerTurns"
  >,
  recentItems: OrchestrationV2ThreadProjection["turnItems"] = [],
) {
  const activeId = projection.thread.activeProviderThreadId;
  const active = projection.providerThreads.find((thread) => thread.id === activeId);
  const turns = keptProviderTurns(projection).filter(
    (turn) => activeId === null || turn.providerThreadId === activeId,
  );
  const rewound = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  return deriveLatestContextWindowSnapshot(
    recentItems
      .filter((item) => item.runId === null || !rewound.has(item.runId))
      .map((item) => ({ item })),
    latestProviderTurnTokenUsage(turns),
    active,
  );
}

/** Completed compactions among the items given. The server only returns a recent window of them. */
export function completedCompactions(
  items: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["turnItems"][number], "id" | "type" | "status">
  >,
) {
  return new Set(
    items.flatMap((item) =>
      item.type === "compaction" && item.status === "completed" ? [item.id] : [],
    ),
  ).size;
}

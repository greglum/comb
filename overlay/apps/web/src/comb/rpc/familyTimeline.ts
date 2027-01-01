import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { request } from "@t3tools/client-runtime/rpc";
import { createEnvironmentQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  ORCHESTRATION_V2_WS_METHODS as methods,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { connectionAtomRuntime } from "../../connection/runtime";
import { historyRefreshAtom } from "./history";

/** Run requests in flight at once, over every environment. */
const CONCURRENCY = 4;
const slots = Semaphore.makeUnsafe(CONCURRENCY);

// Only what the timeline draws, so a long family does not keep whole runs in memory.
const recordedRun = (run: OrchestrationV2Run, checkedAt: number) => ({
  id: run.id,
  ordinal: run.ordinal,
  accountId: run.providerInstanceId,
  model: run.modelSelection.model,
  status: run.status,
  requestedAt: run.requestedAt.epochMilliseconds,
  // Not `workStartedAt`: a woken run inherits that from the run before it.
  startedAt: run.startedAt?.epochMilliseconds ?? null,
  completedAt: run.completedAt?.epochMilliseconds ?? null,
  contextHandoff: run.contextHandoffId !== null,
  freshContext: run.freshContext === true,
  restartOf: run.restartContinuationOfRunId ?? null,
  resumeOf: run.manualContinuationOfRunId ?? null,
  limitOf: run.usageLimitContinuationOfRunId ?? null,
  checkedAt,
});
export type RecordedRun = ReturnType<typeof recordedRun>;

export const familyRunsQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "comb:family:runs",
  idleTtlMs: 0,
  staleTimeMs: 0,
  refreshTrigger: () => historyRefreshAtom,
  execute: Effect.fn("Comb.familyRuns")(function* (threadId: ScopedThreadRef["threadId"]) {
    const { runs } = yield* request(methods.getThreadProjection, {
      threadId,
      fields: ["runs"],
    }).pipe(Effect.timeout("20 seconds"), slots.withPermits(1));
    const checkedAt = yield* Clock.currentTimeMillis;
    return runs.map((run) => recordedRun(run, checkedAt));
  }),
});

const resultsAtom = Atom.family((refs: string) => {
  const queries = (JSON.parse(refs) as readonly ScopedThreadRef[]).map(
    ({ environmentId, threadId }) => familyRunsQuery({ environmentId, input: threadId }),
  );
  return Atom.make((get) =>
    queries.map((query): readonly RecordedRun[] | "loading" | "failed" => {
      const result = get(query);
      if (AsyncResult.isSuccess(result)) return result.value;
      return AsyncResult.isInitial(result) || result.waiting ? "loading" : "failed";
    }),
  );
});

/** One result for each ref, in the same order. */
export const familyRunsAtom = (refs: readonly ScopedThreadRef[]) =>
  resultsAtom(
    JSON.stringify(refs.map(({ environmentId, threadId }) => ({ environmentId, threadId }))),
  );

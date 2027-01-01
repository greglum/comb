import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { completedCompactions, contextFullness, runMetrics } from "./runMetrics";

const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
const run = (ordinal: number, model: string, account: string, extra: object = {}) => ({
  id: `run-${ordinal}`,
  ordinal,
  providerInstanceId: account,
  modelSelection: { instanceId: account, model },
  requestedAt: at(0),
  startedAt: at(10),
  completedAt: at(20),
  ...extra,
});

it("counts switches between runs that started, and times only finished ones", () => {
  const metrics = runMetrics({
    runs: [
      run(4, "b", "two", { completedAt: null, restartContinuationOfRunId: "run-3" }),
      run(1, "a", "one"),
      run(2, "z", "nine", { startedAt: null }),
      run(3, "b", "one", {
        startedAt: at(30),
        completedAt: at(35),
        workStartedAt: at(10),
        manualContinuationOfRunId: "run-1",
      }),
    ],
    attempts: ["initial", "steering_restart", "retry", "provider_recovery"].map((reason) => ({
      reason,
    })),
  } as unknown as OrchestrationV2ThreadProjection);
  expect(metrics).toMatchObject({
    runs: 4,
    started: 3,
    finished: 2,
    totalMs: 15_000,
    longestMs: 10_000,
    retries: 1,
    recoveries: 1,
    continuations: 2,
    modelSwitches: 1,
    accountSwitches: 1,
  });
  expect(metrics.changes.map(({ id }) => id)).toEqual(["run-1", "run-3", "run-4"]);
});

it("counts each completed compaction once", () => {
  const items = [
    { id: "a", type: "compaction", status: "completed" },
    { id: "a", type: "compaction", status: "completed" },
    { id: "b", type: "compaction", status: "failed" },
    { id: "c", type: "error", status: "completed" },
  ] as unknown as OrchestrationV2ThreadProjection["turnItems"];
  expect(completedCompactions(items)).toBe(1);
});

it("drops usage reported before a later compaction", () => {
  const projection = {
    thread: { activeProviderThreadId: "active" },
    runs: [{ id: "run-1", status: "completed" }],
    attempts: [],
    providerThreads: [{ id: "active", contextUsage: null, updatedAt: at(0) }],
    providerTurns: [
      {
        providerThreadId: "active",
        runAttemptId: null,
        tokenUsage: { usedTokens: 90, maxTokens: 100, updatedAt: "1970-01-01T00:00:10.000Z" },
      },
      {
        providerThreadId: "previous",
        runAttemptId: null,
        tokenUsage: { usedTokens: 50, maxTokens: 100, updatedAt: "1970-01-01T00:00:15.000Z" },
      },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
  const compaction = {
    id: "a",
    type: "compaction",
    status: "completed",
    runId: "run-1",
    providerThreadId: "active",
    afterTokenCount: 20,
    completedAt: at(20),
  } as unknown as OrchestrationV2ThreadProjection["turnItems"][number];
  expect(contextFullness(projection)?.usedPercentage).toBe(90);
  expect(contextFullness(projection, [compaction])?.usedPercentage).toBe(20);
});

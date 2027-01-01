import { describe, expect, it } from "vite-plus/test";
import type { RecordedRun } from "../rpc/familyTimeline";
import type { CombThread } from "../types";
import { isOlder, runDuration, threadEvents, threadsToLoad } from "./familyTimelineModel";

const run = (ordinal: number, patch: object = {}) =>
  ({
    id: `r${ordinal}`,
    ordinal,
    accountId: "a",
    model: "m",
    status: "completed",
    requestedAt: 0,
    startedAt: 1_000,
    completedAt: 61_000,
    contextHandoff: false,
    freshContext: false,
    restartOf: null,
    resumeOf: null,
    limitOf: null,
    checkedAt: 9e9,
    ...patch,
  }) as RecordedRun;
const thread = (key: string, activityAt: number) => ({ key, activityAt }) as CombThread;

describe("family timeline", () => {
  it("finds account handoffs and continuations whatever order the runs arrive in", () => {
    const events = threadEvents(thread("t", 0), [
      run(3, { accountId: "b", restartOf: "gone" }),
      run(1),
      run(2, { accountId: "b", limitOf: "r1" }),
    ]);
    expect(events.map((e) => [e.run.ordinal, e.handedFrom, e.continuation])).toEqual([
      [3, null, "Continues an unavailable run after a restart"],
      [2, "a", "Continues run 1 after a usage limit"],
      [1, null, null],
    ]);
  });

  it("ignores a run that never started when finding handoffs", () => {
    const events = threadEvents(thread("t", 0), [
      run(1),
      run(2, { accountId: "b", status: "cancelled", startedAt: null }),
      run(3),
    ]);
    expect(events.map((e) => e.handedFrom)).toEqual([null, null, null]);
  });

  it("never invents a duration that was not recorded", () => {
    expect(runDuration(run(1), 0)).toBe("1m 0s");
    expect(runDuration(run(1, { completedAt: 7_201_000 }), 0)).toBe("2h");
    expect(runDuration(run(1, { completedAt: null }), 9e9)).toBe("Duration unavailable");
    expect(runDuration(run(1, { status: "cancelled", startedAt: null }), 9e9)).toBe(
      "Duration unavailable",
    );
    expect(runDuration(run(1, { status: "queued", startedAt: null }), 9e9)).toBe("Not started");
    expect(runDuration(run(1, { status: "running", completedAt: null }), 6_000)).toBe("5s so far");
    expect(
      runDuration(run(1, { status: "running", completedAt: null, checkedAt: 6_000 }), 9e9),
    ).toBe("5s so far");
  });

  it("bounds the threads to load and still includes the selected one", () => {
    const threads = [thread("old", 1), thread("new", 3), thread("mid", 2)];
    expect(threadsToLoad(threads, null, 2).map((t) => t.key)).toEqual(["new", "mid"]);
    expect(threadsToLoad(threads, "old", 2).map((t) => t.key)).toEqual(["new", "mid", "old"]);
    const older = ["new", "mid", "old", "gone"].filter((key) => isOlder(threads, key, 2));
    expect(older).toEqual(["old"]);
  });
});

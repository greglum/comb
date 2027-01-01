import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadShell } from "../../types";
import { KNOWN_CUTS, sliceComb } from "../cuts";
import type { CombState, CombThread } from "../types";
import {
  buildBulkSettleCohorts,
  defaultSelectedKeys,
  isSafeToBulkSettle,
  isShellSafeToBulkSettle,
  planBatchCursorRecovery,
  pruneFrozenCandidates,
  revalidateCandidateBeforeDispatch,
  SEVEN_DAYS_MS,
  snapshotCohortCandidates,
} from "./bulkSettle";
import { findRowKeyForThread, outlineRows } from "./rows";

const NOW = new Date(2026, 5, 15, 12).getTime();

function thread(key: string, patch: Partial<CombThread> = {}): CombThread {
  return {
    key,
    ref: { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make(key) },
    title: key,
    state: "quiet",
    project: { key: "app", label: "App" },
    repo: null,
    environment: { key: "laptop", label: "Laptop" },
    provider: { key: "codex", label: "Codex" },
    account: { key: "laptop:codex", label: "Codex" },
    model: { key: "model-a", label: "Model A" },
    group: null,
    branch: null,
    tags: [],
    parentKey: null,
    rootKey: key,
    runningSubagents: 0,
    pullRequests: 0,
    githubPrKeys: [],
    githubIssueKeys: [],
    pinned: false,
    unread: false,
    activityAt: NOW,
    askedAt: NOW,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

const prs = (open: number, merged: number) => ({
  prSummary: { open, draft: 0, merged, closed: 0, total: open + merged },
});
const DRAFT_ONLY: Partial<CombThread> = {
  prSummary: { open: 1, draft: 1, merged: 0, closed: 0, total: 1 },
};
const shell = (patch: Partial<ThreadShell> = {}) =>
  ({ settledOverride: null, activeOrderKey: null, ...patch }) as ThreadShell;
const byKey = (...threads: ReadonlyArray<CombThread>) =>
  new Map(threads.map((each) => [each.key, each]));
const keys = (items: ReadonlyArray<{ readonly key: string }>) => items.map(({ key }) => key);

describe("eligibility", () => {
  it.each<[string, Partial<CombThread>]>([
    ...(["needsYou", "failed", "working", "snoozed", "settled"] as const).map(
      (state: CombState): [string, Partial<CombThread>] => [state, { state }],
    ),
    ["unread", { state: "unread", unread: true }],
    ["quiet with news", { unread: true }],
    ["pinned", { pinned: true }],
    ["limit stopped without a reset time", { limitStopped: true }],
    ["limit stopped with a reset time", { limitResetAt: "2026-06-16T00:00:00.000Z" }],
    ["running subagents", { runningSubagents: 1 }],
    ["an open run", { workingSince: NOW }],
    ["a wake time", { snoozedUntil: NOW }],
    ["an open pull request", prs(1, 2)],
    ["a draft pull request", DRAFT_ONLY],
  ])("leaves out %s", (_, patch) => {
    expect(isSafeToBulkSettle(thread("a", patch))).toBe(false);
  });

  it("takes a quiet thread, also one that is held as just read", () => {
    expect(isSafeToBulkSettle(thread("a", prs(0, 1)))).toBe(true);
    expect(isSafeToBulkSettle(thread("a", { state: "unread" }))).toBe(true);
  });

  it("leaves out a missing, settled or manually placed shell, and one with a plan to answer", () => {
    expect(isShellSafeToBulkSettle(shell())).toBe(true);
    expect(isShellSafeToBulkSettle(null)).toBe(false);
    expect(isShellSafeToBulkSettle(shell({ settledOverride: "settled" }))).toBe(false);
    expect(isShellSafeToBulkSettle(shell({ activeOrderKey: "a0" }))).toBe(false);
    const planned = { interactionMode: "plan", hasActionableProposedPlan: true } as const;
    expect(isShellSafeToBulkSettle(shell(planned))).toBe(false);
  });
});

describe("cohorts", () => {
  it("counts each thread once, by cohort, with the runtime check applied", () => {
    const old = thread("old", { activityAt: NOW - SEVEN_DAYS_MS });
    const threads = [
      old,
      thread("almost", { activityAt: NOW - SEVEN_DAYS_MS + 1 }),
      thread("merged", prs(0, 1)),
      thread("part-merged", prs(1, 1)),
      old,
      thread("placed"),
    ];
    const cohorts = buildBulkSettleCohorts(threads, NOW, ({ key }) => key !== "placed");
    expect(keys(cohorts.quiet7d.threads)).toEqual(["old"]);
    expect(keys(cohorts.mergedPr.threads)).toEqual(["merged"]);
    expect(keys(cohorts.allEligible.threads)).toEqual(["old", "almost", "merged"]);
    expect(cohorts.allEligible.count).toBe(3);
  });

  it.each<[string, Partial<CombThread>]>([
    ["only a draft pull request", DRAFT_ONLY],
    ["a merged and a draft pull request", { prSummary: { ...prs(1, 1).prSummary, draft: 1 } }],
  ])("keeps a thread with %s out of every cohort", (_, patch) => {
    const old = thread("a", { activityAt: NOW - SEVEN_DAYS_MS, ...patch });
    const { quiet7d, mergedPr, allEligible } = buildBulkSettleCohorts([old], NOW);
    expect([quiet7d.count, mergedPr.count, allEligible.count]).toEqual([0, 0, 0]);
  });
});

describe("frozen candidates", () => {
  it("drops what changed and never adds", () => {
    const threads = ["same", "active", "unread", "gone", "placed"].map((key) => thread(key));
    const frozen = snapshotCohortCandidates([...threads, threads[0]!], null);
    expect(frozen).toHaveLength(5);
    const live = byKey(
      thread("same"),
      thread("active", { activityAt: NOW + 1 }),
      thread("unread", { unread: true }),
      thread("placed"),
      thread("new"),
    );
    expect(keys(pruneFrozenCandidates(frozen, live, ({ key }) => key !== "placed"))).toEqual([
      "same",
    ]);
  });

  it("leaves the open thread unpicked", () => {
    const frozen = snapshotCohortCandidates([thread("a"), thread("open")], "open");
    expect([...defaultSelectedKeys(frozen)]).toEqual(["a"]);
  });

  it("checks everything again before it settles", () => {
    const [candidate] = snapshotCohortCandidates([thread("a")], null);
    const good = {
      candidate: candidate!,
      liveThread: thread("a"),
      shell: shell(),
      connected: true,
      configLoaded: true,
      inScope: true,
    };
    expect(revalidateCandidateBeforeDispatch(good)).toBe(true);
    for (const change of [
      { liveThread: null },
      { liveThread: thread("a", { pinned: true }) },
      { liveThread: thread("a", { activityAt: NOW + 1 }) },
      { shell: null },
      { shell: shell({ activeOrderKey: "a0" }) },
      { connected: false },
      { configLoaded: false },
      { inScope: false },
    ]) {
      expect(revalidateCandidateBeforeDispatch({ ...good, ...change })).toBe(false);
    }
  });
});

describe("planBatchCursorRecovery", () => {
  const site = { project: { key: "site", label: "Site" } };
  const threads = [
    ...["a", "b", "c"].map((key, index) => thread(key, { activityAt: NOW - index })),
    ...["x", "y"].map((key, index) => thread(key, { ...site, activityAt: NOW - 10 - index })),
  ];
  const cut = {
    ...KNOWN_CUTS[0]!,
    groupBy: ["project"] as const,
    sort: "recent" as const,
    filters: [],
  };
  const slice = sliceComb({ threads, cut, state: null, query: "", now: NOW });
  const rows = outlineRows(slice, {
    expansion: { default: true, overrides: [] },
    narrowed: false,
    openThread: null,
  });
  const at = (key: string) => findRowKeyForThread(rows, key)!;
  const plan = (
    settled: ReadonlyArray<string>,
    open: string | null,
    cursor: string | null,
    now: { open?: string | null; cursor?: string | null } = {},
  ) =>
    planBatchCursorRecovery({
      rowsBefore: rows,
      settledKeys: new Set(settled),
      openThreadKeyBefore: open,
      cursorKeyBefore: cursor,
      currentOpenThreadKey: now.open === undefined ? open : now.open,
      currentCursorKey: now.cursor === undefined ? cursor : now.cursor,
    });

  it("opens the next thread that is left, then the previous one, then Home", () => {
    expect(rows.flatMap((row) => (row.kind === "thread" ? [row.thread.key] : []))).toEqual([
      "a",
      "b",
      "c",
      "x",
      "y",
    ]);
    expect(plan(["b", "c"], "b", at("b"))).toEqual({
      openThread: { key: "x" },
      cursor: { key: at("x") },
    });
    expect(plan(["x", "y"], "x", at("x")).openThread).toEqual({ key: "c" });
    expect(plan(["a", "b", "c", "x", "y"], "b", at("b"))).toEqual({
      openThread: { key: null },
      cursor: { key: null },
    });
  });

  it("moves on from the open thread's own place when the cursor is on another thread", () => {
    expect(plan(["b"], "b", at("x"))).toEqual({ openThread: { key: "c" }, cursor: null });
    expect(plan(["b", "x"], "b", at("x"))).toEqual({
      openThread: { key: "c" },
      cursor: { key: at("y") },
    });
    expect(plan(["x"], "b", at("x"))).toEqual({ openThread: null, cursor: { key: at("y") } });
  });

  it("leaves everything alone when nothing it stood on was settled", () => {
    expect(plan(["a"], "b", at("b"))).toEqual({ openThread: null, cursor: null });
    expect(plan(["a"], null, null)).toEqual({ openThread: null, cursor: null });
  });

  it("keeps a move the user made while the batch ran", () => {
    expect(plan(["b"], "b", at("b"), { open: "x" })).toEqual({ openThread: null, cursor: null });
    expect(plan(["b"], null, at("b"), { cursor: at("x") }).cursor).toBeNull();
    expect(plan(["b"], null, at("b")).cursor).toEqual({ key: at("c") });
  });

  it("leaves a heading only once its group is empty", () => {
    const heading = rows.find((row) => row.kind === "group")!.key;
    expect(plan(["a", "b"], null, heading).cursor).toBeNull();
    expect(plan(["a", "b", "c"], null, heading).cursor).toEqual({ key: at("x") });
  });
});

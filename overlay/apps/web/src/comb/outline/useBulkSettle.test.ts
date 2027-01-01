import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ThreadShell } from "../../types";
import type { CombThread } from "../types";
import type { CombActions } from "../useCombActions";
import { snapshotCohortCandidates } from "./bulkSettle";
import {
  createBulkSettleController,
  guardActionsWhileBatchBusy,
  runGuardedMarkAllRead,
  type ReadLive,
} from "./useBulkSettle";
import { createBulkSettleCommandAdapter } from "./useBulkSettleCommand";

const LAPTOP = EnvironmentId.make("laptop");

function thread(id: string): CombThread {
  const ref = { environmentId: LAPTOP, threadId: ThreadId.make(id) };
  const facet = { key: "one", label: "One" };
  return {
    key: scopedThreadKey(ref),
    ref,
    title: id,
    state: "quiet",
    project: facet,
    repo: null,
    environment: facet,
    provider: facet,
    account: facet,
    model: facet,
    group: null,
    branch: null,
    tags: [],
    parentKey: null,
    rootKey: scopedThreadKey(ref),
    runningSubagents: 0,
    pullRequests: 0,
    githubPrKeys: [],
    githubIssueKeys: [],
    pinned: false,
    unread: false,
    activityAt: 1,
    askedAt: 1,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
  };
}

/** The real adapter and the real undo claims over a small in-memory server. */
function setup(ids: ReadonlyArray<string>) {
  const threads = ids.map(thread);
  const live = new Map(threads.map((each) => [each.key, each]));
  const shells = new Map(
    ids.map((id) => [
      id,
      {
        settledOverride: null,
        activeOrderKey: null,
        pinnedAt: null,
        snoozedUntil: null,
        unsettledAt: `before-${id}`,
      } as ThreadShell,
    ]),
  );
  const env = {
    connected: true,
    configLoaded: true,
    /** Threads whose next command the server refuses. */
    refuse: new Set<string>(),
    settles: [] as string[],
    unsettles: [] as Array<readonly [string, string | null]>,
    running: 0,
    mostRunning: 0,
    /** Runs while a command is under way. */
    during: (_id: string) => {},
  };
  const answer = async (id: string, patch: Partial<ThreadShell>) => {
    env.running += 1;
    env.mostRunning = Math.max(env.mostRunning, env.running);
    await Promise.resolve();
    env.during(id);
    env.running -= 1;
    if (env.refuse.has(id)) return AsyncResult.failure(Cause.fail(new Error("Refused")));
    shells.set(id, { ...shells.get(id)!, ...patch });
    return AsyncResult.success(undefined);
  };
  const adapter = createBulkSettleCommandAdapter({
    readShell: ({ threadId }) => shells.get(threadId) ?? null,
    isConnected: () => env.connected,
    isConfigLoaded: () => env.configLoaded,
    sendSettle: ({ input: { threadId } }) => {
      env.settles.push(threadId);
      return answer(threadId, { settledOverride: "settled" });
    },
    sendUnsettle: ({ input: { threadId, restoreUnsettledAt } }) => {
      env.unsettles.push([threadId, restoreUnsettledAt]);
      return answer(threadId, { settledOverride: "active" });
    },
    markVisited: () => {},
    describeError: (error) => (error instanceof Error ? error.message : "Unknown"),
  });
  const readLive: ReadLive = () => ({ byKey: live, inScope: () => true });
  /** Threads an action outside the batch is running on. */
  const busy = new Set<string>();
  const context = { adapter, readLive, isThreadBusy: (key: string) => busy.has(key) };
  const controller = createBulkSettleController();
  return {
    env,
    live,
    shells,
    adapter,
    controller,
    busy,
    context,
    key: (id: string) => threads[ids.indexOf(id)]!.key,
    candidates: snapshotCohortCandidates(threads, null),
    settle: () => controller.settle(snapshotCohortCandidates(threads, null), context),
    receipts: () => controller.getState().receipts,
  };
}

const titles = (items: ReadonlyArray<{ readonly title: string }>) =>
  items.map((each) => each.title);

describe("settling a batch", () => {
  it("runs four at a time, holds its threads and refuses a second batch", async () => {
    const t = setup(["a", "b", "c", "d", "e", "f", "g", "h", "i"]);
    const first = t.settle();
    expect(t.controller.isBusy(t.key("i"))).toBe(true);
    expect(await t.settle()).toBeNull();
    expect((await first)?.settled).toHaveLength(9);
    expect(t.env.mostRunning).toBe(4);
    expect(t.env.settles).toHaveLength(9);
    expect(t.controller.getState().running).toBeNull();
    expect(t.controller.isBusy(t.key("i"))).toBe(false);
  });

  it("keeps going past a refused thread, and a retry adds to the same receipt", async () => {
    const t = setup(["a", "b", "c"]);
    t.env.refuse.add("b");
    const receipt = (await t.settle())!;
    expect(titles(receipt.settled)).toEqual(["a", "c"]);
    expect(receipt.failures).toMatchObject([{ title: "b", error: "Refused" }]);
    t.env.refuse.clear();
    await t.controller.retryFailedSettle(receipt.id, t.context);
    expect(t.receipts()).toHaveLength(1);
    expect(titles(t.receipts()[0]!.settled)).toEqual(["a", "c", "b"]);
    expect(t.receipts()[0]!.failures).toEqual([]);
  });

  it("releases its threads when the adapter throws", async () => {
    const t = setup(["a"]);
    const adapter = { ...t.adapter, settle: () => Promise.reject(new Error("Broken")) };
    const receipt = await t.controller.settle(t.candidates, { ...t.context, adapter });
    expect(receipt?.failures).toMatchObject([{ error: "Broken" }]);
    expect(t.controller.getState().running).toBeNull();
  });

  it("skips threads that changed since the review, also while it runs", async () => {
    const t = setup(["a", "b", "c", "d", "late", "placed", "settled"]);
    t.shells.set("placed", { ...t.shells.get("placed")!, activeOrderKey: "a0" });
    t.shells.set("settled", { ...t.shells.get("settled")!, settledOverride: "settled" });
    t.env.during = () => {
      t.live.set(t.key("late"), { ...thread("late"), activityAt: 2 });
    };
    const receipt = (await t.settle())!;
    expect(t.env.settles).toEqual(["a", "b", "c", "d"]);
    expect(receipt.skippedCount).toBe(3);
  });

  it("skips a thread another action is running on, also one that starts meanwhile", async () => {
    const t = setup(["a", "b", "c", "d", "e", "late"]);
    t.busy.add(t.key("b"));
    t.env.during = () => void t.busy.add(t.key("late"));
    const receipt = (await t.settle())!;
    expect(t.env.settles).toEqual(["a", "c", "d", "e"]);
    expect(receipt).toMatchObject({ skippedCount: 2, failures: [] });
  });

  it("keeps a busy thread for another retry", async () => {
    const t = setup(["a", "b"]);
    t.env.refuse.add("a").add("b");
    const { id } = (await t.settle())!;
    t.env.refuse.clear();
    t.env.settles.length = 0;
    t.busy.add(t.key("a"));
    await t.controller.retryFailedSettle(id, t.context);
    expect(t.env.settles).toEqual(["b"]);
    expect(t.receipts()[0]).toMatchObject({
      settled: [{ title: "b" }],
      skippedCount: 0,
      failures: [{ title: "a", error: "Another action is running on this thread" }],
    });
    t.busy.clear();
    await t.controller.retryFailedSettle(id, t.context);
    expect(t.env.settles).toEqual(["b", "a"]);
    expect(t.receipts()[0]!.failures).toEqual([]);
  });

  it.each(["connected", "configLoaded"] as const)("waits for a retry without %s", async (flag) => {
    const t = setup(["a"]);
    t.env[flag] = false;
    const { id } = (await t.settle())!;
    await t.controller.retryFailedSettle(id, t.context);
    expect(t.env.settles).toEqual([]);
    expect(t.receipts()[0]).toMatchObject({ skippedCount: 0, failures: [{ title: "a" }] });
    t.env[flag] = true;
    await t.controller.retryFailedSettle(id, t.context);
    expect(t.receipts()[0]).toMatchObject({ settled: [{ title: "a" }], failures: [] });
  });

  it("refuses a thread its undo could not fully restore", async () => {
    const t = setup(["a"]);
    t.shells.set("a", { ...t.shells.get("a")!, pinnedAt: "2026-06-15T00:00:00.000Z" });
    expect(await t.adapter.settle(thread("a").ref)).toMatchObject({ ok: false });
    expect(t.env.settles).toEqual([]);
  });
});

describe("undoing a batch", () => {
  it("restores each thread's earlier state and drops the receipt", async () => {
    const t = setup(["a", "b"]);
    const { id } = (await t.settle())!;
    await t.controller.undoReceipt(id, t.context);
    expect(t.env.unsettles).toEqual([
      ["a", "before-a"],
      ["b", "before-b"],
    ]);
    expect(t.receipts()).toEqual([]);
  });

  it("keeps a refused undo for another try", async () => {
    const t = setup(["a", "b"]);
    const { id } = (await t.settle())!;
    t.env.refuse.add("b");
    await t.controller.undoReceipt(id, t.context);
    expect(t.receipts()[0]).toMatchObject({
      undoing: false,
      settled: [{ title: "b" }],
      undoFailures: [{ title: "b", error: "Refused" }],
    });
    t.env.refuse.clear();
    await t.controller.undoReceipt(id, t.context);
    expect(t.shells.get("b")?.settledOverride).toBe("active");
    expect(t.receipts()).toEqual([]);
  });

  it("keeps the undo of a thread another action is running on", async () => {
    const t = setup(["a", "b"]);
    const { id } = (await t.settle())!;
    t.busy.add(t.key("a"));
    await t.controller.undoReceipt(id, t.context);
    expect(t.env.unsettles).toEqual([["b", "before-b"]]);
    expect(t.receipts()[0]).toMatchObject({
      undoing: false,
      settled: [{ title: "a" }],
      undoFailures: [{ title: "a", error: "Another action is running on this thread" }],
    });
    expect(t.receipts()[0]!.settled[0]!.claim.isCurrent()).toBe(true);
    t.busy.clear();
    await t.controller.undoReceipt(id, t.context);
    expect(t.shells.get("a")?.settledOverride).toBe("active");
    expect(t.receipts()).toEqual([]);
  });

  it("keeps failed settles once everything else is undone", async () => {
    const t = setup(["a", "b", "c"]);
    t.env.refuse.add("c");
    const { id } = (await t.settle())!;
    t.env.refuse.add("b");
    await t.controller.undoReceipt(id, t.context);
    expect(t.receipts()[0]).toMatchObject({
      settled: [{ title: "b" }],
      undoFailures: [{ title: "b" }],
      failures: [{ title: "c" }],
    });
    t.env.refuse.delete("b");
    await t.controller.undoReceipt(id, t.context);
    expect(t.receipts()).toMatchObject([
      { id, undoing: false, settled: [], undoFailures: [], failures: [{ title: "c" }] },
    ]);
    t.env.refuse.clear();
    await t.controller.retryFailedSettle(id, t.context);
    expect(t.receipts()).toMatchObject([{ id, settled: [{ title: "c" }], failures: [] }]);
    t.controller.dismissReceipt(id);
    expect(t.receipts()).toEqual([]);
  });

  it("leaves a thread the user acted on after a refused undo", async () => {
    const t = setup(["a"]);
    const { id } = (await t.settle())!;
    t.env.refuse.add("a");
    await t.controller.undoReceipt(id, t.context);
    t.env.refuse.clear();
    ThreadUndo.invalidate("settle", t.key("a"));
    await t.controller.undoReceipt(id, t.context);
    expect(t.env.unsettles).toHaveLength(1);
    expect(t.receipts()).toEqual([]);
  });

  it("does not offer a retry when the user acts while the undo is under way", async () => {
    const t = setup(["a"]);
    const { id } = (await t.settle())!;
    t.env.refuse.add("a");
    t.env.during = () => ThreadUndo.invalidate("settle", t.key("a"));
    await t.controller.undoReceipt(id, t.context);
    expect(t.receipts()).toEqual([]);
  });

  it("skips a thread that is no longer settled", async () => {
    const t = setup(["a"]);
    const { id } = (await t.settle())!;
    t.shells.set("a", { ...t.shells.get("a")!, settledOverride: null });
    await t.controller.undoReceipt(id, t.context);
    expect(t.env.unsettles).toEqual([]);
    expect(t.receipts()).toEqual([]);
  });

  it("waits for a machine that is away instead of queueing", async () => {
    const t = setup(["a"]);
    const { id } = (await t.settle())!;
    t.env.connected = false;
    await t.controller.undoReceipt(id, t.context);
    expect(t.env.unsettles).toEqual([]);
    expect(t.receipts()[0]?.settled[0]?.claim.isCurrent()).toBe(true);
  });

  it("keeps the receipts of earlier batches, each with its own undo", async () => {
    const t = setup(["a", "b"]);
    const [a, b] = t.candidates;
    const first = (await t.controller.settle([a!], t.context))!;
    const second = (await t.controller.settle([b!], t.context))!;
    expect(t.receipts().map(({ id }) => id)).toEqual([first.id, second.id]);
    await t.controller.undoReceipt(first.id, t.context);
    expect(t.receipts().map(({ id }) => id)).toEqual([second.id]);
    t.controller.dismissReceipt(second.id);
    expect(t.receipts()).toEqual([]);
    expect(second.settled[0]!.claim.isCurrent()).toBe(false);
  });

  it("guards direct pin, read, unread, and mark-all-read calls while a batch owns a thread", () => {
    const busyThread = { ...thread("a"), unread: true };
    const freeThread = { ...thread("b"), unread: true };
    const raw = {
      togglePinned: vi.fn(),
      markRead: vi.fn(),
      markUnread: vi.fn(),
      markAllRead: vi.fn(),
    } as unknown as CombActions;
    const isBusy = (key: string) => key === busyThread.key;
    const guarded = guardActionsWhileBatchBusy(raw, isBusy);

    guarded.togglePinned(busyThread);
    guarded.markRead(busyThread);
    guarded.markUnread(busyThread);
    expect(raw.togglePinned).not.toHaveBeenCalled();
    expect(raw.markRead).not.toHaveBeenCalled();
    expect(raw.markUnread).not.toHaveBeenCalled();

    guarded.togglePinned(freeThread);
    guarded.markRead(freeThread);
    guarded.markUnread(freeThread);
    expect(raw.togglePinned).toHaveBeenCalledExactlyOnceWith(freeThread);
    expect(raw.markRead).toHaveBeenCalledExactlyOnceWith(freeThread);
    expect(raw.markUnread).toHaveBeenCalledExactlyOnceWith(freeThread);

    const fallback = vi.fn();
    runGuardedMarkAllRead([busyThread, freeThread], isBusy, guarded, fallback);
    expect(fallback).not.toHaveBeenCalled();
    expect(raw.markAllRead).toHaveBeenCalledExactlyOnceWith([freeThread]);

    runGuardedMarkAllRead([freeThread], isBusy, guarded, fallback);
    expect(fallback).toHaveBeenCalledOnce();
  });
});

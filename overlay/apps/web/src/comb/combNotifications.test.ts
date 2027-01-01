import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { PendingSubagentRequest } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";

import { RELEASED_COMPLETION_GRACE_MS } from "../components/ThreadNotificationCoordinator.logic";
import {
  createCombNotificationObserver,
  createCombNotificationStore,
  isUnreadNotification,
  MAX_SEEN_NOTIFICATIONS,
  MAX_COMB_NOTIFICATIONS,
  COMB_NOTIFICATIONS_STORAGE_KEY,
  type CombNotificationEvent,
} from "./combNotifications";

const LAPTOP = EnvironmentId.make("laptop");
const NOW = Date.parse("2026-04-10T12:00:00.000Z");
const ASKED = NOW - 60_000;
const at = (ms: number) => DateTime.makeUnsafe(ms);

type Shell = OrchestrationV2ThreadShell;

const thread = (patch: Partial<Shell> = {}): Shell => {
  const id = patch.id ?? ThreadId.make("a");
  const shell: Partial<Shell> = {
    id,
    title: "Fix the build",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    latestRunId: RunId.make("run-1"),
    activeRunId: null,
    status: "running",
    pendingRuntimeRequest: null,
    createdAt: at(ASKED),
    updatedAt: at(ASKED),
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    latestUserMessageAt: null,
    lastVisitedAt: at(ASKED - 60_000),
    ...patch,
  };
  return shell as Shell;
};

const asks = (requestId: string, kind: "command" | "user_input" = "command", ms = ASKED) =>
  ({
    pendingRuntimeRequest: { id: RuntimeRequestId.make(requestId), kind, createdAt: at(ms) },
  }) satisfies Partial<Shell>;
const ended = (status: "completed" | "failed", run = "run-1", ms = ASKED) =>
  ({
    status,
    latestRunId: RunId.make(run),
    latestRunCompletedAt: at(ms),
  }) satisfies Partial<Shell>;

const childOf = (parent: string, id: string, patch: Partial<Shell>) =>
  thread({
    id: ThreadId.make(id),
    lineage: {
      parentThreadId: ThreadId.make(parent),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make(parent),
    },
    ...patch,
  });

function setup(saved = new Map<string, string>()) {
  const settings = { onlyWhenNeeded: false, now: NOW };
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  };
  /** A page load: a new store and observer over the same browser storage. */
  const load = () => {
    const store = createCombNotificationStore({
      getStorage: () => storage,
      now: () => settings.now,
    });
    const observer = createCombNotificationObserver({
      environmentId: LAPTOP,
      store,
      now: () => settings.now,
      notifyOnCompletion: () => !settings.onlyWhenNeeded,
      isHidden: (threadId) => threadId === "hidden",
      projectName: () => "t3code",
    });
    const show = (
      threads: ReadonlyArray<Shell>,
      subagentRequests: Readonly<Record<string, PendingSubagentRequest>> = {},
      delegated: ReadonlyArray<string> = [],
    ) =>
      observer.observe({
        threads,
        subagentRequests: new Map(
          Object.entries(subagentRequests).map(([id, kind]) => [ThreadId.make(id), kind]),
        ),
        delegatedUnderParent: new Set(
          delegated.map((id) => threadKey({ environmentId: LAPTOP, threadId: ThreadId.make(id) })),
        ),
      });
    const kinds = () => store.getItems().map(({ kind }) => kind);
    return { store, observer, show, kinds };
  };
  return { load, settings, saved, storage };
}

const event = (index: number): CombNotificationEvent => ({
  id: `laptop:a:failed:run-${index}:failed`,
  kind: "failed",
  environmentId: LAPTOP,
  threadId: ThreadId.make("a"),
  threadKey: "laptop:a",
  projectName: "t3code",
  reason: null,
  occurredAt: ASKED + index,
});

describe("notification observer", () => {
  it("records an arriving approval once, through reloads, reconnects and queued messages", () => {
    const { load } = setup();
    const page = load();
    page.show([thread()]);
    expect(page.store.getItems()).toEqual([]);
    const waiting = thread(asks("req-1"));
    page.show([waiting]);
    const recorded = page.store.getItems();
    expect(recorded).toEqual([
      {
        id: "laptop:a:approval:req-1",
        kind: "approval",
        environmentId: "laptop",
        threadId: "a",
        threadKey: "laptop:a",
        projectName: "t3code",
        reason: "Wants to run a command",
        occurredAt: ASKED,
        readAt: null,
        dismissedAt: null,
      },
    ]);
    expect(page.store.getUnreadCount()).toBe(1);

    page.show([waiting]);
    page.observer.pause();
    page.show([waiting]);
    page.show([thread({ ...asks("req-1"), latestRunId: RunId.make("queued") })]);
    expect(page.store.getItems()).toBe(recorded);

    const reloaded = load();
    reloaded.show([waiting]);
    expect(reloaded.store.getItems()).toEqual(recorded);
  });

  it.each(["markRead", "dismiss"] as const)("keeps an item in history after %s", (action) => {
    const { load } = setup();
    const page = load();
    page.show([thread(asks("req-1"))]);
    page.store[action]("laptop:a:approval:req-1");
    const reloaded = load();
    for (const { observer, show, store } of [page, reloaded]) {
      observer.pause();
      show([thread(asks("req-1"))]);
      expect(store.getItems().map(isUnreadNotification)).toEqual([false]);
      expect(store.getUnreadCount()).toBe(0);
    }
  });

  it("does not bring requests back after the history is cleared", () => {
    const { load } = setup();
    const page = load();
    page.show([thread(asks("req-1"))]);
    page.store.clearHistory();
    page.observer.pause();
    page.show([thread(asks("req-1"))]);
    const reloaded = load();
    reloaded.show([thread(asks("req-1"))]);
    expect([page.kinds(), reloaded.kinds()]).toEqual([[], []]);
  });

  it.each(["arriving", "seeded", "seen by another tab"])(
    "does not bring an undated request back once its id is forgotten: %s",
    (how) => {
      const { load, saved, settings } = setup();
      const waiting = (updatedAt: number) => thread({ updatedAt: at(updatedAt) });
      const page = load();
      const other = load();
      other.show([thread()]);
      other.observer.pause();
      if (how !== "seeded") page.show([thread()]);
      page.show([waiting(NOW)], { a: "approval" });
      expect(page.kinds()).toEqual(["approval"]);
      const [{ id } = { id: "" }] = page.store.getItems();
      page.store.clearHistory();
      const newer = Array.from({ length: 405 }, (_, index) => event(NOW - ASKED + index + 1));
      page.store.recordEvents(newer);
      page.store.clearHistory();
      expect(saved.get(COMB_NOTIFICATIONS_STORAGE_KEY)).not.toContain(id);

      settings.now = NOW + 3_600_000;
      const later = how === "seen by another tab" ? other : load();
      later.show([waiting(settings.now)], { a: "approval" });
      expect(later.kinds()).toEqual([]);
    },
  );

  it("tells consecutive requests on one thread apart, a subagent's included", () => {
    const { load } = setup();
    const page = load();
    page.show([thread()]);
    page.show([thread(asks("req-1"))]);
    page.show([thread(asks("req-2", "user_input", ASKED + 1))]);
    const parent = thread();
    page.show([parent, childOf("a", "child", asks("req-3", "command", ASKED + 2))], {
      a: "approval",
    });
    page.show([parent, childOf("a", "child", asks("req-4", "command", ASKED + 3))], {
      a: "approval",
    });
    expect(page.store.getItems().map(({ id }) => id)).toEqual([
      "laptop:a:approval:req-4",
      "laptop:a:approval:req-3",
      "laptop:a:question:req-2",
      "laptop:a:approval:req-1",
    ]);
  });

  it("does not repeat a request without an id when a queued message arrives", () => {
    const page = setup().load();
    page.show([thread()]);
    page.show([thread()], { a: "approval" });
    page.show([thread({ latestRunId: RunId.make("queued") })], { a: "approval" });
    expect(page.kinds()).toEqual(["approval"]);
  });

  it("records each guest message once, through dismissals, replies, new runs and reloads", () => {
    const { load } = setup();
    const page = load();
    const run = (id: string) => ({ latestRunId: RunId.make(id), activeRunId: RunId.make(id) });
    const guests = (pendingGuestMessageCount: number, patch: Partial<Shell> = {}) =>
      thread({ ...run("run-1"), pendingGuestMessageCount, ...patch });
    // Each row, and how many events there are after it.
    const steps: ReadonlyArray<readonly [string, Shell, number]> = [
      ["none", guests(0), 0],
      ["first arrives", guests(1), 1],
      ["row moves", guests(1, { updatedAt: at(NOW) }), 1],
      ["a message is queued", guests(1, { latestRunId: RunId.make("queued") }), 1],
      ["first dismissed", guests(0), 1],
      ["second arrives", guests(1), 2],
      ["third and fourth arrive", guests(3), 3],
      ["one is dismissed", guests(2), 3],
      ["an approval covers them", guests(2, asks("req-1")), 4],
      ["the approval is answered", guests(2), 4],
      ["one is sent as a new run", guests(1, run("run-2")), 4],
      ["fifth arrives", guests(2, run("run-2")), 5],
      ["another is dismissed", guests(1, run("run-2")), 5],
    ];
    for (const [step, row, count] of steps) {
      page.show([row]);
      expect(page.store.getItems(), step).toHaveLength(count);
      // A fresh page cannot tell that the message left waiting came before the new run.
      if (step === "one is sent as a new run") continue;
      const reloaded = load();
      reloaded.show([row]);
      expect(reloaded.store.getItems(), `${step}, reloaded`).toHaveLength(count);
    }

    // Reloading after a dismissal still delivers the next guest message on the same run.
    const reloadSetup = setup();
    const first = reloadSetup.load();
    first.show([guests(0)]);
    first.show([guests(1)]);
    expect(first.store.getItems()).toHaveLength(1);
    first.show([guests(0)]);

    const reloaded = reloadSetup.load();
    reloaded.show([guests(0)]);
    expect(reloaded.store.getItems()).toHaveLength(1);
    reloaded.show([guests(1)]);
    expect(reloaded.store.getItems()).toHaveLength(2);
    // A further reload while that second message waits does not duplicate it.
    const reloadedAgain = reloadSetup.load();
    reloadedAgain.show([guests(1)]);
    expect(reloadedAgain.store.getItems()).toHaveLength(2);
    // Even after clearing history, seen sequence numbers preserve the next arrival.
    reloadedAgain.store.clearHistory();
    reloadedAgain.show([guests(0)]);
    const afterClear = reloadSetup.load();
    afterClear.show([guests(0)]);
    afterClear.show([guests(1)]);
    expect(afterClear.store.getItems()).toHaveLength(1);

    // Two open tabs observing the same arrival do not double-record after a storage refresh.
    const twoTabSetup = setup();
    const tabA = twoTabSetup.load();
    const tabB = twoTabSetup.load();
    tabA.show([guests(0)]);
    tabB.show([guests(0)]);
    tabA.show([guests(1)]);
    tabB.store.refresh();
    tabB.show([guests(1)]);
    expect(tabA.store.getItems()).toHaveLength(1);
    expect(tabB.store.getItems()).toHaveLength(1);
  });

  it("seeds only what still waits on the first snapshot", () => {
    const page = setup().load();
    const opened = { lastVisitedAt: at(NOW) };
    const row = (id: string, patch: Partial<Shell>) => thread({ id: ThreadId.make(id), ...patch });
    page.show(
      [
        row("asking", asks("req-1")),
        row("asked-and-opened", { ...asks("req-2"), ...opened }),
        row("archived", { ...asks("req-3"), archivedAt: at(ASKED) }),
        row("failed", ended("failed")),
        row("failed-and-opened", { ...ended("failed"), ...opened }),
        row("limited", { ...ended("failed"), lastErrorClass: "usage_limit" }),
        row("denied", { ...ended("completed"), latestRunPermissionDenied: true }),
        row("done", ended("completed")),
        childOf("asking", "child", asks("req-4")),
        row("delegated", asks("req-5")),
        row("hidden", asks("req-6")),
      ],
      {},
      ["delegated"],
    );
    expect(page.store.getItems().map(({ threadId, kind }) => [threadId, kind])).toEqual([
      ["asking", "approval"],
      ["failed", "failed"],
      ["limited", "limited"],
      ["denied", "permission_denied"],
    ]);
  });

  it("marks an event read once its thread is opened after it, here or on another device", () => {
    const { load } = setup();
    const page = load();
    const unread = () =>
      page.store.getItems().flatMap((item) => (isUnreadNotification(item) ? [item.kind] : []));
    page.show([thread()]);
    page.show([thread(asks("req-1"))]);
    expect(unread()).toEqual(["approval"]);
    // Opened before it asked, so this says nothing about the request.
    page.show([thread({ ...asks("req-1"), lastVisitedAt: at(ASKED - 1) })]);
    expect(unread()).toEqual(["approval"]);
    page.show([thread({ ...asks("req-1"), lastVisitedAt: at(ASKED) })]);
    expect(unread()).toEqual([]);
    expect(page.kinds()).toEqual(["approval"]);

    // A later event is news again, and one that ends in the open thread is not.
    const visited = { lastVisitedAt: at(ASKED) };
    page.show([thread({ ...ended("failed", "run-2", ASKED + 1), ...visited })]);
    expect(unread()).toEqual(["failed"]);
    page.show([thread({ ...ended("completed", "run-3", NOW), lastVisitedAt: at(NOW) })]);
    expect(unread()).toEqual([]);

    // Opened on a phone while this page was closed.
    page.show([thread({ ...asks("req-2", "command", NOW + 1), lastVisitedAt: at(NOW) })]);
    expect(unread()).toEqual(["approval"]);
    const reloaded = load();
    reloaded.show([thread({ lastVisitedAt: at(NOW + 1) })]);
    expect(reloaded.store.getUnreadCount()).toBe(0);
  });

  it("records finished turns, and none that the app itself keeps quiet", () => {
    const { load, settings } = setup();
    const finish = (patch: Partial<Shell>) => {
      const page = load();
      page.store.clearHistory();
      page.show([thread()]);
      page.show([thread({ ...ended("completed", "run-2"), ...patch })]);
      return page.kinds();
    };
    expect(finish({ archivedAt: at(ASKED) })).toEqual([]);
    expect(finish({ latestRunQuiet: true })).toEqual([]);
    expect(finish({ latestRunStopRequested: true })).toEqual([]);
    expect(finish({ snoozedAt: at(ASKED - 1), snoozedUntil: at(NOW + 60_000) })).toEqual([]);
    settings.onlyWhenNeeded = true;
    expect(finish({})).toEqual([]);
    expect(finish({ latestRunPermissionDenied: true })).toEqual(["permission_denied"]);
    settings.onlyWhenNeeded = false;
    expect(finish({})).toEqual(["completed"]);
  });

  it("waits out the grace after a background wake", () => {
    vi.useFakeTimers();
    try {
      const page = setup().load();
      page.show([thread({ latestRunBackgroundWake: true })]);
      page.show([thread({ ...ended("completed"), latestRunBackgroundWake: true })]);
      expect(page.kinds()).toEqual([]);
      vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
      expect(page.kinds()).toEqual(["completed"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("notification store", () => {
  it("keeps the newest items, and never takes an event back that it forgot", () => {
    const { load } = setup();
    const { store } = load();
    const events = Array.from({ length: MAX_SEEN_NOTIFICATIONS + 50 }, (_, index) => event(index));
    store.recordEvents(events);
    const newest = events.slice(-MAX_COMB_NOTIFICATIONS).toReversed();
    expect(store.getItems().map(({ id }) => id)).toEqual(newest.map(({ id }) => id));
    store.clearHistory();
    const reloaded = load().store;
    reloaded.recordEvents(events);
    expect(reloaded.getItems()).toEqual([]);
  });

  it("recovers from broken storage and keeps the usable items", () => {
    const { load, saved } = setup();
    load().store.recordEvents([event(1)]);
    const good = JSON.parse(saved.get(COMB_NOTIFICATIONS_STORAGE_KEY) ?? "");
    saved.set(
      COMB_NOTIFICATIONS_STORAGE_KEY,
      JSON.stringify({ ...good, items: [null, { id: 1 }, ...good.items], seen: "x" }),
    );
    expect(load().store.getItems()).toHaveLength(1);
    for (const broken of ["{", "null", "[]", '{"version":1,"items":3}']) {
      saved.set(COMB_NOTIFICATIONS_STORAGE_KEY, broken);
      const { store } = load();
      expect(store.getItems()).toEqual([]);
      store.recordEvents([event(2)]);
      expect(load().store.getItems()).toHaveLength(1);
    }
  });

  it("never stores a thread's title, and removes one stored before", () => {
    const { load, saved } = setup();
    const stored = () => saved.get(COMB_NOTIFICATIONS_STORAGE_KEY) ?? "";
    const title = "my raw prompt with a secret";
    load().show([thread({ title, ...asks("req-1") })]);
    expect(stored()).toContain("req-1");
    expect(stored()).not.toContain(title);

    const old = JSON.parse(stored());
    old.items[0].title = title;
    saved.set(COMB_NOTIFICATIONS_STORAGE_KEY, JSON.stringify(old));
    const { store } = load();
    store.subscribe(() => {});
    expect(store.getItems()).toHaveLength(1);
    expect(stored()).not.toContain(title);
  });

  it("reads a snapshot without touching storage", () => {
    const { load, storage } = setup();
    load().store.recordEvents([event(1)]);
    const { store } = load();
    const calls = [vi.spyOn(storage, "getItem"), vi.spyOn(storage, "setItem")];
    // Written by another tab after this one loaded.
    load().store.recordEvents([event(2)]);
    for (const call of calls) call.mockClear();
    const items = store.getItems();
    expect(items).toHaveLength(1);
    expect(store.getUnreadCount()).toBe(1);
    expect(store.getItems()).toBe(items);
    for (const call of calls) expect(call).not.toHaveBeenCalled();
    store.subscribe(() => {});
    expect(store.getUnreadCount()).toBe(2);
  });

  it("works for the session when storage is unavailable", () => {
    const store = createCombNotificationStore({
      getStorage: () => {
        throw new Error("denied");
      },
      now: () => NOW,
    });
    store.recordEvents([event(1)]);
    store.recordEvents([event(1), event(2)]);
    expect(store.getUnreadCount()).toBe(2);
  });

  it("follows other tabs without undoing what they read", () => {
    const { load } = setup();
    const [first, second] = [load().store, load().store];
    const heard = vi.fn();
    second.subscribe(heard);
    first.recordEvents([event(1)]);
    second.refresh();
    second.refresh();
    expect(heard).toHaveBeenCalledTimes(1);
    first.markRead(event(1).id);
    // The write lands before this tab hears of the other one's.
    second.recordEvents([event(1), event(2)]);
    expect(second.getItems().map(isUnreadNotification)).toEqual([true, false]);
    first.markAllRead();
    second.refresh();
    expect(second.getUnreadCount()).toBe(0);
  });

  it.each(["reads before the other tab's write lands", "has its own write refused"])(
    "loses nothing of two tabs when one %s",
    (how) => {
      const { load, saved, storage } = setup();
      load().store.recordEvents([event(1), event(2)]);
      const [first, second] = [load().store, load().store];
      const stale = saved.get(COMB_NOTIFICATIONS_STORAGE_KEY) ?? null;
      const act = () => {
        first.dismiss(event(1).id);
        first.recordEvents([event(3)]);
      };
      if (how === "has its own write refused") {
        vi.spyOn(storage, "setItem").mockImplementationOnce(() => {
          throw new Error("full");
        });
        second.recordEvents([event(4)]);
        act();
        second.recordEvents([event(5)]);
      } else {
        act();
        vi.spyOn(storage, "getItem").mockReturnValueOnce(stale);
        second.recordEvents([event(4), event(5)]);
      }
      // The `storage` events arrive.
      first.refresh();
      second.refresh();
      const write = vi.spyOn(storage, "setItem").mockClear();
      first.refresh();
      second.refresh();
      expect(write).not.toHaveBeenCalled();
      for (const store of [first, second, load().store]) {
        expect(store.getItems().map(({ id }) => id)).toEqual(
          [5, 4, 3, 2, 1].map((index) => event(index).id),
        );
        expect(store.getItems().map(isUnreadNotification)).toEqual([true, true, true, true, false]);
      }
    },
  );

  it("keeps a clear against a tab that still holds the items, and that tab's own news", () => {
    const { load, saved, storage } = setup();
    load().store.recordEvents([event(2)]);
    const [first, second] = [load().store, load().store];
    const stale = saved.get(COMB_NOTIFICATIONS_STORAGE_KEY) ?? null;
    first.clearHistory();
    vi.spyOn(storage, "getItem").mockReturnValueOnce(stale);
    // Older than what was cleared, but the clearing tab never showed it.
    second.recordEvents([event(1)]);
    first.refresh();
    second.refresh();
    for (const store of [first, second, load().store]) {
      expect(store.getItems().map(({ id }) => id)).toEqual([event(1).id]);
    }
  });
});

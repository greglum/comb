import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { CommandId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers } from "../../../test/render";
import { showThreadUndoNotice, useThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { startWorkspaceFocusIn } from "../../lib/workspaceFocus";
import { environmentPresentations } from "../../state/presentation";
import { environmentServerConfigsAtom } from "../../state/server";
import { environmentSession } from "../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import {
  makeCombProject,
  makeCombThread,
  mountComb,
  type MountedComb,
  type CombHarnessProps,
  openCombThread,
  seedAtom,
  combOutline,
} from "../combHarness.browser";
import type { CombThread } from "../types";
import type { CombActions } from "../useCombActions";

const LAPTOP = EnvironmentId.make("laptop");
const DAY = 86_400_000;
const NOW = 100 * DAY;
const PROJECTS = ["app", "site"].map((id) => makeCombProject(id));
const keyOf = (id: string) => makeCombThread(id).key;

/** Quiet for nine days unless told otherwise, so the default choice offers it. */
function thread(id: string, overrides: Partial<CombThread> = {}, projectId = "app"): CombThread {
  return makeCombThread(id, {
    project: { key: `laptop:${projectId}`, label: projectId },
    activityAt: NOW - 9 * DAY,
    ...overrides,
  });
}
const prs = (open: number, merged: number) => ({
  prSummary: { open, draft: 0, merged, closed: 0, total: open + merged },
});

/** Comb over the app's real settle commands, with only what they send to the machine replaced. */
async function openComb(
  threads: ReadonlyArray<CombThread>,
  open: string | null = null,
  globalSearch?: CombHarnessProps["globalSearch"],
  permissions: ReadonlyArray<string> = ["orchestration:operate"],
) {
  await using stack = new AsyncDisposableStack();
  const seeded = new Map<Atom.Atom<unknown>, (next: unknown) => void>();
  const put = (atom: Atom.Atom<unknown>, value: unknown) => {
    const replace = seeded.get(atom);
    if (replace) replace(value);
    else seeded.set(atom, seedAtom(stack, atom, value));
  };
  const config = { environment: { capabilities: {} }, providers: [] } as unknown as ServerConfig;
  put(
    environmentPresentations.presentationsAtom,
    new Map([
      [
        LAPTOP,
        {
          connection: { phase: "connected" },
          entry: { target: { label: "Laptop" }, routes: [] },
          serverConfig: config,
        },
      ],
    ]),
  );
  put(environmentPresentations.connectionPhaseAtom(LAPTOP), "connected");
  put(environmentServerConfigsAtom, new Map([[LAPTOP, config]]));
  put(
    environmentSession.sessionStateAtom(LAPTOP),
    AsyncResult.success({ authenticated: true, permissions }),
  );
  const shells = new Map(
    threads.map(({ ref }) => [
      ref.threadId as string,
      makeThreadFixture({ environmentId: LAPTOP, id: ref.threadId }),
    ]),
  );
  const publish = (id: string) => {
    const { ref } = makeCombThread(id);
    put(environmentThreadShells.threadShellAtom(ref), shells.get(id));
    put(environmentThreadShells.quietThreadShellAtom(ref), shells.get(id));
    put(environmentThreadShells.quietThreadShellsAtom, [...shells.values()]);
  };
  for (const id of shells.keys()) publish(id);

  /** The machine: what it was sent, what it refuses, and whether it answers yet. */
  const machine = {
    settled: [] as string[],
    unsettled: [] as string[],
    refuses: new Set<string>(),
    answers: Promise.resolve(),
  };
  let setThreads: MountedComb["setThreads"] = () => {};
  const receive = (state: "settled" | "quiet", log: string[]) =>
    ((_registry: unknown, { input }: { readonly input: { readonly threadId: string } }) =>
      Effect.gen(function* () {
        const id = input.threadId;
        log.push(id);
        yield* Effect.promise(() => machine.answers);
        if (machine.refuses.has(id)) {
          return yield* new OrchestrationV2DispatchCommandError({
            commandId: CommandId.make(`command-${id}`),
            commandType: "thread.settle",
            message: "The machine said no",
          });
        }
        shells.set(id, {
          ...shells.get(id)!,
          settledOverride: state === "settled" ? "settled" : null,
        });
        publish(id);
        setThreads((all) => all.map((one) => (one.title === id ? { ...one, state } : one)));
        return { sequence: 1 };
      })) as never;
  stack
    .use(vi.spyOn(threadEnvironment.settle, "run"))
    .mockImplementation(receive("settled", machine.settled));
  stack
    .use(vi.spyOn(threadEnvironment.unsettle, "run"))
    .mockImplementation(receive("quiet", machine.unsettled));

  const toggleSettled = vi.fn(async () => true);
  const togglePinned = vi.fn();
  const markRead = vi.fn();
  const markUnread = vi.fn();
  const actions = {
    toggleSettled,
    togglePinned,
    markRead,
    markUnread,
    open: vi.fn(),
  } as unknown as CombActions;
  const mounted = await mountComb(stack, {
    data: { threads, projects: PROJECTS, now: NOW },
    actions,
    cut: { sort: "title" },
    stored: { groupExpansion: {}, widths: { threads: 288 } },
    // Closed, as only then does Comb draw the app's own Undo notice.
    sidebarOpen: false,
    ...(globalSearch === undefined ? {} : { globalSearch }),
    router: open === null ? "/" : `/?t=${encodeURIComponent(keyOf(open))}`,
  });
  const { screen } = mounted;
  setThreads = mounted.setThreads;
  let release = () => {};
  // The batch and its receipts outlive Comb, so a failed test would hand its own to the next one.
  stack.defer(async () => {
    release();
    const dismiss = '[aria-label="Settled batches"] [aria-label="Dismiss"]';
    await vi.waitFor(() =>
      expect(document.querySelector(`[role=progressbar], ${dismiss}:disabled`)).toBeNull(),
    );
    for (const button of document.querySelectorAll<HTMLElement>(dismiss)) button.click();
  });
  const outline = combOutline(screen);
  await expect.element(outline.tree).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "Review threads to settle" });
  const owned = stack.move();
  return {
    ...outline,
    screen,
    dialog,
    machine,
    toggleSettled,
    togglePinned,
    markRead,
    markUnread,
    outline: screen.getByRole("navigation", { name: "Threads" }),
    receipts: screen.getByRole("list", { name: "Settled batches" }),
    review: async () => {
      await screen.getByRole("button", { name: /Group & display options/ }).click();
      await page.getByRole("menuitem", { name: /^Review threads to settle/ }).click();
      await expect.element(dialog).toBeVisible();
    },
    cohort: (name: RegExp) => dialog.getByRole("radio", { name }),
    /** The titles on offer, each with whether it is ticked. */
    offered: () =>
      Object.fromEntries(
        [...dialog.element().querySelectorAll("li")].map((item) => [
          item.querySelector("[dir]")?.textContent,
          item.querySelector("[role=checkbox]")?.getAttribute("aria-checked") === "true",
        ]),
      ),
    openThread: () => openCombThread(screen),
    /** Holds the machine's answers back until the returned function is called. */
    hold: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      machine.answers = promise;
      release = resolve;
      return resolve;
    },
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

describe("Comb bulk settle", () => {
  it("offers only what is safe, by choice, and leaves the open thread unticked", async () => {
    await using comb = await openComb(
      [
        thread("old-1"),
        thread("old-2"),
        thread("old-open"),
        thread("fresh", { activityAt: NOW - 3 * 3_600_000 }),
        thread("fresh-merged", { activityAt: NOW - DAY, ...prs(0, 1) }),
        thread("x-pinned", { pinned: true }),
        thread("x-unread", { state: "unread", unread: true }),
        thread("x-snoozed", { state: "snoozed", snoozedUntil: NOW + DAY }),
        thread("x-working", { state: "working", workingSince: NOW - 1 }),
        thread("x-needs", { state: "needsYou" }),
        thread("x-failed", { state: "failed" }),
        thread("x-limit", { limitStopped: true }),
        thread("x-open-pr", prs(1, 1)),
      ],
      "old-open",
    );
    await comb.review();
    await expect.element(comb.cohort(/^Quiet for 7 days \(3\)/)).toHaveFocus();
    // Comb leaves snoozed threads in its list, so all thirteen are in the view.
    await expect.element(comb.dialog.getByText("Current view · 13 threads")).toBeVisible();
    expect(comb.offered()).toEqual({ "old-1": true, "old-2": true, "old-open": false });
    const all = comb.dialog.getByRole("checkbox", { name: "Select all 3" });
    await expect.element(all).toHaveAttribute("aria-checked", "mixed");

    await comb.dialog.getByRole("checkbox", { name: /old-1/ }).click();
    expect(comb.offered()).toEqual({ "old-1": false, "old-2": true, "old-open": false });
    await expect
      .element(comb.dialog.getByRole("button", { name: "Settle 1 thread" }))
      .toBeVisible();

    await comb.cohort(/^Merged PRs \(1\)/).click();
    expect(comb.offered()).toEqual({ "fresh-merged": true });
    await comb.cohort(/^All eligible \(5\)/).click();
    expect(comb.offered()).toEqual({
      "old-1": true,
      "old-2": true,
      "old-open": false,
      fresh: true,
      "fresh-merged": true,
    });
    await comb.dialog.getByRole("checkbox", { name: "Select all 5" }).click();
    await expect
      .element(comb.dialog.getByRole("button", { name: "Settle 5 threads" }))
      .toBeVisible();

    await userEvent.keyboard("{Escape}");
    await expect.element(comb.dialog).not.toBeInTheDocument();
    await expect.element(comb.tree).toHaveFocus();
    expect(comb.openThread()).toBe(keyOf("old-open"));

    // The outline holds a limit-stopped thread back too, on its row and in its menu.
    const settleOn = (name: RegExp) =>
      comb.row(name).element().parentElement!.querySelectorAll('button[aria-label="Settle"]');
    expect(settleOn(/old-1/)).toHaveLength(1);
    expect(settleOn(/x-limit/)).toHaveLength(0);
    await comb.row(/x-limit/).click({ button: "right" });
    await expect
      .element(page.getByRole("menuitem", { name: /^Settle.*Stopped on a usage limit/ }))
      .toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    expect(comb.machine.settled).toEqual([]);
  });

  it("reviews one group from its heading, and settles nothing from there", async () => {
    await using comb = await openComb([
      thread("a1"),
      thread("a2"),
      thread("s1", {}, "site"),
      thread("s2", { pinned: true }, "site"),
    ]);
    await comb.row(/^app/).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Review 2 eligible threads…" }).click();
    await expect.element(comb.dialog.getByText("Project: app · 2 threads")).toBeVisible();
    expect(comb.offered()).toEqual({ a1: true, a2: true });
    expect(comb.machine.settled).toEqual([]);
  });

  it("settles forty threads once, and undoes exactly those much later", async () => {
    const ids = Array.from({ length: 40 }, (_, index) => `t${String(index).padStart(2, "0")}`);
    await using comb = await openComb([...ids.map((id) => thread(id)), thread("z", {}, "site")]);
    await comb.review();
    await comb.dialog.getByRole("checkbox", { name: /^z/ }).click();
    using _timers = fakeTimers({ shouldAdvanceTime: true });
    const release = comb.hold();
    const confirm = comb.dialog.getByRole("button", { name: /^Settle 40 threads$/ });
    await confirm.click();
    await expect.element(comb.dialog.getByText("Settling 0 of 40…")).toBeVisible();
    await expect.element(confirm).toBeDisabled();
    (confirm.element() as HTMLElement).click();
    release();
    await expect.element(comb.dialog).not.toBeInTheDocument();
    expect(comb.machine.settled.toSorted()).toEqual(ids);
    await expect.element(comb.receipts).toMatchTextContent(/Settled 40 threads/);

    // The app's own notice for something else comes and goes meanwhile.
    showThreadUndoNotice({
      action: "Snoozed",
      undo: async () => AsyncResult.success(undefined),
      failureTitle: "Could not undo",
      claim: ThreadUndo.begin("snooze", keyOf("z")),
    });
    await expect.element(comb.outline.getByText("Snoozed,")).toBeVisible();
    vi.advanceTimersByTime(5_001);
    expect(useThreadUndoNotice.getState().notice).toBeNull();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 40 threads/);

    await comb.receipts.getByRole("button", { name: "Undo" }).click();
    await expect.element(comb.receipts).not.toBeInTheDocument();
    expect(comb.machine.unsettled.toSorted()).toEqual(ids);
    await expect.element(comb.row(/^app/)).toHaveAccessibleName(/40 threads$/);
  });

  it("ends a review once a search starts, and can still undo the batch before it", async () => {
    const found = [keyOf("a"), keyOf("b"), keyOf("c")];
    await using comb = await openComb([thread("a"), thread("b"), thread("c")], null, (query) =>
      query === ""
        ? undefined
        : {
            freeText: query,
            matchedQuery: query,
            rankedKeys: found,
            matchedKeys: new Set(found),
            snippets: new Map(),
            isPending: false,
            failed: false,
            possiblyTruncated: false,
          },
    );
    const goTo = (q: string) =>
      comb.screen.router!.navigate({ to: "/", search: (q === "" ? {} : { q }) as never });
    await comb.review();
    await comb.dialog.getByRole("checkbox", { name: /^b/ }).click();
    await comb.dialog.getByRole("checkbox", { name: /^c/ }).click();
    await comb.dialog.getByRole("button", { name: "Settle 1 thread" }).click();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 1 thread/);

    await comb.review();
    const confirm = comb.dialog.getByRole("button", { name: "Settle 2 threads" }).element();
    // Every thread in the review is a result too, and the page stays mounted.
    await goTo("queue");
    await expect.element(comb.screen.getByRole("tree", { name: "Search results" })).toBeVisible();
    (confirm as HTMLElement).click();
    await expect.element(comb.dialog).not.toBeInTheDocument();
    expect(comb.machine.settled).toEqual(["a"]);

    await comb.receipts.getByRole("button", { name: "Undo" }).click();
    await expect.element(comb.receipts).not.toBeInTheDocument();
    expect(comb.machine.unsettled).toEqual(["a"]);
    await goTo("");
    await expect.element(comb.row(/^app/)).toBeVisible();
    expect(comb.dialog.elements()).toHaveLength(0);
  });

  it("stops a running batch once search starts, even if search clears before it finishes", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const found = ids.map(keyOf);
    await using comb = await openComb(
      ids.map((id) => thread(id)),
      null,
      (query) =>
        query === ""
          ? undefined
          : {
              freeText: query,
              matchedQuery: query,
              rankedKeys: found,
              matchedKeys: new Set(found),
              snippets: new Map(),
              isPending: false,
              failed: false,
              possiblyTruncated: false,
            },
    );
    const goTo = (q: string) =>
      comb.screen.router!.navigate({ to: "/", search: (q === "" ? {} : { q }) as never });
    await comb.review();
    const release = comb.hold();
    await comb.dialog.getByRole("button", { name: "Settle 5 threads" }).click();
    await vi.waitFor(() => expect(comb.machine.settled).toHaveLength(4));
    await goTo("queue");
    await expect.element(comb.screen.getByRole("tree", { name: "Search results" })).toBeVisible();
    await goTo("");
    await expect.element(comb.row(/^app/)).toBeVisible();
    release();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 4 threads/);
    expect(comb.machine.settled).toHaveLength(4);
    await comb.receipts.getByRole("button", { name: "Undo" }).click();
    await expect.element(comb.receipts).not.toBeInTheDocument();
    expect(comb.machine.unsettled).toHaveLength(4);
  });

  it("can be left while a settle hangs", async () => {
    await using comb = await openComb([thread("a1"), thread("a2"), thread("z", { pinned: true })]);
    await comb.review();
    const release = comb.hold();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await expect.element(comb.dialog.getByText("Settling 0 of 2…")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(comb.dialog).not.toBeInTheDocument();
    await expect.element(comb.tree).toHaveFocus();
    await expect.element(comb.outline.getByRole("progressbar")).toBeVisible();
    await expect
      .element(comb.outline.getByRole("progressbar"))
      .toMatchTextContent(/^Settling 0 of 2…$/);

    // A review opened meanwhile is a new one, and cannot start a second batch.
    await comb.review();
    await expect.element(comb.dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect
      .element(comb.dialog.getByRole("button", { name: "Settle 2 threads" }))
      .toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect.element(comb.dialog).not.toBeInTheDocument();

    release();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 2 threads/);
    await expect.element(comb.outline.getByRole("progressbar")).not.toBeInTheDocument();
    expect(comb.machine.settled.toSorted()).toEqual(["a1", "a2"]);
    await comb.receipts.getByRole("button", { name: "Undo" }).click();
    await expect.element(comb.receipts).not.toBeInTheDocument();
    expect(comb.machine.unsettled.toSorted()).toEqual(["a1", "a2"]);
  });

  it("gives the keys back to the outline after Undo", async () => {
    await using stack = new AsyncDisposableStack();
    stack.defer(startWorkspaceFocusIn(document));
    const kept = { pinned: true };
    await using comb = await openComb([
      thread("a1"),
      thread("a2"),
      thread("k1", kept),
      thread("k2", kept),
    ]);
    await comb.review();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 2 threads/);
    await comb.row(/k1/).click();
    await vi.waitFor(() => expect(comb.openThread()).toBe(keyOf("k1")));

    await comb.receipts.getByRole("button", { name: "Undo" }).click();
    await expect.element(comb.receipts).not.toBeInTheDocument();
    await expect.element(comb.tree).toHaveFocus();
    await userEvent.keyboard("j");
    await vi.waitFor(() => expect(comb.openThread()).toBe(keyOf("k2")));
  });

  it("offers nothing on a connection that can only read", async () => {
    await using comb = await openComb([thread("a1")], null, undefined, ["orchestration:read"]);
    await comb.review();
    expect(comb.offered()).toEqual({});
  });

  it("leaves out a thread whose own settle is under way", async () => {
    await using comb = await openComb([thread("a1"), thread("a2")]);
    const own = Promise.withResolvers<boolean>();
    comb.toggleSettled.mockReturnValueOnce(own.promise);
    await comb.row(/a1/).click();
    comb.focusTree();
    await userEvent.keyboard("e");
    expect(comb.toggleSettled).toHaveBeenCalledOnce();
    await comb.review();
    await comb.dialog.getByRole("checkbox", { name: "Select all 2" }).click();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 1 thread · 1 skipped/);
    expect(comb.machine.settled).toEqual(["a2"]);
    own.resolve(false);
  });

  it("keeps what failed to settle once the rest is undone", async () => {
    await using comb = await openComb([thread("a1"), thread("a2")]);
    comb.machine.refuses.add("a2");
    await comb.review();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await expect.element(comb.dialog.getByRole("alert")).toBeVisible();
    await comb.dialog.getByRole("button", { name: "Cancel" }).click();
    await comb.receipts.getByRole("button", { name: "Undo" }).click();
    await expect.element(comb.receipts).toMatchTextContent(/No threads settled · 1 failed/);
    await expect
      .element(comb.receipts.getByRole("button", { name: "Undo" }))
      .not.toBeInTheDocument();
    await expect.element(comb.receipts.getByRole("button", { name: "Retry failed" })).toBeEnabled();
    await comb.receipts.getByRole("button", { name: "View failures" }).click();
    await expect.element(comb.receipts.getByText("The machine said no")).toBeVisible();
    await comb.receipts.getByRole("button", { name: "Dismiss" }).click();
    await expect.element(comb.receipts).not.toBeInTheDocument();
  });

  it("moves on from the open thread, not from a cursor left on another one", async () => {
    const kept = { limitStopped: true };
    await using comb = await openComb(
      [thread("a1", kept), thread("a2"), thread("a3", kept), thread("a4"), thread("a5", kept)],
      "a1",
    );
    // The address moves on by itself, as Back does, and the cursor stays where it was clicked.
    await comb.row(/a4/).click();
    await vi.waitFor(() => expect(comb.openThread()).toBe(keyOf("a4")));
    await comb.screen.router!.navigate({ to: "/", search: { t: keyOf("a2") } as never });
    await vi.waitFor(() => expect(comb.cursor()).toContain("a2"));
    await comb.review();
    await comb.dialog.getByRole("checkbox", { name: /^a2/ }).click();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 2 threads/);
    // From a4 it would be a5.
    await vi.waitFor(() => expect(comb.openThread()).toBe(keyOf("a3")));
    await vi.waitFor(() => expect(comb.cursor()).toContain("a3"));
  });

  it("keeps what failed for another try, which other actions cannot get into", async () => {
    await using comb = await openComb([thread("a1"), thread("a2"), thread("a3", { pinned: true })]);
    comb.machine.refuses.add("a2");
    await comb.review();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await expect.element(comb.dialog.getByRole("alert")).toMatchTextContent(/1 thread could not/);
    await expect.element(comb.dialog.getByText("The machine said no")).toBeVisible();
    await comb.dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 1 thread · 1 failed/);
    await comb.receipts.getByRole("button", { name: "View failures" }).click();
    await expect.element(comb.receipts.getByText("The machine said no")).toBeVisible();

    comb.machine.refuses.clear();
    const release = comb.hold();
    await comb.row(/a2/).click();
    await comb.receipts.getByRole("button", { name: "Retry failed" }).click();
    await expect.element(comb.receipts.getByRole("button", { name: "Dismiss" })).toBeDisabled();
    comb.focusTree();
    await userEvent.keyboard("e");
    expect(comb.toggleSettled).not.toHaveBeenCalled();
    release();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 2 threads/);
    await expect.element(comb.receipts).not.toMatchTextContent(/failed/);
    await comb.receipts.getByRole("button", { name: "Dismiss" }).click();
    await expect.element(comb.receipts).not.toBeInTheDocument();
    expect(comb.machine.unsettled).toEqual([]);
  });

  it("stays where the user went while the open thread was settling", async () => {
    const kept = { limitStopped: true };
    await using comb = await openComb(
      [thread("a1", kept), thread("a2"), thread("a3"), thread("a4", kept)],
      "a2",
    );
    await comb.review();
    await comb.dialog.getByRole("checkbox", { name: /^a2/ }).click();
    const release = comb.hold();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await vi.waitFor(() => expect(comb.machine.settled).toHaveLength(2));
    await comb.screen.router!.navigate({ to: "/", search: { t: keyOf("a1") } as never });
    release();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 2 threads/);
    await vi.waitFor(() => expect(comb.openThread()).toBe(keyOf("a1")));
    await vi.waitFor(() => expect(comb.cursor()).toContain("a1"));
  });

  it("blocks Pin and Mark unread on a batch-owned thread after closing a running review", async () => {
    await using comb = await openComb([thread("a1"), thread("a2")]);
    await comb.review();
    const release = comb.hold();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await vi.waitFor(() => expect(comb.machine.settled).toHaveLength(2));

    // Close the modal while the batch is still running, then try context menu and keys on a1.
    await userEvent.keyboard("{Escape}");
    await expect.element(comb.dialog).not.toBeInTheDocument();

    await comb.row(/a1/).click({ button: "right" });
    await expect.element(page.getByRole("menuitem", { name: /^Pin/ })).toBeDisabled();
    await expect.element(page.getByRole("menuitem", { name: /^Mark as unread/ })).toBeDisabled();
    await userEvent.keyboard("{Escape}");

    await comb.row(/a1/).click();
    comb.focusTree();
    await userEvent.keyboard("pu");
    expect(comb.togglePinned).not.toHaveBeenCalled();
    expect(comb.markRead).not.toHaveBeenCalled();
    expect(comb.markUnread).not.toHaveBeenCalled();

    release();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 2 threads/);
  });

  it("keeps focus on the outline pane when retrying settles the last visible thread", async () => {
    await using comb = await openComb([thread("a1"), thread("a2")]);
    comb.machine.refuses.add("a2");
    await comb.review();
    await comb.dialog.getByRole("button", { name: "Settle 2 threads" }).click();
    await expect.element(comb.dialog.getByRole("alert")).toMatchTextContent(/1 thread could not/);
    await comb.dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 1 thread · 1 failed/);

    comb.machine.refuses.clear();
    await comb.receipts.getByRole("button", { name: "Retry failed" }).click();
    await expect.element(comb.receipts).toMatchTextContent(/Settled 2 threads/);
    await expect.element(comb.tree).not.toBeInTheDocument();
    expect(document.activeElement).toBe(
      document.querySelector<HTMLElement>('[data-comb-column="outline"]'),
    );
  });
});

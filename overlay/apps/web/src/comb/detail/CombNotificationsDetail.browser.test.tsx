import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { environmentPresentations } from "../../state/presentation";
import { environmentShell } from "../../state/shell";
import { threadFamilies } from "../../state/threads";
import type { CombData } from "../host";
import {
  installAppCss,
  makeCombData,
  makeCombThread,
  seedAtom,
  CombProviders,
} from "../combHarness.browser";
import {
  clearHistory,
  COMB_NOTIFICATIONS_STORAGE_KEY,
  type CombNotificationItem,
} from "../combNotifications";
import type { CombActions } from "../useCombActions";
import { DetailPane } from "./DetailPane";
import { CombNotificationsPanel } from "./CombNotificationsPanel";
import { ThreadHeader } from "./ThreadHeader";

const LAPTOP = EnvironmentId.make("laptop");
const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

function notification(
  threadId: string,
  overrides: Partial<CombNotificationItem> = {},
): CombNotificationItem {
  return {
    id: `laptop:${threadId}:failed:1`,
    kind: "failed",
    environmentId: LAPTOP,
    threadId: ThreadId.make(threadId),
    threadKey: `laptop:${threadId}`,
    projectName: "app",
    reason: "Stopped with an error",
    occurredAt: NOW - HOUR,
    readAt: null,
    dismissedAt: null,
    ...overrides,
  };
}

/** The panel over these stored notifications. The store outlives a test, so it is emptied after. */
async function openPanel(
  items: ReadonlyArray<CombNotificationItem>,
  { data = {}, width = 1200 }: { data?: Partial<CombData>; width?: number } = {},
) {
  await using stack = new AsyncDisposableStack();
  localStorage.setItem(
    COMB_NOTIFICATIONS_STORAGE_KEY,
    JSON.stringify({ version: 1, items, seen: [], seenThrough: 0 }),
  );
  stack.defer(() => {
    clearHistory();
    localStorage.removeItem(COMB_NOTIFICATIONS_STORAGE_KEY);
  });
  installAppCss(stack);
  await page.viewport(width, 800);
  const onOpenThread = vi.fn();
  const screen = stack.use(
    await render(
      <CombProviders>
        <div className="@container/cockpit flex h-dvh w-full min-w-0 flex-col">
          <CombNotificationsPanel
            data={makeCombData({ now: NOW, ...data })}
            onOpenThread={onOpenThread}
          />
        </div>
      </CombProviders>,
    ),
  );
  const owned = stack.move();
  const button = (name: string | RegExp) => screen.getByRole("button", { name });
  return {
    screen,
    onOpenThread,
    button,
    rows: () => screen.getByRole("listitem"),
    row: (title: string) => screen.getByRole("listitem").filter({ hasText: title }),
    dismiss: (title: string) =>
      screen
        .getByRole("listitem")
        .filter({ hasText: title })
        .getByRole("button", { name: "Dismiss notification" }),
    body: () => screen.container.querySelector<HTMLElement>("[data-comb-panel-body]")!,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

const THREE = ["one", "two", "three"];
const THREE_THREADS = { threads: THREE.map((id) => makeCombThread(id)) };
const threeUnread = () =>
  THREE.map((id, index) => notification(id, { occurredAt: NOW - (index + 1) * HOUR }));

describe("CombNotificationsPanel", () => {
  it("keeps the focus near each dismissed notification, and the notification in the history", async () => {
    await using panel = await openPanel(threeUnread(), { data: THREE_THREADS });
    await expect.element(panel.rows()).toHaveLength(3);

    (panel.dismiss("two").element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(panel.dismiss("three")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(panel.dismiss("one")).toHaveFocus();

    await panel.button("History").click();
    await expect.element(panel.rows()).toHaveLength(3);
    await expect.element(panel.row("two")).toMatchTextContent(/Dismissed/);
    await panel.dismiss("one").click();
    await expect.element(panel.row("one").getByRole("button")).toHaveFocus();
    await expect.element(panel.row("one")).toMatchTextContent(/Dismissed/);

    await panel.button("Unread").click();
    await expect.element(panel.screen.getByRole("status")).toMatchTextContent(/All caught up/);
  });

  it("hands the focus to the list when its last notification or a header button goes away", async () => {
    await using panel = await openPanel(threeUnread().slice(0, 2), { data: THREE_THREADS });
    await panel.dismiss("one").click();
    await panel.dismiss("two").click();
    await expect.element(panel.body()).toHaveFocus();
    await expect.element(panel.button("Mark all read")).not.toBeInTheDocument();

    const confirm = panel.screen.getByRole("group", { name: "Clear all notifications?" });
    for (const leave of [
      () => userEvent.keyboard("{Escape}"),
      () => panel.button("Cancel").click(),
    ]) {
      await panel.button("Clear all").click();
      await expect.element(panel.button("Cancel")).toHaveFocus();
      await leave();
      await expect.element(confirm).not.toBeInTheDocument();
      await expect.element(panel.body()).toHaveFocus();
    }

    await panel.button("History").click();
    await expect.element(panel.rows()).toHaveLength(2);
    await panel.button("Clear all").click();
    await panel.button("Confirm").click();
    await expect.element(panel.body()).toHaveFocus();
    await expect
      .element(panel.screen.getByRole("status"))
      .toMatchTextContent(/No notification history yet/);
    await expect.element(panel.button("Clear all")).not.toBeInTheDocument();
  });

  it("marks everything read and keeps it in the history", async () => {
    await using panel = await openPanel(threeUnread(), { data: THREE_THREADS });
    await panel.button("Mark all read").click();
    await expect.element(panel.body()).toHaveFocus();
    await expect.element(panel.screen.getByRole("status")).toMatchTextContent(/All caught up/);
    await panel.button("History").click();
    await expect.element(panel.rows()).toHaveLength(3);
    await expect.element(panel.row("one")).toMatchTextContent(/Read/);
  });

  it("opens a thread that is there, and only marks one that is gone as read", async () => {
    await using panel = await openPanel([notification("here"), notification("gone")], {
      data: { threads: [makeCombThread("here")] },
    });
    await panel.row("Previous thread").getByRole("button").first().click();
    expect(panel.onOpenThread).not.toHaveBeenCalled();
    await expect.element(panel.rows()).toHaveLength(1);
    await expect.element(panel.body()).toHaveFocus();
    await panel.row("here").getByRole("button").first().click();
    expect(panel.onOpenThread.mock.calls).toEqual([["laptop:here"]]);

    await panel.button("History").click();
    const gone = panel.row("Previous thread").getByRole("button");
    await expect.element(gone).toHaveAttribute("aria-disabled", "true");
    await expect.element(gone).toMatchTextContent(/Thread unavailable · Read/);
    // Playwright waits for a disabled button to come back.
    await gone.click({ force: true });
    expect(panel.onOpenThread).toHaveBeenCalledTimes(1);
  });

  it("fits long and right-to-left text in a phone's width, with the ages in one column", async () => {
    const long = "A very long name that no narrow pane has room for ".repeat(4);
    await using panel = await openPanel(
      [
        notification("rtl"),
        notification("long", { reason: long }),
        notification("gone", { reason: long, projectName: long, readAt: NOW }),
      ],
      {
        width: 390,
        data: {
          threads: [
            makeCombThread("rtl", { title: "إصلاح الخطأ في الشريط الجانبي" }),
            makeCombThread("long", { title: long, project: { key: "laptop:long", label: long } }),
          ],
        },
      },
    );
    await panel.button("History").click();
    await expect.element(panel.rows()).toHaveLength(3);
    await expect.element(panel.screen.getByText(/إصلاح/)).toHaveAttribute("dir", "rtl");

    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    expect(panel.body().scrollWidth).toBe(panel.body().clientWidth);
    const right = (element: Element) => Math.round(element.getBoundingClientRect().right);
    const rows = [...panel.screen.container.querySelectorAll("li")];
    expect(new Set(rows.map((row) => right(row.querySelector("bdi + span")!))).size).toBe(1);
    const hint = panel.screen.getByText("Thread unavailable · Read").element();
    expect(right(hint)).toBeLessThanOrEqual(right(hint.closest("button")!));
  });
});

const spyActions = () =>
  ({
    open: vi.fn(),
    togglePinned: vi.fn(),
    markRead: vi.fn(),
    markUnread: vi.fn(),
  }) satisfies Partial<CombActions>;

type HeaderProps = ComponentProps<typeof ThreadHeader>;

/** What the header and the pane around it both take. */
const headerProps = (actions: Partial<CombActions>) =>
  ({
    data: makeCombData({ now: NOW }),
    actions: actions as CombActions,
    alerts: null,
    leftmost: false,
    back: null,
    focused: false,
    onFocus: vi.fn(),
    onSettle: vi.fn(),
    onSnooze: vi.fn(),
    onOpenThread: vi.fn(),
  }) satisfies Partial<HeaderProps>;

/**
 * Every overlay bottom hairline beside a header, as `line.bottom - header.bottom`.
 * Asserts the header and its wrapper draw no bottom border of their own.
 */
const hairlines = (container: Element) => {
  const offsets: Array<number> = [];
  for (const header of container.querySelectorAll("header")) {
    const headerBox = header.getBoundingClientRect();
    expect(getComputedStyle(header).borderBottomWidth).toBe("0px");
    const parent = header.parentElement;
    if (parent !== null) {
      if (parent !== container) {
        expect(getComputedStyle(parent).borderBottomWidth).toBe("0px");
      }
      for (const sibling of parent.children) {
        if (sibling === header) continue;
        const style = getComputedStyle(sibling);
        if (style.borderBottomWidth === "0px") continue;
        const box = sibling.getBoundingClientRect();
        expect(style.borderBottomWidth).toBe("1px");
        expect(style.pointerEvents).toBe("none");
        expect(sibling.getAttribute("aria-hidden")).toBe("true");
        expect([box.left, box.right]).toEqual([headerBox.left, headerBox.right]);
        offsets.push(box.bottom - headerBox.bottom);
      }
    }
  }
  return offsets;
};

describe("ThreadHeader", () => {
  it("names the thread and offers what can be done with it", async () => {
    await using stack = new AsyncDisposableStack();
    installAppCss(stack);
    await page.viewport(900, 700);
    const actions = spyActions();
    const thread = makeCombThread("lead", { title: "Lead thread", branch: "main", unread: true });
    const child = makeCombThread("child", { title: "Child agent", rootKey: thread.key });
    const props = {
      ...headerProps(actions),
      data: makeCombData({ now: NOW, threads: [child, thread] }),
    };
    const header = (overrides: Partial<HeaderProps> = {}) => (
      <CombProviders>
        <div className="flex w-full min-w-0 flex-col">
          <ThreadHeader {...props} thread={thread} {...overrides} />
        </div>
      </CombProviders>
    );
    const screen = stack.use(await render(header()));
    const button = (name: string) => screen.getByRole("button", { name, exact: true });

    await expect.element(screen.getByRole("heading", { name: "Lead thread" })).toBeVisible();
    await expect.element(screen.getByText("app · main · Codex · Model A")).toBeVisible();
    expect(hairlines(screen.container)).toEqual([0]);

    await button("2 agents").click();
    await page.getByRole("menuitem", { name: /Child agent/ }).click();
    expect(props.onOpenThread).toHaveBeenCalledWith(child.key);

    for (const [item, spy, args] of [
      [/^Pin/, actions.togglePinned, [thread]],
      [/^Mark as read/, actions.markRead, [thread]],
      [/^Open full thread/, actions.open, [thread]],
    ] as const) {
      await button("More").click();
      await page.getByRole("menuitem", { name: item }).click();
      expect(spy).toHaveBeenCalledExactlyOnceWith(...args);
    }

    await button("Focus").click();
    expect(props.onFocus).toHaveBeenCalledOnce();
    // The second click of a pair can land on the header of the next thread.
    await button("Settle").dblClick();
    expect(props.onSettle).toHaveBeenCalledExactlyOnceWith(thread);

    const snoozed = { ...thread, state: "snoozed", snoozedUntil: NOW + HOUR } as const;
    await screen.rerender(header({ thread: snoozed, focused: true }));
    await expect.element(screen.getByText(/^Snoozed until /)).toBeVisible();
    await expect.element(button("Show the list")).toBeVisible();
    await button("More").click();
    await page.getByRole("menuitem", { name: /^Wake/ }).click();
    expect(props.onSnooze).toHaveBeenCalledExactlyOnceWith(snoozed);

    await screen.rerender(header({ thread: { ...thread, state: "settled" }, onFocus: null }));
    await expect.element(button("Unsettle")).toBeVisible();
    await expect.element(button("Focus")).not.toBeInTheDocument();
  });
});

describe("DetailPane", () => {
  const pane = (props: Partial<ComponentProps<typeof DetailPane>>) => (
    <CombProviders>
      <div className="flex h-dvh w-full min-w-0 flex-col">
        <DetailPane
          {...headerProps({})}
          thread={null}
          picked={null}
          clicked={props.picked ?? null}
          overview={<p>Overview</p>}
          {...props}
        />
      </div>
    </CombProviders>
  );

  it("draws a line under the header of a missing thread, and none over the overview", async () => {
    await using stack = new AsyncDisposableStack();
    installAppCss(stack);
    await page.viewport(900, 700);
    const family = threadFamilies.familyAtom(LAPTOP, ThreadId.make("gone"));
    const setFamily = seedAtom(stack, family, AsyncResult.initial(true));
    const connection = environmentPresentations.connectionAtom(LAPTOP);
    const setConnection = seedAtom(stack, connection, { phase: "connected" });
    const screen = stack.use(await render(pane({ leftmost: true })));
    const headers = () => screen.container.querySelectorAll("header").length;
    await expect.element(screen.getByText("Overview")).toBeVisible();
    expect([headers(), hairlines(screen.container)]).toEqual([1, []]);
    await screen.rerender(pane({}));
    expect(headers()).toBe(0);

    const onBack = vi.fn();
    await screen.rerender(pane({ picked: "laptop:gone", back: { label: "Home", onBack } }));
    expect(hairlines(screen.container)).toEqual([0]);
    const onLeft = { picked: "laptop:gone", leftmost: true, back: { label: "Home", onBack } };
    await screen.rerender(pane(onLeft));
    expect(hairlines(screen.container)).toEqual([0]);
    const status = screen.getByRole("status");
    await expect.element(status).toMatchTextContent(/Loading the thread/);
    setFamily(AsyncResult.success({ snapshotSequence: 1, threads: [] }));
    await expect.element(status).toMatchTextContent(/This thread is not here/);
    setFamily(AsyncResult.failure(Cause.fail(new Error("no answer"))));
    await expect.element(status).toMatchTextContent(/This thread could not be loaded/);
    setConnection({ phase: "offline" });
    await expect.element(status).toMatchTextContent(/This environment is not connected/);
    await screen.getByRole("button", { name: "Go home" }).click();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("keeps the header over a chat that cannot be drawn, and recovers on the next thread", async () => {
    await using stack = new AsyncDisposableStack();
    const chatCrash = new Error("Simulated chat render failure");
    let threw = false;
    const originalError = console.error;
    // Suppress only calls carrying the simulated crash so unexpected errors still surface.
    using _errors = vi.spyOn(console, "error").mockImplementation((...args) => {
      const expected = args.some(
        (arg) =>
          arg === chatCrash ||
          (arg instanceof Error && arg.message === chatCrash.message) ||
          (typeof arg === "string" && arg.includes(chatCrash.message)),
      );
      if (!expected) originalError(...args);
    });
    const actions = spyActions();
    // Deterministically throw when the embedded chat reads this environment's shell state.
    const broken = EnvironmentId.make("broken");
    seedAtom(stack, environmentShell.stateValueAtom(broken), {
      get status(): never {
        threw = true;
        throw chatCrash;
      },
      get snapshot(): never {
        threw = true;
        throw chatCrash;
      },
    });
    const open = (environmentId: EnvironmentId) => {
      const threadId = ThreadId.make("thread");
      const thread = makeCombThread(`On ${environmentId}`, { ref: { environmentId, threadId } });
      return pane({ thread, picked: thread.key, actions: actions as unknown as CombActions });
    };
    const screen = stack.use(await render(open(broken)));
    expect(threw).toBe(true);
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent(/This thread could not be shown here/);
    await expect.element(screen.getByRole("heading", { name: "On broken" })).toBeVisible();
    await screen.getByRole("button", { name: "Open full thread" }).click();
    expect(actions.open).toHaveBeenCalledOnce();

    await screen.rerender(open(LAPTOP));
    await expect.element(screen.getByRole("status")).toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  });
});

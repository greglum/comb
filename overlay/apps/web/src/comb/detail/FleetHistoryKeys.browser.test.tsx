import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act, render, type Screen } from "../../../test/render";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { makeThreadFixture } from "../../test-fixtures";
import { startWorkspaceFocusIn, workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  installAppCss,
  makeCombThread,
  mountComb,
  openCombThread,
  seedAtom,
  CombProviders,
  combOutline,
} from "../combHarness.browser";
import type { CombActions } from "../useCombActions";
import { familyRunsQuery, type RecordedRun } from "../rpc/familyTimeline";
import { historyAtom } from "../rpc/history";
import { emptyPosition, HistoryExplorer } from "./FleetHistory";
import { historyIndex, historyResults } from "./fleetHistoryModel";
import { readFleetMapView, setFleetMapView } from "./fleetMapView";

const NOW = Date.parse("2026-12-30T18:00:00.000Z");
const LAPTOP = EnvironmentId.make("laptop");

const shell = (id: string, account: string, minutesAgo: number, parent: string | null = null) =>
  makeThreadFixture({
    environmentId: LAPTOP,
    id: ThreadId.make(id),
    title: id,
    providerInstanceId: ProviderInstanceId.make(account),
    latestUserMessageAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
    lineage: {
      rootThreadId: ThreadId.make(parent ?? id),
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent: parent === null ? null : "subagent",
    },
  });
// Enough for account totals instead of threads. Three older ones belong to the second account.
const SHELLS = [
  ...Array.from({ length: 110 }, (_, i) => shell(`job-${i}`, "codex", i)),
  shell("old-0", "claude-1", 1_000),
  shell("old-1", "claude-1", 1_001, "old-0"),
  shell("old-2", "claude-1", 1_002, "old-0"),
];
const QUEUE = ["Queue one", "Queue two"].map((title, i) =>
  makeCombThread(`queue-${i}`, { title, state: "needsYou" }),
);

async function openHistory(stack: AsyncDisposableStack, viewport: readonly [number, number]) {
  // The app's own focus recovery, which would send a lost focus to the queue.
  stack.defer(startWorkspaceFocusIn(document));
  seedAtom(stack, historyAtom, {
    shells: new Map(
      SHELLS.map((each) => [scopedThreadKey({ environmentId: LAPTOP, threadId: each.id }), each]),
    ),
    moved: new Map(),
    titles: new Map(),
    loading: false,
    failed: false,
    // Only counted here, as one connected machine.
    inputs: [{}],
  });
  const toggleSettled = vi.fn(async () => true);
  // Not touched by anything here, except that no key may ever settle a queue thread.
  const actions = new Proxy({ toggleSettled } as unknown as CombActions, {
    get: (own, name) => Reflect.get(own, name) ?? vi.fn(),
  });
  setFleetMapView({
    tab: "map",
    scope: "history",
    historyPosition: emptyPosition,
    historyTrail: [],
  });
  const { screen } = await mountComb(stack, {
    data: { threads: QUEUE, now: NOW },
    actions,
    viewport,
    className: "h-dvh",
    wrap: (harness) => <div {...workspaceAreaProps("comb", 1)}>{harness}</div>,
  });
  return { screen, toggleSettled };
}

const list = (screen: Screen) => screen.getByRole("group", { name: "Threads", exact: true });

describe("History from the keyboard", () => {
  it("keeps the focus in History on the way down and returns it to its row on the way up", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen, toggleSettled } = await openHistory(stack, [1400, 900]);
    const row = () => screen.getByRole("button", { name: /^claude-1/ });
    await expect.element(row()).toBeVisible();

    (row().element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("claude-1 › Threads")).toBeVisible();
    await expect.element(list(screen)).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}e");
    expect(openCombThread(screen)).toBeNull();
    expect(toggleSettled).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: /^old-0/ }).click();
    const family = () => screen.getByRole("button", { name: "View family" });
    (family().element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Family › old-0")).toBeVisible();
    await expect.element(list(screen)).toHaveFocus();

    // The picked thread goes first, then one level at a time.
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByText("Family › old-0")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(family()).toHaveFocus();
    await userEvent.keyboard("{Escape}{Escape}");
    await expect.element(row()).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(row()).toHaveFocus();
  });

  it("keeps each level's own camera when the level changes while the map still moves", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await openHistory(stack, [1400, 900]);
    const map = screen.getByRole("listbox", { name: "Fleet map constellation" });
    const panThenPress = async (name: string) => {
      await expect.element(map).toBeVisible();
      // A wheel says nothing of its end, so the map still moves when the button is pressed.
      await act(() => {
        map
          .element()
          .querySelector("canvas")!
          .dispatchEvent(new WheelEvent("wheel", { deltaX: 40, cancelable: true }));
        (screen.getByRole("button", { name, exact: true }).element() as HTMLElement).click();
      });
    };
    const leave = () => act(() => setFleetMapView({ tab: "overview" }));
    const comeBack = () => act(() => setFleetMapView({ tab: "map" }));

    await panThenPress("Show threads");
    await leave();
    const { historyPosition, historyTrail } = readFleetMapView();
    expect(historyPosition?.camera).toBeNull();
    const top = historyTrail?.[0]?.camera;
    expect(top).toMatchObject({ x: expect.any(Number) });

    await comeBack();
    await panThenPress("Back");
    await leave();
    expect(readFleetMapView().historyPosition?.camera).toEqual(top);

    await comeBack();
    await screen.getByRole("button", { name: /^claude-1/ }).click();
    await screen.getByRole("button", { name: /^old-0/ }).click();
    await screen.getByRole("button", { name: "View family" }).click();
    const pannedTo = async (press: string) => {
      await panThenPress(press);
      await leave();
      const x = readFleetMapView().historyPosition!.camera!.x;
      await comeBack();
      return x;
    };
    const start = await pannedTo("Map");
    // The pan before the timeline counts too, so this one ends two pans on.
    await panThenPress("Timeline");
    await screen.getByRole("button", { name: "Map", exact: true }).click();
    const end = await pannedTo("Map");
    expect(end - start).toBeCloseTo(2 * ((await pannedTo("Map")) - end));
  });

  it("clears a search before it goes back, and leaves the queue's filter alone", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await openHistory(stack, [1400, 900]);
    await screen
      .getByRole("button", { name: /^Needs you: 2/ })
      .first()
      .click();
    await screen.getByRole("button", { name: "Show threads" }).click();
    await expect.element(screen.getByText("Threads", { exact: true })).toBeVisible();

    await userEvent.keyboard("/");
    const search = screen.getByRole("searchbox", { name: "Search history" });
    await expect.element(search).toHaveFocus();
    await userEvent.keyboard("job/1");
    await expect.element(search).toHaveValue("job/1");
    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    await expect.element(screen.getByText("Threads", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("button", { name: "Show threads" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(
      screen
        .getByRole("button", { name: /^Needs you: 2/ })
        .first()
        .element().ariaPressed,
    ).toBe("true");
  });

  it("dismisses the filter menu with the first Escape only", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await openHistory(stack, [1400, 900]);
    await screen.getByRole("button", { name: "Show threads" }).click();
    await screen.getByRole("button", { name: "Filter", exact: true }).click();
    await expect.element(screen.getByRole("menuitem", { name: "Saved views" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("menuitem", { name: "Saved views" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("Threads", { exact: true })).toBeVisible();
  });

  it("comes back to the same level after another tab or a queue thread", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await openHistory(stack, [1400, 900]);
    await screen.getByRole("button", { name: /^claude-1/ }).click();
    await screen.getByRole("button", { name: /^old-1/ }).click();
    await screen.getByRole("button", { name: "Overview", exact: true }).click();
    await screen.getByRole("button", { name: "Fleet map", exact: true }).click();
    const picked = screen.getByRole("button", { name: /^old-1/, pressed: true });
    await expect.element(picked).toBeVisible();

    await combOutline(screen)
      .row(/Queue one/)
      .click();
    await expect.poll(() => openCombThread(screen)).not.toBeNull();
    combOutline(screen).focusTree();
    await userEvent.keyboard("{Escape}");
    await expect.element(picked).toBeVisible();
    await expect.element(screen.getByText("claude-1 › Threads")).toBeVisible();
  });

  it("does not drop the focus when paging ends or a filter goes", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await openHistory(stack, [1400, 900]);
    await screen.getByRole("button", { name: "Show threads" }).click();
    (screen.getByRole("button", { name: "Next threads" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("97–113 of 113")).toBeVisible();
    await expect.element(list(screen)).toHaveFocus();
  });
});

describe("History where it is narrow", () => {
  const view = (screen: Screen, name: string) =>
    screen.getByRole("group", { name: "History view" }).getByRole("button", { name });
  const details = (screen: Screen) => screen.getByRole("group", { name: "Thread details" });
  const map = (screen: Screen) => screen.getByRole("listbox", { name: "Fleet map constellation" });
  const search = (screen: Screen) => screen.getByRole("searchbox", { name: "Search history" });
  const job = (screen: Screen, n: number) =>
    screen.getByRole("button", { name: new RegExp(`^job-${n}\\D`) });

  /** At 360px the queue has the page to itself until Comb's home is opened. */
  async function openPhone(stack: AsyncDisposableStack) {
    const { screen } = await openHistory(stack, [360, 740]);
    await screen.getByRole("button", { name: "Comb home" }).click();
    await screen.getByRole("button", { name: /^codex/ }).click();
    await expect.element(screen.getByText("codex › Projects")).toBeVisible();
    await screen.getByRole("button", { name: /^No project/ }).click();
    await expect.element(job(screen, 0)).toBeVisible();
    return screen;
  }

  it("has room for the list, and keeps its place while the map or a thread is up", async () => {
    await using stack = new AsyncDisposableStack();
    const screen = await openPhone(stack);
    const rows = list(screen).element() as HTMLElement;
    const shown = rows.getBoundingClientRect();
    const whole = [...rows.children].filter((each) => {
      const { top, bottom } = each.getBoundingClientRect();
      return top >= shown.top && bottom <= shown.bottom;
    });
    expect(whole.length).toBeGreaterThanOrEqual(4);
    expect(shown.right).toBeLessThanOrEqual(360);

    await search(screen).fill("job");
    await expect.element(job(screen, 30)).toBeInTheDocument();
    await job(screen, 30).click();
    await expect.element(details(screen)).toHaveFocus();
    expect(rows.checkVisibility({ visibilityProperty: true })).toBe(false);
    const { scrollTop } = rows;
    expect(scrollTop).toBeGreaterThan(0);
    await screen.getByRole("button", { name: "All threads" }).click();
    await expect.element(job(screen, 30)).toHaveFocus();
    expect(rows.scrollTop).toBe(scrollTop);

    await view(screen, "Map").click();
    await expect.element(map(screen)).toBeVisible();
    expect(rows.checkVisibility({ visibilityProperty: true })).toBe(false);
    (map(screen).element() as HTMLElement).focus();
    await userEvent.keyboard("+");
    await view(screen, "List").click();
    await expect.element(job(screen, 30)).toBeVisible();
    expect(job(screen, 30).element().ariaPressed).toBe("true");
    expect(rows.scrollTop).toBe(scrollTop);
    await expect.element(search(screen)).toHaveValue("job");
    await expect.element(screen.getByRole("button", { name: "Back", exact: true })).toBeVisible();

    await view(screen, "Map").click();
    await screen.getByRole("button", { name: "Overview", exact: true }).click();
    // A map that had fitted itself again would have no camera of its own to save.
    expect(readFleetMapView().historyPosition).toMatchObject({
      pane: "map",
      query: "job",
      camera: { scale: expect.any(Number) },
    });
  });

  it("goes from a thread on the map to its details, and by keyboard back to its row", async () => {
    await using stack = new AsyncDisposableStack();
    const screen = await openPhone(stack);
    await search(screen).fill("job-7");
    await expect.element(job(screen, 70)).toBeVisible();
    await expect.element(job(screen, 1)).not.toBeInTheDocument();
    await view(screen, "Map").click();
    (map(screen).element() as HTMLElement).focus();
    const active = () =>
      document.getElementById(map(screen).element().getAttribute("aria-activedescendant") ?? "")
        ?.textContent ?? "";
    await userEvent.keyboard("{ArrowDown}");
    for (let i = 0; i < 12 && !active().startsWith("job"); i += 1)
      await userEvent.keyboard(i % 2 ? "{ArrowRight}" : "{ArrowUp}");
    const picked = active().split(",")[0]!;
    expect(picked).toMatch(/^job-7/);
    await userEvent.keyboard("{Enter}");
    // The map stays up, so that a double click can still open the thread.
    await expect.element(map(screen)).toHaveFocus();
    const toDetails = screen.getByRole("button", { name: "Details", exact: true });
    (toDetails.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(details(screen)).toHaveFocus();
    await expect.element(details(screen).getByText(picked, { exact: true })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("button", { name: new RegExp(`^${picked}\\D`) }))
      .toHaveFocus();
  });

  it("shows both at 720px and one at 719px, with the same thread and search", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await openHistory(stack, [1400, 740]);
    await screen.getByRole("button", { name: /^claude-1/ }).click();
    await search(screen).fill("old");
    await screen.getByRole("button", { name: /^old-1/ }).click();
    const history = () => screen.getByRole("region", { name: "Fleet history" }).element();
    const rest = 1400 - history().clientWidth;

    await page.viewport(rest + 720, 740);
    await expect.poll(() => history().clientWidth).toBe(720);
    await expect.element(map(screen)).toBeVisible();
    await expect.element(list(screen)).toBeVisible();
    await expect.element(details(screen)).toBeVisible();
    expect(view(screen, "Map").elements()).toHaveLength(0);

    await page.viewport(rest + 719, 740);
    await expect.poll(() => history().clientWidth).toBe(719);
    await expect.element(details(screen)).toBeVisible();
    expect(list(screen).elements()).toHaveLength(0);
    expect(map(screen).elements()).toHaveLength(0);
    await expect.element(search(screen)).toHaveValue("old");
    await screen.getByRole("button", { name: "View family" }).click();
    await expect.element(list(screen)).toBeVisible();
    await view(screen, "Timeline").click();
    await expect.element(screen.getByRole("region", { name: "Family timeline" })).toBeVisible();
    await view(screen, "List").click();
    await expect.element(list(screen)).toBeVisible();
    await expect.element(screen.getByText(/^Last activity/)).toBeVisible();
  });

  /** Tabs on through History, and gives what had the focus on the way. */
  async function tabThrough(screen: Screen) {
    const root = screen.getByRole("region", { name: "Fleet history" }).element();
    const stops: DOMRect[] = [];
    while (root.contains(document.activeElement) && stops.length < 30) {
      stops.push(document.activeElement!.getBoundingClientRect());
      await userEvent.keyboard("{Tab}");
    }
    return stops;
  }

  it("moves by Tab in the order it is drawn, narrow and wide", async () => {
    await using stack = new AsyncDisposableStack();
    const screen = await openPhone(stack);
    const scopes = screen.getByRole("button", { name: "History", exact: true });
    await view(screen, "Map").click();
    const mapBox = map(screen).element().getBoundingClientRect();
    (scopes.element() as HTMLElement).focus();
    const narrow = (await tabThrough(screen)).map(({ top }) => Math.round(top));
    expect(narrow.length).toBeGreaterThan(8);
    expect(narrow).toContain(Math.round(mapBox.top));
    // Controls of one row differ by a few pixels.
    for (const [i, top] of narrow.entries()) expect(top).toBeGreaterThan((narrow[i - 1] ?? 0) - 16);

    await page.viewport(1400, 740);
    // The queue comes back beside it a render later, and moves it over.
    await expect.element(combOutline(screen).tree).toBeVisible();
    await expect.element(list(screen)).toBeVisible();
    const side = list(screen).element().getBoundingClientRect().left;
    (scopes.element() as HTMLElement).focus();
    const wide = (await tabThrough(screen)).slice(0, 12);
    const firstAside = wide.findIndex(({ left }) => left >= side);
    const main = wide.slice(0, firstAside).map(({ top }) => top);
    expect(main.length).toBeGreaterThan(4);
    expect(main).toContain(map(screen).element().getBoundingClientRect().top);
    expect(wide.slice(firstAside).every(({ left }) => left >= side)).toBe(true);
    for (const [i, top] of main.entries()) expect(top).toBeGreaterThan((main[i - 1] ?? 0) - 16);
  });

  it("keeps the focus in History when the width alone hides what has it", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await openHistory(stack, [1400, 740]);
    await screen.getByRole("button", { name: /^claude-1/ }).click();
    const root = screen.getByRole("region", { name: "Fleet history" }).element();
    const rest = 1400 - root.clientWidth;
    const resize = async (width: number) => {
      await page.viewport(rest + width, 740);
      await expect.poll(() => root.clientWidth).toBe(width);
    };
    const focus = (target: { element(): Element }) => (target.element() as HTMLElement).focus();
    const old = (n: number) => screen.getByRole("button", { name: new RegExp(`^old-${n}\\D`) });
    /** A trip to the browser and back, after which the app's own recovery has run. */
    const settled = () => userEvent.keyboard("{Shift}");

    await resize(720);
    focus(map(screen));
    await resize(719);
    await expect.element(list(screen)).toHaveFocus();
    await settled();
    await expect.element(list(screen)).toHaveFocus();

    focus(view(screen, "List"));
    await resize(720);
    await settled();
    await expect.element(list(screen)).toHaveFocus();

    await old(1).click();
    await expect.element(old(1)).toHaveFocus();
    await resize(719);
    await settled();
    await expect.element(details(screen)).toHaveFocus();
    focus(screen.getByRole("button", { name: "All threads" }));
    await resize(720);
    await settled();
    await expect.element(list(screen)).toHaveFocus();

    await screen.getByRole("button", { name: "View family" }).click();
    const familyView = screen.getByRole("group", { name: "Family view" });
    await familyView.getByRole("button", { name: "Timeline" }).click();
    await resize(719);
    await settled();
    await expect.element(screen.getByRole("region", { name: "Family timeline" })).toHaveFocus();

    // What stays in sight keeps the focus, and so does the queue.
    await resize(720);
    focus(search(screen));
    await resize(719);
    await settled();
    await expect.element(search(screen)).toHaveFocus();
    combOutline(screen).focusTree();
    await resize(720);
    await settled();
    await expect.element(combOutline(screen).tree).toHaveFocus();
    await resize(719);
    await settled();
    await expect.element(combOutline(screen).tree).toHaveFocus();
  });

  it("has the dates again on the way from a family's timeline to its list", async () => {
    await using stack = new AsyncDisposableStack();
    const at = NOW - 60_000;
    const run = { id: "run", ordinal: 1, accountId: "claude-1", model: "m", status: "completed" };
    const times = { requestedAt: at, startedAt: at, completedAt: NOW, checkedAt: NOW };
    const links = { limitOf: null, restartOf: null, resumeOf: null };
    // Only building the timeline asks what a run continues.
    let builds = 0;
    for (const id of ["old-0", "old-1", "old-2"]) {
      const query = familyRunsQuery({ environmentId: LAPTOP, input: ThreadId.make(id) });
      const recorded = { ...run, ...times, ...links };
      if (id === "old-2")
        Object.defineProperty(recorded, "resumeOf", {
          get: () => {
            builds += 1;
            return null;
          },
        });
      seedAtom(stack, query, AsyncResult.success([recorded as unknown as RecordedRun]));
    }
    const { screen } = await openHistory(stack, [360, 740]);
    await screen.getByRole("button", { name: "Comb home" }).click();
    await screen.getByRole("button", { name: /^claude-1/ }).click();
    await screen.getByRole("button", { name: /^old-1/ }).click();
    await screen.getByRole("button", { name: "View family" }).click();
    await view(screen, "Timeline").click();
    const timeline = screen.getByRole("region", { name: "Family timeline" });
    const dates = screen.getByText(/^Last activity/);
    await expect.element(timeline).toBeVisible();
    expect(dates.elements()).toHaveLength(0);
    builds = 0;
    await search(screen).fill("old");
    await expect.poll(() => builds).toBe(1);
    await timeline.getByRole("button", { name: /old-2/ }).first().click();
    await expect.element(details(screen)).toHaveFocus();
    expect(builds).toBe(1);
    await expect.element(dates).toBeVisible();
    await screen.getByRole("button", { name: "All threads" }).click();
    await expect.element(screen.getByRole("button", { name: /^old-2/ })).toHaveFocus();
    await expect.element(dates).toBeVisible();
    await expect.element(screen.getByRole("slider", { name: "Start date" })).toBeInTheDocument();
  });
});

describe("History with many threads", () => {
  // The one account is looked up for the map, and in groups for its row too.
  it.each([
    { list: "groups", capacities: 2 },
    { list: "threads", capacities: 1 },
  ])("redoes only what changed, with $list listed", async ({ list, capacities }) => {
    await using stack = new AsyncDisposableStack();
    installAppCss(stack);
    const work = { sorts: 0, filters: 0, capacities: 0 };
    // Only building the index goes through every thread, and only filtering asks for a branch.
    class Counted<T> extends Array<T> {
      static override get [Symbol.species]() {
        return Array;
      }
      override [Symbol.iterator]() {
        work.sorts += 1;
        return super[Symbol.iterator]();
      }
    }
    const threads = Counted.from({ length: 300 }, (_, i) =>
      makeCombThread(`job-${i}`, {
        title: `job-${i} ${"z".repeat(i / 50)}`,
        state: "quiet",
        activityAt: NOW - i,
      }),
    );
    Object.defineProperty(threads[299], "branch", {
      enumerable: true,
      get: () => {
        work.filters += 1;
        return "main";
      },
    });
    const capacityOf = () => {
      work.capacities += 1;
      return null;
    };
    const workOf = async (act: () => Promise<unknown>) => {
      Object.assign(work, { sorts: 0, filters: 0, capacities: 0 });
      await act();
      return { ...work };
    };
    setFleetMapView({
      tab: "map",
      scope: "history",
      historyPosition: { ...emptyPosition, detail: list === "threads" },
      historyTrail: [],
    });
    await page.viewport(1100, 800);
    const screen = stack.use(
      await render(
        <CombProviders>
          <div className="flex h-screen w-screen">
            <HistoryExplorer
              threads={threads}
              capacityOf={capacityOf}
              now={NOW}
              loading={false}
              failed={false}
              connected={1}
              refresh={vi.fn()}
              onOpen={vi.fn()}
            />
          </div>
        </CombProviders>,
      ),
    );
    const status = (found: number) =>
      screen.getByText(list === "threads" ? `1–96 of ${found}` : `${found} threads`, {
        exact: true,
      });
    await expect.element(status(300)).toBeVisible();
    if (list === "threads") {
      const row = screen.getByRole("button", { name: /^job-3\D/ });
      expect(
        await workOf(async () => {
          await row.click();
          await expect.element(screen.getByRole("group", { name: "Thread details" })).toBeVisible();
        }),
      ).toEqual({ sorts: 0, filters: 0, capacities: 0 });
    }
    const index = historyIndex(threads, NOW);
    // Each finds fewer, and leaves the counted thread past the first page, which would read it too.
    for (const query of ["z", "zz", "zzz"]) {
      let found = 0;
      const { filters } = await workOf(async () => {
        found = historyResults(index, null, {}, query, null).matches.length;
      });
      expect(filters).toBeGreaterThan(0);
      expect(
        await workOf(async () => {
          await screen.getByLabelText("Search history").click();
          await userEvent.keyboard(`{End}${query.at(-1)}`);
          await expect.element(status(found)).toBeVisible();
        }),
      ).toEqual({ sorts: 0, filters, capacities });
    }
  });
});

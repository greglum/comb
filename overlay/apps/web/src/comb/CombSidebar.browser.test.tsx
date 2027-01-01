import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import { CLOSED_THREAD_FIND, useThreadFindStore } from "../components/chat/threadFindStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { projectEnvironment } from "../state/projects";
import { environmentSession } from "../state/session";
import { environmentThreadShells } from "../state/threads";
import { makeThreadFixture } from "../test-fixtures";
import {
  makeCombProject,
  makeCombThread,
  mountComb,
  type CombHarnessProps,
  openCombThread,
  seedAtom,
  combOutline,
} from "./combHarness.browser";
import { readFleetMapView, setFleetMapView } from "./detail/fleetMapView";
import { freeTextOf } from "./query";
import type { CombFilter, CombState, CombThread } from "./types";
import type { CombActions } from "./useCombActions";

// Read once, when `fleetProviders` loads. It counts only for a primary machine, which most tests lack.
vi.hoisted(() => vi.stubEnv("VITE_T3_COMB_REPO", "/repos/app"));

const LAPTOP = EnvironmentId.make("laptop");

const thread = (id: string, project: string, state: CombState = "needsYou") =>
  makeCombThread(id, { state, project: { key: `laptop:${project}`, label: project } });

const PROJECTS = [makeCombProject("app"), makeCombProject("site")];
const THREADS = [
  thread("a1", "app"),
  thread("a2", "app"),
  thread("a3", "app"),
  thread("s1", "site", "quiet"),
];

type Spy = ReturnType<typeof vi.fn<(...args: ReadonlyArray<unknown>) => unknown>>;
type Spies = { [Key in keyof CombActions]: Spy };

async function openComb({
  filters = [],
  threads = THREADS,
  viewport = 1400,
  inApp = false,
  ...harness
}: {
  filters?: ReadonlyArray<CombFilter>;
  threads?: ReadonlyArray<CombThread>;
  viewport?: number;
  /** Reads the app's own atoms, where a test has put its answers. */
  inApp?: boolean;
} & Pick<CombHarnessProps, "path" | "globalSearch"> = {}) {
  await using stack = new AsyncDisposableStack();
  const spies: Spies = {
    open: vi.fn(),
    composeTarget: vi.fn(async () => true),
    openFullDraft: vi.fn(async () => ({ ok: false, reason: "stub", keptText: true })),
    openProjectPicker: vi.fn(),
    toggleSettled: vi.fn(),
    toggleSnoozed: vi.fn(),
    snoozeUntil: vi.fn(),
    wake: vi.fn(async () => true),
    togglePinned: vi.fn(),
    markRead: vi.fn(),
    markUnread: vi.fn(),
    markAllRead: vi.fn(),
  };
  const leave =
    (spy: Spy, state: CombState) =>
    async (each: CombThread, ...rest: ReadonlyArray<unknown>) => {
      // The spy stands for the server: `false` refuses at once, a promise replies later.
      const reply = spy(each.title, ...rest);
      if (reply === false) return false;
      const show = (next: CombState) =>
        setThreads((all) =>
          all.map((one) => (one.key === each.key ? { ...one, state: next } : one)),
        );
      show(state);
      const done = (await reply) !== false;
      if (!done) show(each.state);
      return done;
    };
  const actions = {
    ...spies,
    toggleSettled: leave(spies.toggleSettled, "settled"),
    toggleSnoozed: leave(spies.toggleSnoozed, "snoozed"),
  } as unknown as CombActions;
  const { screen, setThreads } = await mountComb(stack, {
    data: { threads, projects: PROJECTS },
    actions,
    cut: { filters },
    viewport: [viewport, 900],
    className: "h-150",
    ...harness,
    appRegistry: inApp,
    wrap: (harness) => (
      <RegistryProvider
        // What the app knows of each thread itself, which says whether it can be snoozed.
        initialValues={threads.map(({ ref }) => [
          environmentThreadShells.quietThreadShellAtom(ref),
          makeThreadFixture({ environmentId: ref.environmentId, id: ref.threadId }),
        ])}
      >
        {harness}
      </RegistryProvider>
    ),
  });
  const outline = combOutline(screen);
  await expect.element(outline.tree).toBeVisible();
  const owned = stack.move();
  return {
    ...outline,
    screen,
    spies,
    detail: () => screen.getByRole("group", { name: "Thread", exact: true }),
    openThread: () => openCombThread(screen),
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

type ReadFile = typeof projectEnvironment.readFile;

const CHECKED_AT = "2026-12-30T18:00:00.000Z";
const GITHUB_FILES: Readonly<Record<string, unknown>> = {
  "agent/github-inbox.json": {
    version: 1,
    checkedAt: CHECKED_AT,
    pollIntervalSec: 60,
    hasMore: false,
    staleReason: null,
    items: [
      {
        id: "1",
        repo: "example/app",
        kind: "Issue",
        number: 1,
        title: "Private title",
        reason: "mention",
        updatedAt: CHECKED_AT,
        htmlUrl: "https://github.com/example/app/issues/1",
      },
    ],
  },
  "agent/github-profile.json": {
    version: 2,
    checkedAt: CHECKED_AT,
    pollIntervalSec: 900,
    staleReason: null,
    login: "example",
    profileUrl: "https://github.com/example",
    calendar: Array.from({ length: 364 }, (_, index) => ({
      date: new Date(Date.parse(CHECKED_AT) - (363 - index) * 864e5).toISOString().slice(0, 10),
      count: 0,
    })),
    stats: {
      commits: 0,
      prs: 0,
      reviews: 0,
      issues: 0,
      totalContributions: 0,
      mergedPrsTotal: 0,
      externalMergedPrs: 0,
      distinctExternalRepos: 0,
      distinctExternalReposExact: true,
      currentStreak: 0,
      bestStreak: 0,
      activeToday: false,
    },
    shipping: {
      openTotal: 0,
      openPublic: 0,
      mergedPublic: 0,
      openSampled: 0,
      openBefore: 0,
      repoCount: 0,
      weeks: Array.from({ length: 12 }, (_, index) => ({
        startDate: new Date(Date.parse(CHECKED_AT) - (83 - index * 7) * 864e5)
          .toISOString()
          .slice(0, 10),
        merged: 0,
        sampled: 0,
        repos: 0,
        stillOpen: 0,
      })),
      repos: [],
    },
  },
};

/** Lets Home read both GitHub files, each only once the test answers. */
function holdGithubReads(stack: AsyncDisposableStack) {
  const held: Array<() => void> = [];
  stack.use(vi.spyOn(projectEnvironment, "readFile")).mockImplementation((({
    input: { relativePath },
  }: Parameters<ReadFile>[0]) => {
    const contents = JSON.stringify(GITHUB_FILES[relativePath]);
    const read = Effect.promise(() => new Promise<void>((resolve) => void held.push(resolve))).pipe(
      Effect.as({ relativePath, contents, byteLength: contents.length, truncated: false }),
    );
    return Atom.make(read);
  }) as unknown as ReadFile);
  stack.defer(() => appAtomRegistry.refresh(primaryEnvironmentIdAtom));
  // Stays put when the app looks for a machine of its own, which a seeded value would not.
  stack.use(vi.spyOn(primaryEnvironmentIdAtom, "read")).mockReturnValue(LAPTOP);
  appAtomRegistry.refresh(primaryEnvironmentIdAtom);
  const session = (allowed: boolean) =>
    AsyncResult.success({
      authenticated: true,
      permissions: ["orchestration:operate", ...(allowed ? ["filesystem:read"] : [])],
    });
  const setSession = seedAtom(stack, environmentSession.sessionStateAtom(LAPTOP), session(false));
  return {
    allowReads: (allowed: boolean) => setSession(session(allowed)),
    /** Waits for a read of each file to be on its way. */
    reading: () => vi.waitFor(() => expect(held).toHaveLength(2)),
    answer: () => held.splice(0).forEach((resolve) => resolve()),
  };
}

/** Two real clicks where the element is now, whatever moves under the pointer in between. */
async function doubleClickInPlace(target: Locator) {
  await expect.element(target).toBeVisible();
  const box = target.element().getBoundingClientRect();
  const body = document.body.getBoundingClientRect();
  await userEvent.dblClick(document.body, {
    // As far apart as by hand, so the row that moved up shows its actions in between.
    delay: 80,
    position: {
      x: box.left + box.width / 2 - body.left,
      y: box.top + box.height / 2 - body.top,
    },
  });
}

const lastTarget = (spies: Spies) => spies.composeTarget.mock.lastCall?.[0];

describe("Comb keys", () => {
  it("starts a thread where the keys are, and never from a cursor left behind", async () => {
    await using comb = await openComb();
    comb.focusTree();
    await userEvent.keyboard("{End}");
    await vi.waitFor(() => expect(comb.cursor()).toContain("site"));
    await userEvent.keyboard("n");
    expect(lastTarget(comb.spies)).toMatchObject({ projectRef: { projectId: "site" } });

    // The cursor goes back to the heading of `site`, but the user works in an `app` thread now.
    await comb.row(/a2/).click();
    await vi.waitFor(() => expect(comb.openThread()).toBe("laptop:a2"));
    comb.focusTree();
    await userEvent.keyboard("{End}");
    await vi.waitFor(() => expect(comb.cursor()).toContain("site"));
    expect(comb.openThread()).toBe("laptop:a2");
    (comb.detail().element() as HTMLElement).focus();
    await userEvent.keyboard("n");
    expect(lastTarget(comb.spies)).toMatchObject({ projectRef: { projectId: "app" } });

    await userEvent.keyboard("{Shift>}N{/Shift}");
    expect(comb.spies.openProjectPicker).toHaveBeenCalledOnce();
    expect(comb.spies.composeTarget).toHaveBeenCalledTimes(2);
  });

  it("opens the display menu on G, but not while typing, and Escape keeps the filters", async () => {
    await using comb = await openComb({
      filters: [{ dimension: "project", keys: ["laptop:app"] }],
    });
    await comb.screen.getByRole("combobox", { name: "Search or filter threads" }).click();
    await userEvent.keyboard("gn");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    expect(comb.spies.composeTarget).not.toHaveBeenCalled();
    await userEvent.clear(comb.screen.getByRole("combobox", { name: "Search or filter threads" }));
    await userEvent.keyboard("{Escape}");
    // The keys are the suggestions' until those have faded out.
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="popover-popup"]')).toBeNull(),
    );

    comb.focusTree();
    await userEvent.keyboard("g");
    await expect.element(page.getByRole("menu")).toBeVisible();
    // The menu keeps the keys.
    await userEvent.keyboard("n");
    expect(comb.spies.composeTarget).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}{Escape}");
    await expect.element(comb.row(/a1/)).toBeVisible();
    await expect.element(comb.row(/s1|site/)).not.toBeInTheDocument();
  });
});

describe("Comb outline", () => {
  it("moves on before the server replies, so each E takes another thread", async () => {
    await using comb = await openComb();
    const replies: Array<(done: boolean) => void> = [];
    comb.spies.toggleSettled.mockReturnValueOnce(false);
    await comb.row(/a1/).click();
    await userEvent.keyboard("e");
    expect(comb.spies.toggleSettled).toHaveBeenCalledOnce();
    expect(comb.openThread()).toBe("laptop:a1");

    comb.spies.toggleSettled.mockImplementation(
      () => new Promise<boolean>((resolve) => replies.push(resolve)),
    );
    await userEvent.keyboard("e");
    await vi.waitFor(() => expect(comb.openThread()).toBe("laptop:a2"));
    await userEvent.keyboard("e");
    await vi.waitFor(() => expect(comb.openThread()).toBe("laptop:a3"));
    expect(comb.spies.toggleSettled.mock.calls).toEqual([["a1"], ["a1"], ["a2"]]);

    // Neither a late success nor a late failure moves the user again.
    replies[1]!(true);
    replies[0]!(false);
    await expect.element(comb.row(/a1/)).toBeVisible();
    expect(comb.openThread()).toBe("laptop:a3");
    expect(comb.cursor()).toContain("a3");

    // Escape closes the thread and leaves the keys on its row.
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(comb.openThread()).toBe(null));
    expect(comb.cursor()).toContain("a3");
  });

  it("settles one thread on a double click, though the next one moves under it", async () => {
    await using comb = await openComb({
      threads: ["a1", "a2", "a3", "a4", "a5"].map((id) => thread(id, "app")),
    });
    const settled = () => comb.spies.toggleSettled.mock.calls.flat();
    await doubleClickInPlace(page.getByRole("button", { name: "Settle a1", exact: true }));
    expect(settled()).toEqual(["a1"]);

    await comb.row(/a2/).hover();
    const rowSettle = { name: "Settle", exact: true, includeHidden: true };
    await doubleClickInPlace(page.getByRole("button", rowSettle).first());
    expect(settled()).toEqual(["a1", "a2"]);

    await comb.row(/a3/).click();
    await doubleClickInPlace(comb.detail().getByRole("button", { name: "Settle", exact: true }));
    expect(settled()).toEqual(["a1", "a2", "a3"]);
    await vi.waitFor(() => expect(comb.openThread()).toBe("laptop:a4"));

    // On a row itself it still opens the full page.
    expect(comb.spies.open).not.toHaveBeenCalled();
    await doubleClickInPlace(comb.row(/a5/));
    expect(comb.spies.open).toHaveBeenCalledOnce();
  });

  it.each([
    { key: "e", spy: "toggleSettled" },
    { key: "s", spy: "toggleSnoozed" },
  ] as const)("moves on after $key on a row that was regrouped", async ({ key, spy }) => {
    await using comb = await openComb();
    await comb.row(/a2/).click();
    await userEvent.keyboard("{Escape}g");
    await page.getByRole("menuitemradio", { name: "Account" }).click();
    await expect.element(comb.tree).toHaveAccessibleName("Inbox, grouped by Account");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    comb.focusTree();
    await userEvent.keyboard(key);
    await vi.waitFor(() => expect(comb.spies[spy]).toHaveBeenCalledWith("a2"));
    await vi.waitFor(() => expect(comb.cursor()).toContain("a3"));
    expect(comb.openThread()).toBe(null);
  });

  it("forgets what was closed in a search once that search is over", async () => {
    await using comb = await openComb();
    const search = comb.screen.getByRole("combobox", { name: "Search or filter threads" });
    await search.fill("app");
    await expect.element(comb.row(/^site/)).not.toBeInTheDocument();
    comb.focusTree();
    // The suggestions cover the rows and keep the keys until they have faded out.
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="popover-popup"]')).toBeNull(),
    );
    await userEvent.keyboard("{Home}{Enter}");
    await expect.element(comb.row(/^app/)).toHaveAttribute("aria-expanded", "false");
    await search.fill("");
    await expect.element(comb.row(/^app/)).toHaveAttribute("aria-expanded", "true");
    await search.fill("app");
    await expect.element(comb.row(/^site/)).not.toBeInTheDocument();
    await expect.element(comb.row(/^app/)).toHaveAttribute("aria-expanded", "true");
  });

  it("acts on a heading without folding it", async () => {
    await using comb = await openComb();
    const heading = comb.row(/^app/);
    await expect.element(heading).toHaveAccessibleName(/3 threads$/);
    await heading.hover();
    await page.getByRole("button", { name: "New thread in app", includeHidden: true }).click();
    expect(lastTarget(comb.spies)).toMatchObject({ projectRef: { projectId: "app" } });
    await expect.element(heading).toHaveAttribute("aria-expanded", "true");

    const only = { name: "Show only app", includeHidden: true };
    await page.getByRole("button", only).click();
    await expect.element(comb.row(/^site/)).not.toBeInTheDocument();
    await heading.hover();
    await page.getByRole("button", { name: "Clear Project filter", includeHidden: true }).click();
    await expect.element(comb.row(/^site/)).toBeVisible();
    await expect.element(heading).toHaveAttribute("aria-expanded", "true");
  });

  it("opens a row's menu from the pointer and from the keyboard", async () => {
    await using comb = await openComb();
    await comb.row(/a2/).click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Settle/ }).click();
    expect(comb.spies.toggleSettled).toHaveBeenCalledWith("a2");
    await vi.waitFor(() => expect(comb.cursor()).toContain("a3"));

    await userEvent.keyboard("{Home}{Shift>}{F10}{/Shift}");
    await expect.element(page.getByRole("menuitem", { name: "New thread in app" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Collapse", exact: true }).click();
    await expect.element(comb.row(/^app/)).toHaveAttribute("aria-expanded", "false");
    await expect.element(comb.row(/^app/)).toHaveAccessibleName(/2 threads$/);
  });
});

it.each(["the map", "its tab"])("searches the narrow Fleet map on slash from %s", async (from) => {
  await using stack = new AsyncDisposableStack();
  const view = readFleetMapView();
  stack.defer(() => setFleetMapView(view));
  setFleetMapView({ tab: "overview" });
  const { screen } = stack.use(await openComb({ viewport: 390 }));
  await screen.getByRole("button", { name: "Comb home" }).click();
  await screen.getByRole("button", { name: "Fleet map", exact: true }).click();
  const map = screen.getByRole("listbox", { name: "Fleet map constellation" });
  await expect.element(map).toBeVisible();
  if (from === "the map") (map.element() as HTMLElement).focus();
  using select = vi.spyOn(HTMLInputElement.prototype, "select");

  await userEvent.keyboard("/");
  const search = screen.getByRole("combobox", { name: "Search nodes" });
  await expect.element(search).toHaveFocus();
  expect(select).toHaveBeenCalledOnce();

  await userEvent.keyboard("/");
  await expect.element(search).toHaveValue("/");
  expect(select).toHaveBeenCalledOnce();

  await search.fill("a1");
  await userEvent.keyboard("{Enter}");
  const preview = screen.getByRole("complementary", { name: "Thread preview" });
  await expect.element(preview).toBeVisible();
  const chat = preview.element().querySelector<HTMLElement>("[data-comb-chat][tabindex]");
  expect(chat).not.toBeNull();
  chat?.focus();
  expect(document.activeElement).toBe(chat);
  await userEvent.keyboard("/");
  await expect.element(preview).toBeVisible();
  await expect.element(search).not.toBeInTheDocument();
  expect(select).toHaveBeenCalledOnce();
});

describe("Comb search", () => {
  const threads = [
    thread("a1", "app", "quiet"),
    makeCombThread("a2", { pinned: true, pinRank: 0 }),
    thread("needle", "site", "quiet"),
  ];
  /** Finds `needle` in one title, and in a message of `a2`. */
  const globalSearch = (query: string) => {
    const freeText = freeTextOf(query);
    if (freeText === "") return undefined;
    return {
      freeText,
      matchedQuery: freeText,
      rankedKeys: ["laptop:needle", "laptop:a2"],
      matchedKeys: new Set(["laptop:a2"]),
      snippets: new Map([
        [
          "laptop:a2",
          {
            source: "assistant" as const,
            snippet: "found the needle here",
            query: freeText,
            messageId: "m1",
          },
        ],
      ]),
      isPending: false,
      failed: false,
      possiblyTruncated: false,
    };
  };
  const openSearch = async (answer: CombHarnessProps["globalSearch"] = globalSearch) => {
    await using stack = new AsyncDisposableStack();
    stack.defer(() => {
      useThreadFindStore.setState(CLOSED_THREAD_FIND);
      useSearchQueryHistoryStore.getState().clear();
    });
    const comb = stack.use(await openComb({ threads, path: "/comb", globalSearch: answer }));
    const search = comb.screen.getByRole("combobox", { name: "Search or filter threads" });
    const owned = stack.move();
    return { ...comb, search, [Symbol.asyncDispose]: () => owned.disposeAsync() };
  };

  it("lists results flat, shows the message that matched, and acts on no view", async () => {
    await using comb = await openSearch();
    const rows = () => comb.screen.getByRole("treeitem").elements();
    const bulk = page.getByRole("menuitem", { name: /^Review threads to settle/ });
    await expect.element(comb.row(/^Pinned/)).toBeVisible();

    await comb.search.fill("needle");
    await expect.element(comb.row(/found the needle here/)).toBeVisible();
    expect(comb.row(/^(Pinned|app|site)/).elements()).toHaveLength(0);
    expect(rows().map((row) => row.getBoundingClientRect().height)).toEqual([32, 48]);
    await comb.screen.getByRole("button", { name: /Group & display options/ }).click();
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(bulk.elements()).toHaveLength(0);
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

    await comb.search.fill("");
    await expect.element(comb.row(/^Pinned/)).toBeVisible();
  });

  it("opens the first result on Enter, and Find only for a message that was picked", async () => {
    await using comb = await openSearch();
    const find = () => useThreadFindStore.getState();
    await comb.search.fill('project:app "needle"');
    await expect.element(comb.row(/found the needle here/)).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(find().threadKey).toBe("laptop:a2"));
    expect(find()).toMatchObject({ query: "needle", start: { entryId: "m1" } });
    expect(comb.openThread()).toBe("laptop:a2");
    expect(useSearchQueryHistoryStore.getState().queries).toEqual(['"needle"']);

    // A title match opens without Find, and so does a message match the keys only pass.
    useThreadFindStore.setState(CLOSED_THREAD_FIND);
    await comb.search.fill("needle");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(comb.openThread()).toBe("laptop:needle"));
    comb.focusTree();
    await userEvent.keyboard("{ArrowDown}");
    await vi.waitFor(() => expect(comb.openThread()).toBe("laptop:a2"));
    expect(find().threadKey).toBe(null);

    await comb.search.click();
    await userEvent.keyboard("{Escape}");
    await expect.element(comb.search).toHaveValue("");
    expect(comb.openThread()).toBe("laptop:a2");
  });

  it("never takes a message found for an earlier text as the answer to a longer one", async () => {
    // No machine has answered "retryable" yet, so its rows are still those of "retry".
    await using comb = await openSearch((query) => {
      const found = globalSearch(query === "" ? "" : "retry");
      return found && { ...found, freeText: query, rankedKeys: ["laptop:a2"] };
    });
    const find = () => useThreadFindStore.getState();
    const history = () => useSearchQueryHistoryStore.getState().queries;
    await comb.search.fill("retryable");
    const row = comb.row(/found the needle here/);
    await expect.element(row).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(comb.search).toHaveFocus();
    expect(comb.openThread()).toBe(null);
    expect(find().threadKey).toBe(null);

    // The row itself can still be picked, as a plain thread.
    await row.click();
    await vi.waitFor(() => expect(comb.openThread()).toBe("laptop:a2"));
    expect(find().threadKey).toBe(null);
    expect(history()).toEqual([]);

    await comb.search.fill("retry");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(find()).toMatchObject({ threadKey: "laptop:a2", query: "retry" }),
    );
    expect(history()).toEqual(["retry"]);
  });
});

describe("Comb home", () => {
  it("passes the focus on once a settled row leaves, and to the outline after the last", async () => {
    await using comb = await openComb({ threads: [thread("a1", "app"), thread("a2", "app")] });
    const settle = (id: string) =>
      comb.screen.getByRole("button", { name: `Settle ${id}`, exact: true });
    await expect.element(settle("a1")).toBeVisible();
    (settle("a1").element() as HTMLElement).focus();
    comb.spies.toggleSettled.mockReturnValueOnce(false);
    await userEvent.keyboard("{Enter}");
    expect(comb.spies.toggleSettled.mock.calls).toEqual([["a1"]]);
    await expect.element(settle("a1")).toHaveFocus();

    // Held down, Enter must not go on to settle the row that gets the focus.
    await userEvent.keyboard("{Enter>4/}");
    await expect.element(settle("a1")).not.toBeInTheDocument();
    await expect.element(settle("a2")).toHaveFocus();
    expect(comb.spies.toggleSettled.mock.calls).toEqual([["a1"], ["a1"]]);

    await userEvent.keyboard("{Enter}");
    await expect.element(settle("a2")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(document.querySelector('[data-comb-column="outline"]'));
  });

  it("keeps the focus on a narrow Home, which has no outline, after the last row", async () => {
    await using comb = await openComb({ threads: [thread("a1", "app")], viewport: 390 });
    await comb.screen.getByRole("button", { name: "Comb home" }).click();
    const settle = comb.screen.getByRole("button", { name: "Settle a1", exact: true });
    await expect.element(settle).toBeVisible();
    expect(document.querySelector('[data-comb-column="outline"]')).toBeNull();
    (settle.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(settle).not.toBeInTheDocument();
    await expect.element(comb.detail()).toHaveFocus();
  });

  it("shows no inbox title from before the permission to read it was lost", async () => {
    await using stack = new AsyncDisposableStack();
    const github = holdGithubReads(stack);
    await using comb = await openComb({ inApp: true });
    github.allowReads(true);
    await github.reading();
    github.answer();
    const title = comb.screen.getByText("Private title");
    await expect.element(title).toBeVisible();

    github.allowReads(false);
    await expect.element(title).not.toBeInTheDocument();
    github.allowReads(true);
    await github.reading();
    expect(title.elements()).toHaveLength(0);
    github.answer();
    await expect.element(title).toBeVisible();
  });
});

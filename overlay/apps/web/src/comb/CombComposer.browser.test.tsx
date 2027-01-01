import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { VcsRef } from "@t3tools/contracts/git";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, type Screen } from "../../test/render";
import { toastManager } from "../components/ui/toast";
import { deriveProviderInstanceEntries } from "../providerInstances";
import { environmentPresentations } from "../state/presentation";
import { environmentProjects } from "../state/projects";
import { environmentServerConfigsAtom } from "../state/server";
import { environmentSession } from "../state/session";
import { startComposerTurn, threadFamilies } from "../state/threads";
import { vcsEnvironment } from "../state/vcs";
import { setFleetMapView } from "./detail/fleetMapView";
import { readNewThreadDraft, resetNewThreadDraftStore } from "./launch/newThreadDrafts";
import {
  makeCombData,
  makeCombProject,
  makeCombThread,
  mountComb,
  openCombThread,
  seedAtom,
} from "./combHarness.browser";
import type { CombData } from "./host";
import type { CombState } from "./types";
import type { CombActions } from "./useCombActions";

const LAPTOP = EnvironmentId.make("laptop");
const CODEX = ProviderInstanceId.make("codex");
const SETTINGS = {
  ...DEFAULT_SERVER_SETTINGS,
  defaultThreadEnvMode: "local" as const,
  defaultModelSelection: { instanceId: CODEX, model: "gpt-x" },
};
const PROVIDER = {
  instanceId: CODEX,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: "1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-30T00:00:00.000Z",
  models: [{ slug: "gpt-x", name: "GPT-X", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
  showInteractionModeToggle: true,
} as unknown as ServerProvider;
const PROJECT = makeCombProject("app");

const thread = (id: string, state: CombState) =>
  makeCombThread(id, {
    state,
    model: { key: "gpt-x", label: "GPT-X" },
  });

const DATA = makeCombData({
  threads: [thread("a1", "needsYou"), thread("a2", "failed")],
  projects: [PROJECT],
  providers: new Map([
    [LAPTOP, new Map(deriveProviderInstanceEntries([PROVIDER]).map((e) => [e.instanceId, e]))],
  ]),
});

const REF = { environmentId: LAPTOP, projectId: PROJECT.id };
const CONFIGS = new Map([
  [
    LAPTOP,
    {
      settings: SETTINGS,
      providers: [PROVIDER],
      environment: { capabilities: {} },
    } as unknown as ServerConfig,
  ],
]);
const CONNECTED = { connection: { phase: "connected" }, entry: { target: { label: "Laptop" } } };

/** What the app would know with this machine connected. No server runs here. */
const MACHINE: ReadonlyArray<readonly [Atom.Atom<unknown>, unknown]> = [
  [environmentPresentations.connectionPhaseAtom(LAPTOP), "connected"],
  [environmentPresentations.presentationsAtom, new Map([[LAPTOP, CONNECTED]])],
  [environmentPresentations.serverConfigsAtom, CONFIGS],
  [environmentServerConfigsAtom, CONFIGS],
  [environmentProjects.projectAtom(REF), PROJECT],
  [
    environmentSession.sessionStateAtom(LAPTOP),
    AsyncResult.success({ authenticated: true, permissions: ["orchestration:operate"] }),
  ],
];

type StartTurn = typeof startComposerTurn.run;

function setUp(stack: AsyncDisposableStack) {
  for (const [atom, value] of MACHINE) {
    seedAtom(stack, atom, value);
  }
  const reset = () => {
    resetNewThreadDraftStore();
    localStorage.clear();
  };
  reset();
  stack.defer(reset);

  const startTurn = stack
    .use(vi.spyOn(startComposerTurn, "run"))
    .mockImplementation((() => Effect.succeed({ sequence: 1 })) as unknown as StartTurn);
  const composeTarget = vi.fn(async () => true);
  const openFullDraft = vi.fn<CombActions["openFullDraft"]>(async () => ({
    ok: false,
    reason: "stub",
    keptText: true,
  }));
  const actions = {
    composeTarget,
    openFullDraft,
    openProjectPicker: vi.fn(),
  } as unknown as CombActions;
  return { startTurn, composeTarget, openFullDraft, actions };
}

function composerIn(screen: Screen) {
  const composer = () => screen.getByRole("region", { name: "Composer" });
  return {
    composer,
    box: () => composer().getByRole("textbox"),
    chip: (name: string) =>
      composer().getByRole("group", { name: "Suggested prompts" }).getByRole("button", { name }),
  };
}

async function openHome({
  width = 1400,
  height = 900,
  router = "/comb",
  data = DATA,
}: {
  readonly width?: number;
  readonly height?: number;
  readonly router?: string;
  readonly data?: CombData;
} = {}) {
  await using stack = new AsyncDisposableStack();
  const { actions, ...spies } = setUp(stack);
  const { screen, updateThreads } = await mountComb(stack, {
    data,
    actions,
    // The one project filtered to is where a new thread goes.
    cut: { filters: [{ dimension: "project", keys: ["laptop:app"] }] },
    path: "/comb",
    router,
    viewport: [width, height],
    localQuery: true,
    className: "h-dvh",
  });
  const owned = stack.move();
  return {
    screen,
    updateThreads,
    ...spies,
    ...composerIn(screen),
    openThread: () => openCombThread(screen),
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

describe("Comb home composer", () => {
  it("keeps the draft and its project while another Home tab or filter is open", async () => {
    await using stack = new AsyncDisposableStack();
    stack.defer(() => setFleetMapView({ tab: "overview" }));
    const home = stack.use(await openHome());
    await home.box().fill("build it");
    for (const tab of ["notifications", "map", "overview"] as const) {
      await act(() => setFleetMapView({ tab }));
      await expect.element(home.box()).toHaveValue("build it");
    }
    // Nor does the text move to another project when the list does.
    await home.screen.getByRole("button", { name: "Remove filter Project: app" }).click();
    await expect
      .element(home.composer().getByRole("combobox", { name: "Project: app" }))
      .toBeVisible();
    await home.box().fill("");
    await expect
      .element(home.composer().getByRole("combobox", { name: "Select a project" }))
      .toBeVisible();
  });

  it("fills from a chip without sending, and gives the typed text back", async () => {
    await using home = await openHome();
    await home.box().fill("my own words");
    await home.chip("Investigate failures").click();
    await expect.element(home.box()).toHaveValue(expect.stringContaining("test failures"));
    await expect.element(home.box()).toHaveFocus();
    expect(home.startTurn).not.toHaveBeenCalled();
    await home.composer().getByRole("button", { name: "Restore draft" }).click();
    await expect.element(home.box()).toHaveValue("my own words");
  });

  it("takes the ghost text on Tab", async () => {
    await using home = await openHome();
    await home.box().click();
    await expect
      .element(home.composer().getByRole("button", { name: /^Use suggested prompt/ }))
      .toBeInTheDocument();
    await userEvent.keyboard("{Tab}");
    await expect.element(home.box()).toHaveValue(expect.stringContaining("test failures"));
    await expect.element(home.box()).toHaveFocus();
  });

  it("dismisses the ghost on Escape, and a later Escape keeps the typed text", async () => {
    await using home = await openHome();
    const ghost = home.composer().getByRole("button", { name: /^Use suggested prompt/ });
    await home.box().click();
    await expect.element(ghost).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(ghost).not.toBeInTheDocument();
    await expect.element(home.box()).toHaveFocus();
    await userEvent.keyboard("typed{Escape}");
    await expect.element(home.box()).toHaveValue("typed");
    await expect.element(home.box()).not.toHaveFocus();
    // The keys stay on Home, so N comes straight back.
    await userEvent.keyboard("n");
    await expect.element(home.box()).toHaveFocus();
    await expect.element(home.box()).toHaveValue("typed");
  });

  it("goes to the New thread composer on N from Home, and by the outline row from there", async () => {
    await using home = await openHome();
    (home.screen.getByRole("button", { name: "Overview" }).element() as HTMLElement).focus();
    await userEvent.keyboard("n");
    await expect.element(home.box()).toHaveFocus();
    await expect.element(home.box()).toHaveValue("");
    expect(home.composeTarget).not.toHaveBeenCalled();

    (home.screen.getByRole("tree").element() as HTMLElement).focus();
    await userEvent.keyboard("n");
    expect(home.composeTarget).toHaveBeenCalledOnce();
    await expect.element(home.box()).not.toHaveFocus();
  });

  it("docks under overview at 390 px without sideways overflow", async () => {
    await using home = await openHome({ width: 390, height: 800 });
    await home.screen.getByRole("button", { name: "Comb home" }).click();
    await expect.element(home.box()).toBeVisible();
    const pulse = home.screen.container.querySelector("[data-comb-pulse]")!;
    const scroller = pulse.querySelector<HTMLElement>(".overflow-y-auto")!;
    const dock = home.composer().element().getBoundingClientRect();
    const pane = pulse.getBoundingClientRect();
    expect(pane.width).toBeGreaterThan(300);
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    expect(dock.left).toBeGreaterThanOrEqual(pane.left);
    expect(dock.right).toBeLessThanOrEqual(pane.right);
    expect(dock.bottom).toBeLessThanOrEqual(pane.bottom);
    // In the flow and not on top: the view ends where the dock begins, with room left for it.
    expect(scroller.getBoundingClientRect().bottom).toBeLessThanOrEqual(dock.top);
    expect(scroller.clientHeight).toBeGreaterThan(200);
  });

  it("opens the thread on Enter, and stays on Home with Ctrl+Enter", async () => {
    await using home = await openHome();
    const sent = () => home.startTurn.mock.lastCall![1];
    await home.box().fill("in the background");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await vi.waitFor(() => expect(home.startTurn).toHaveBeenCalledOnce());
    expect(sent()).toMatchObject({
      environmentId: LAPTOP,
      input: {
        message: { text: "in the background" },
        bootstrap: { createThread: { projectId: PROJECT.id } },
      },
    });
    await expect.element(home.box()).toHaveValue("");
    await expect.element(home.box()).toHaveFocus();
    expect(home.openThread()).toBe(null);

    await home.box().fill("in sight");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(home.openThread()).toBe(`laptop:${sent().input.threadId}`));
    expect(home.startTurn).toHaveBeenCalledTimes(2);
  });

  it("does not take the user away from a thread opened while the launch was on its way", async () => {
    await using home = await openHome();
    const launch = Promise.withResolvers<{ sequence: number }>();
    home.startTurn.mockImplementation((() =>
      Effect.promise(() => launch.promise)) as unknown as StartTurn);
    await home.box().fill("slow one");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(home.startTurn).toHaveBeenCalledOnce());
    await home.screen.getByRole("treeitem", { name: /a1/ }).click();
    await vi.waitFor(() => expect(home.openThread()).toBe("laptop:a1"));
    launch.resolve({ sequence: 1 });
    // The sent text goes away once the launch has ended, wherever the user is.
    await vi.waitFor(() => expect(readNewThreadDraft("default").text).toBe(""));
    expect(home.openThread()).toBe("laptop:a1");
  });

  it("does not bring the user back from /settings when a launch ends", async () => {
    await using home = await openHome();
    const launch = Promise.withResolvers<{ sequence: number }>();
    home.startTurn.mockImplementation((() =>
      Effect.promise(() => launch.promise)) as unknown as StartTurn);
    await home.box().fill("slow one");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(home.startTurn).toHaveBeenCalledOnce());
    // The test router keeps Comb drawn, as the app does until the next page is ready.
    const router = home.screen.router!;
    await router.navigate({ to: "/settings" });
    using toast = vi.spyOn(toastManager, "add");
    launch.resolve({ sequence: 1 });
    await vi.waitFor(() => expect(readNewThreadDraft("default").text).toBe(""));
    expect(router.latestLocation.pathname).toBe("/settings");
    expect(home.openThread()).toBe(null);

    // The toast outlives Comb, and is then the only way to the thread.
    await home.screen.unmount();
    toast.mock.lastCall![0].actionProps!.onClick!({} as never);
    const { threadId } = home.startTurn.mock.lastCall![1].input;
    const href = () => decodeURIComponent(router.history.location.href);
    await vi.waitFor(() => expect(href()).toContain(`t=laptop:${threadId}`));
    expect(href()).toMatch(/^\/comb\?/);
  });

  it("keeps the text of a launch that did not go out", async () => {
    await using home = await openHome();
    home.startTurn.mockImplementation((() =>
      Effect.failCause(Cause.interrupt())) as unknown as StartTurn);
    await home.box().fill("try again");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(home.startTurn).toHaveBeenCalledOnce());
    await expect.element(home.composer()).not.toHaveAttribute("aria-busy");
    await expect.element(home.box()).toHaveValue("try again");
    expect(home.openThread()).toBe(null);
  });

  it("moves the text to the full draft", async () => {
    await using home = await openHome();
    await home.box().fill("needs an image");
    await home.composer().getByRole("button", { name: "Full draft" }).click();
    await vi.waitFor(() =>
      expect(home.openFullDraft).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          prompt: "needs an image",
          projectRef: REF,
        }),
      ),
    );
    await expect.element(home.box()).toHaveValue("needs an image");
  });

  it("finds a base branch past the first page by typing", async () => {
    await using stack = new AsyncDisposableStack();
    const cwd = PROJECT.workspaceRoot;
    const ref = (name: string): VcsRef => ({
      name,
      current: name === "main",
      isDefault: name === "main",
      worktreePath: null,
    });
    const seedRefs = (
      query: string,
      names: ReadonlyArray<string>,
      totalCount: number,
      cursor?: number,
    ) =>
      seedAtom(
        stack,
        vcsEnvironment.listRefs({
          environmentId: LAPTOP,
          input: {
            cwd,
            ...(query === "" ? {} : { query }),
            ...(cursor === undefined ? {} : { cursor }),
            limit: 100,
          },
        }),
        AsyncResult.success({
          refs: names.map(ref),
          isRepo: true,
          hasPrimaryRemote: false,
          nextCursor: cursor === undefined && names.length < totalCount ? names.length : null,
          totalCount,
        }),
      );
    seedAtom(
      stack,
      vcsEnvironment.status({ environmentId: LAPTOP, input: { cwd } }),
      AsyncResult.success({ isRepo: true, refName: "main" }),
    );
    seedRefs("", ["main", ...Array.from({ length: 99 }, (_, index) => `feature/${index}`)], 250);
    seedRefs("zebra", ["release/zebra", "zebra/one"], 2);
    seedRefs("nothing-here", [], 0);
    const releases = Array.from({ length: 101 }, (_, index) => `origin/release-${index}`);
    seedRefs("origin/release", releases.slice(0, 100), 101);
    seedRefs("origin/release", releases.slice(100), 101, 100);

    await using home = await openHome({ width: 1400, height: 800 });
    const open = () =>
      home
        .composer()
        .getByRole("button", { name: /^Workspace: / })
        .click();
    const search = page.getByRole("searchbox", { name: "Search branches" });
    const row = (name: string) => page.getByRole("menuitemradio", { name, exact: true });

    await open();
    await row("Worktree").click();
    await page.getByRole("menuitem", { name: /^Base branch/ }).click();
    await expect.element(search).toHaveFocus();
    await expect.element(page.getByText(/^Showing 100 of 250 branches/)).toBeVisible();
    await search.fill("nothing-here");
    await expect.element(page.getByText("No matching branches")).toBeVisible();
    await search.fill("origin/release");
    await expect.element(page.getByText("Showing 100 of 101 matches")).toBeVisible();
    await page.getByRole("menuitem", { name: "Load more" }).click();
    await expect.element(row("origin/release-100")).toBeInTheDocument();
    await expect.element(page.getByRole("menuitem", { name: "Load more" })).not.toBeInTheDocument();
    await search.fill("zebra");
    await expect.element(row("release/zebra")).toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(row("zebra/one")).toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    await expect.element(search).not.toBeInTheDocument();
    expect(readNewThreadDraft("default").baseBranch).toBe("zebra/one");

    // The search starts over, and the pick shows though the first page does not have it.
    await open();
    await page.getByRole("menuitem", { name: /^Base branch\s*zebra\/one/ }).click();
    await expect.element(search).toHaveValue("");
    await expect.element(row("zebra/one")).toHaveAttribute("aria-checked", "true");
    await expect.element(row("main")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  });

  it("says why a picked thread is not shown, with a way Home", async () => {
    await using stack = new AsyncDisposableStack();
    const family = threadFamilies.familyAtom(LAPTOP, ThreadId.make("gone"));
    const setFamily = seedAtom(stack, family, AsyncResult.initial(true));
    const connection = environmentPresentations.connectionAtom(LAPTOP);
    const setConnection = seedAtom(stack, connection, { phase: "connected" });
    await using home = await openHome({ router: "/comb?t=laptop:gone" });
    const message = (text: string) => home.screen.getByRole("status").getByText(text);
    await expect.element(message("Loading the thread")).toBeVisible();
    expect(home.composer().elements()).toHaveLength(0);

    setFamily(AsyncResult.success({ snapshotSequence: 1, threads: [] }));
    await expect.element(message("This thread is not here")).toBeVisible();
    setConnection({ phase: "offline" });
    await expect.element(message("This environment is not connected")).toBeVisible();

    await home.screen.getByRole("button", { name: "Go home" }).click();
    await expect.element(home.composer()).toBeVisible();
    expect(home.openThread()).toBe(null);
  });

  it("merges a sole matching suggestion into the ghost while preserving chip activation and Tab", async () => {
    await using stack = new AsyncDisposableStack();
    const { actions } = setUp(stack);
    const { screen } = await mountComb(stack, {
      data: makeCombData({
        threads: [thread("q1", "quiet")],
        projects: [PROJECT],
        providers: DATA.providers,
      }),
      actions,
      cut: { filters: [{ dimension: "project", keys: ["laptop:app"] }] },
      path: "/comb",
      router: "/comb",
      viewport: [1400, 900],
      localQuery: true,
      className: "h-dvh",
    });
    const ui = composerIn(screen);
    const ghostAction = ui.composer().getByRole("button", { name: /^Use suggested prompt/ });
    await expect.element(ghostAction).toBeInTheDocument();
    await expect.element(ghostAction).toHaveAttribute("tabindex", "0");
    expect(ui.composer().getByRole("group", { name: "Suggested prompts" }).elements()).toHaveLength(
      0,
    );

    // Clicking the inline action runs the chip activation path and fills the textarea.
    await ghostAction.click();
    await expect.element(ui.box()).toHaveValue(expect.stringContaining("project instructions"));
    await expect.element(ui.box()).toHaveFocus();

    // Clearing restores the merged ghost, where Tab accepts via the ghost handler.
    await ui.box().fill("");
    await expect.element(ghostAction).toBeInTheDocument();
    await ui.box().click();
    await userEvent.keyboard("{Tab}");
    await expect.element(ui.box()).toHaveValue(expect.stringContaining("project instructions"));
    await expect.element(ui.box()).toHaveFocus();

    // Clearing again lets the inline dismiss button drop the suggestion and keep focus.
    await ui.box().fill("");
    await ui.composer().getByRole("button", { name: "Dismiss suggestion" }).click();
    await expect.element(ghostAction).not.toBeInTheDocument();
    await expect.element(ui.box()).toHaveFocus();
  });
});

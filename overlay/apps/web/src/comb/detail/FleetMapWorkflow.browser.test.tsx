import appCss from "../../index.css?inline";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ComponentProps, type ReactNode, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import type { CombData } from "../host";
import { makeCombThread, mountComb } from "../combHarness.browser";
import type { CombAccount, CombThread } from "../types";
import type { CombActions } from "../useCombActions";
import { FleetMap } from "./FleetMap";
import { connectedNeighbors } from "./fleetMapGraph";
import { FleetMapThreadInspector } from "./FleetMapInspector";
import { buildConstellationScene } from "./fleetMapLayout";
import { FleetMapProjectInsights } from "./FleetMapProjectInsights";
import { FleetMapRail } from "./FleetMapRail";
import type { ClusterMode, FleetMapWorkflow } from "./fleetMapTypes";
import { readFleetMapView, saveFleetMapCamera, setFleetMapView } from "./fleetMapView";

const ENV = { key: "laptop", label: "Laptop" };
const ACCOUNTS: ReadonlyArray<CombAccount> = [
  {
    key: "laptop:codex",
    label: "Codex main",
    provider: { key: "codex", label: "Codex" },
    environment: ENV,
    instanceId: "codex",
  },
  {
    key: "laptop:claude",
    label: "Claude main",
    provider: { key: "claudeAgent", label: "Claude" },
    environment: ENV,
    instanceId: "claude",
  },
];

function makeThread(id: string, patch: Partial<CombThread> = {}): CombThread {
  const account = ACCOUNTS[0]!;
  return {
    key: `laptop:${id}`,
    ref: { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make(id) },
    title: `Thread ${id}`,
    state: "working",
    unread: false,
    project: { key: "laptop:alpha", label: "alpha" },
    repo: null,
    environment: ENV,
    provider: account.provider,
    account: { key: account.key, label: account.label },
    model: { key: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
    group: null,
    branch: null,
    tags: [],
    parentKey: null,
    rootKey: `laptop:${id}`,
    runningSubagents: 0,
    pullRequests: 0,
    githubPrKeys: [],
    githubIssueKeys: [],
    pinned: false,
    activityAt: 1_700_000_000_000,
    askedAt: 1_700_000_000_000,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

function makeWorkflow(patch: Pick<FleetMapWorkflow, "activeAccounts" | "activeProjects"> = {}) {
  return {
    onSettle: vi.fn(),
    onToggleSnoozed: vi.fn(),
    onFilterAccount: vi.fn(),
    onFilterProject: vi.fn(),
    onNewThread: vi.fn(),
    activeAccounts: [],
    activeProjects: [],
    ...patch,
  } satisfies FleetMapWorkflow;
}

const sceneOf = (threads: ReadonlyArray<CombThread>, mode: ClusterMode = "accounts") =>
  buildConstellationScene(
    threads,
    ACCOUNTS,
    { scope: "all", providerKey: null, accountKey: null, modelKey: null },
    mode,
  );

/** The rail with one node picked, or none. */
function rail({
  threads,
  picked = null,
  mode = "accounts",
  workflow,
}: {
  readonly threads: ReadonlyArray<CombThread>;
  readonly picked?: string | null;
  readonly mode?: ClusterMode;
  readonly workflow?: FleetMapWorkflow;
}) {
  const scene = sceneOf(threads, mode);
  const node = picked === null ? undefined : scene.byId.get(picked);
  if (picked !== null && node === undefined) throw new Error(`${picked} is not on the map`);
  const info: ComponentProps<typeof FleetMapRail>["info"] =
    node === undefined
      ? null
      : {
          node,
          neighbors: connectedNeighbors(scene, node.id),
          accountLabel: null,
          capacity: null,
          ready: true,
          filtered: false,
          workflow,
          onOpenThread: vi.fn(),
          onPickNode: vi.fn(),
          onToggleFilter: vi.fn(),
          onClose: vi.fn(),
        };
  return (
    <FleetMapRail
      overlay={false}
      searchRef={null}
      query=""
      hits={[]}
      info={info}
      mode={mode}
      clusters={scene.clusters}
      hiddenClusterIds={new Set()}
      colorOf={() => "gray"}
      clusterColorOf={() => "gray"}
      onQuery={vi.fn()}
      onPickHit={vi.fn()}
      onToggleCluster={vi.fn()}
      onToggleAll={vi.fn()}
      onPickCluster={vi.fn()}
      onCollapse={vi.fn()}
    />
  );
}

function inspector(
  thread: CombThread,
  patch: Partial<ComponentProps<typeof FleetMapThreadInspector>> = {},
) {
  return (
    <FleetMapThreadInspector
      thread={thread}
      childEntries={[]}
      accountLabel="Codex main"
      capacity={null}
      ready
      position={{ mode: "dock", left: 16, top: 16, width: 304 }}
      onOpen={vi.fn()}
      onSelectChild={vi.fn()}
      onClose={vi.fn()}
      {...patch}
    />
  );
}

async function mountFixture(ui: ReactNode, width = 900, height = 800) {
  await using stack = new AsyncDisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  await page.viewport(width, height);
  const screen = stack.use(
    await render(
      <SharedTooltipProvider>
        <div className="relative flex h-screen w-screen justify-end bg-background">{ui}</div>
      </SharedTooltipProvider>,
    ),
  );
  const owned = stack.move();
  return {
    button: (name: string) => screen.getByRole("button", { name, exact: true }),
    region: (name: string) => screen.getByRole("region", { name }),
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

describe("thread actions", () => {
  it.each([
    { name: "needs you", patch: { state: "needsYou" }, settles: true, snooze: "Snooze" },
    { name: "working", patch: { state: "working" }, settles: true, snooze: "Snooze" },
    { name: "snoozed", patch: { state: "snoozed" }, settles: true, snooze: "Wake" },
    { name: "failed", patch: { state: "failed" }, settles: false, snooze: "Snooze" },
    // Not failed, so that only the limit can hide Settle.
    {
      name: "limit stopped",
      patch: { state: "snoozed", limitStopped: true },
      settles: false,
      snooze: "Wake",
    },
  ] as const)(
    "offers what a $name thread allows in the rail",
    async ({ patch, settles, snooze }) => {
      const thread = makeThread("one", patch);
      const workflow = makeWorkflow();
      await using screen = await mountFixture(
        rail({ threads: [thread], picked: `thread:${thread.key}`, workflow }),
      );

      await screen.button(snooze).click();
      expect(workflow.onToggleSnoozed.mock.calls).toEqual([[thread]]);

      if (settles) await screen.button("Settle").click();
      else await expect.element(screen.button("Settle")).not.toBeInTheDocument();
      expect(workflow.onSettle.mock.calls).toEqual(settles ? [[thread]] : []);
    },
  );

  it("wires thread actions in the inspector", async () => {
    const thread = makeThread("one", { state: "needsYou" });
    const workflow = makeWorkflow();
    await using screen = await mountFixture(inspector(thread, { workflow }));

    await screen.button("Snooze").click();
    await screen.button("Settle").click();
    expect(workflow.onToggleSnoozed.mock.calls).toEqual([[thread]]);
    expect(workflow.onSettle.mock.calls).toEqual([[thread]]);
  });

  it("offers neither Settle nor Snooze on settled context", async () => {
    await using screen = await mountFixture(
      inspector(makeThread("done", { state: "settled" }), { workflow: makeWorkflow() }),
    );
    await expect.element(screen.button("Settle")).not.toBeInTheDocument();
    await expect.element(screen.button("Snooze")).not.toBeInTheDocument();
  });
});

describe("focus on the map", () => {
  /** The whole map. Settle and Snooze only ask; `leave` and `settle` then change the threads. */
  async function mountFleet(
    width: number,
    initial: ReadonlyArray<CombThread> = [makeThread("one"), makeThread("two")],
  ) {
    saveFleetMapCamera(null);
    setFleetMapView({ scope: "live", clusterMode: "accounts", hiddenClusterIds: new Set() });
    const workflow = makeWorkflow();
    let leave = (_id: string) => {};
    let settle = (_id: string) => {};
    function Fleet() {
      const [threads, setThreads] = useState(initial);
      leave = (id) => setThreads((all) => all.filter(({ key }) => key !== `laptop:${id}`));
      settle = (id) =>
        setThreads((all) =>
          all.map((each) => (each.key === `laptop:${id}` ? { ...each, state: "settled" } : each)),
        );
      const data = { ready: true, now: 1_700_001_000_000, threads, availableAccounts: ACCOUNTS };
      return (
        <FleetMap
          data={data as unknown as CombData}
          capacityOf={() => null}
          onOpen={vi.fn()}
          workflow={workflow}
          renderThreadPreview={({ title }) => <p>Chat of {title}</p>}
        />
      );
    }
    const screen = await mountFixture(<Fleet />, width);
    const map = page.getByRole("listbox", { name: "Fleet map constellation" });
    await expect.element(map).toBeVisible();
    return {
      ...screen,
      map,
      workflow,
      leave: (id: string) => act(() => leave(id)),
      settle: (id: string) => act(() => settle(id)),
      /** Settle takes effect within the key press, as it can for a fast host. */
      settleAtOnce: (effect: "leaves" | "stays") =>
        workflow.onSettle.mockImplementation(({ ref }: CombThread) =>
          effect === "leaves" ? leave(ref.threadId) : settle(ref.threadId),
        ),
      pick: (name: RegExp) => (page.getByRole("option", { name }).element() as HTMLElement).click(),
    };
  }

  it.each([
    { action: "Settle", layout: "docked preview", width: 1200, asks: "onSettle" },
    { action: "Snooze", layout: "covering sheet", width: 500, asks: "onToggleSnoozed" },
  ] as const)(
    "gets it once $action takes the thread away from the $layout, and not before",
    async ({ action, width, asks }) => {
      await using fleet = await mountFleet(width);
      fleet.pick(/^Thread one/u);
      const button = fleet.button(action);
      await button.click();
      expect(fleet.workflow[asks]).toHaveBeenCalledOnce();
      await expect.element(button).toHaveFocus();
      await fleet.leave("one");
      await expect.element(button).not.toBeInTheDocument();
      await expect.element(fleet.map).toHaveFocus();
    },
  );

  it("closes the chat of a thread that is settled and has nothing below it", async () => {
    await using fleet = await mountFleet(1200);
    fleet.pick(/^Thread one/u);
    const chat = page.getByText("Chat of Thread one");
    await expect.element(chat).toBeVisible();
    await fleet.settle("one");
    await expect.element(chat).not.toBeInTheDocument();
  });

  it.each([/^Codex main.*account/u, /^Codex, provider/u])(
    "keeps an isolated hub selected when its last thread leaves (%s)",
    async (name) => {
      await using stack = new AsyncDisposableStack();
      const view = readFleetMapView();
      stack.defer(() => setFleetMapView(view));
      const fleet = stack.use(await mountFleet(1200, [makeThread("one")]));
      fleet.pick(name);
      await fleet.button("Isolate on map").click();
      await fleet.leave("one");

      const hub = page.getByRole("option", { name, selected: true });
      await expect.element(hub).toBeInTheDocument();
      const clear = fleet.button("Clear map filter");
      await expect.element(clear).toBeVisible();

      await act(() => setFleetMapView({ range: [0, 1] }));
      await expect.element(fleet.button("Clear filters")).toBeVisible();
      await act(() => setFleetMapView({ range: null, modelKey: "other-model" }));
      await expect.element(fleet.button("Clear filters")).toBeVisible();
      await act(() => setFleetMapView({ modelKey: null }));

      await clear.click();
      await expect.element(clear).not.toBeInTheDocument();
    },
  );

  it("leaves the focus alone where it is still on something", async () => {
    await using fleet = await mountFleet(1200);
    fleet.pick(/^Thread one/u);
    const urgent = fleet.button("Urgent");
    (urgent.element() as HTMLElement).focus();
    await fleet.leave("one");
    await expect.element(fleet.button("Settle")).not.toBeInTheDocument();
    await expect.element(urgent).toHaveFocus();
  });

  it("picks a node on a new Enter, but not on one held since Settle", async () => {
    await using fleet = await mountFleet(1200);
    fleet.settleAtOnce("leaves");
    fleet.pick(/^Thread one/u);
    const settle = fleet.button("Settle");
    await expect.element(settle).toBeVisible();
    (settle.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter>4/}");
    expect(fleet.workflow.onSettle).toHaveBeenCalledOnce();
    await expect.element(fleet.map).toHaveFocus();
    // The next Enter has a node to pick, so the held one had it too.
    await expect.element(fleet.map).toHaveAttribute("aria-activedescendant");
    const picked = page.getByRole("option", { selected: true });
    await expect.element(picked).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect.element(picked).toBeInTheDocument();
  });

  describe("on a parent that stays on the map once settled", () => {
    const parent = makeThread("parent");
    const family = [parent, makeThread("child", { parentKey: parent.key, rootKey: parent.key })];

    it("stays in the covering sheet, also while Enter is held", async () => {
      await using fleet = await mountFleet(500, family);
      fleet.settleAtOnce("stays");
      fleet.pick(/^Thread parent/u);
      const settle = fleet.button("Settle");
      await expect.element(settle).toBeVisible();
      (settle.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter>4/}");
      expect(fleet.workflow.onSettle).toHaveBeenCalledOnce();
      await expect.element(settle).not.toBeInTheDocument();
      const sheet = page.getByRole("complementary", { name: "Thread preview" });
      await expect
        .element(sheet.getByRole("group", { name: "Thread status: Settled" }))
        .toHaveFocus();
      await userEvent.keyboard("{Tab}");
      await expect.element(fleet.button("Open full")).toHaveFocus();
    });

    it("keeps its chat when its last child leaves the map, until the user closes it", async () => {
      await using fleet = await mountFleet(1200, family);
      fleet.pick(/^Thread parent/u);
      await fleet.settle("parent");
      const chat = page.getByText("Chat of Thread parent");
      await expect.element(chat).toBeVisible();
      await fleet.settle("child");
      await expect.element(chat).toBeVisible();
      await fleet.button("Close thread preview").click();
      await expect.element(page.getByRole("option", { name: /^Thread/u })).not.toBeInTheDocument();
    });

    it("is left alone where it is still on another button of the sheet", async () => {
      await using fleet = await mountFleet(500, family);
      fleet.pick(/^Thread parent/u);
      await fleet.button("Settle").click();
      const close = fleet.button("Close thread preview");
      (close.element() as HTMLElement).focus();
      await fleet.settle("parent");
      await expect.element(fleet.button("Settle")).not.toBeInTheDocument();
      await expect.element(close).toHaveFocus();
    });
  });
});

describe("hub actions", () => {
  const threads = [makeThread("one")];

  it("filters the queue and starts a thread from a hub in accounts mode", async () => {
    const picked = "account:laptop:codex";
    const key = "laptop:codex";
    const workflow = makeWorkflow();
    await using screen = await mountFixture(rail({ threads, picked, workflow }));
    await screen.button("Filter queue").click();
    expect(workflow.onFilterAccount.mock.calls).toEqual([[key]]);
    const trigger = screen.button("New thread");
    await trigger.click();
    expect(workflow.onNewThread.mock.calls).toEqual([
      [{ kind: "explicit-account", accountKey: key }, trigger.element()],
    ]);

    await using sole = await mountFixture(
      rail({ threads, picked, workflow: makeWorkflow({ activeAccounts: [key] }) }),
    );
    await expect.element(sole.button("Clear queue filter")).toBeVisible();

    // Pressing it would narrow to this one, not clear the filter.
    await using several = await mountFixture(
      rail({ threads, picked, workflow: makeWorkflow({ activeAccounts: [key, "other"] }) }),
    );
    await expect.element(several.button("Filter queue")).toBeVisible();
  });
});

describe("project insights", () => {
  const PROJECT = "laptop:alpha";
  const claude = ACCOUNTS[1]!;
  const onClaude = {
    provider: claude.provider,
    account: { key: claude.key, label: claude.label },
    model: { key: "sonnet-5.6", label: "Sonnet 5.6" },
  };
  const threads = [makeThread("one"), makeThread("two"), makeThread("three", onClaude)];

  function insights(
    accounts: ReadonlyArray<CombAccount>,
    workflow: FleetMapWorkflow | undefined = makeWorkflow(),
  ) {
    const project = {
      environmentId: EnvironmentId.make("laptop"),
      id: ProjectId.make("alpha"),
      title: "alpha",
      archivedAt: null,
    } as unknown as EnvironmentProject;
    const data: CombData = {
      threads,
      projects: [project],
      projectsByKey: new Map([[PROJECT, project]]),
      providers: new Map(),
      availableAccounts: accounts,
      ready: true,
      now: 1_700_000_000_000,
    };
    return (
      <section aria-label="Insights">
        <FleetMapProjectInsights
          projectKey={PROJECT}
          data={data}
          capacityOf={() => ({
            label: "64% left",
            resetsIn: null,
            tone: "normal",
            remainingPct: 63.6,
            detail: "",
          })}
          workflow={workflow}
        />
      </section>
    );
  }

  it("shows the mix and starts a peer pinned to the other provider's account", async () => {
    const workflow = makeWorkflow();
    await using screen = await mountFixture(insights(ACCOUNTS, workflow));
    const region = screen.region("Insights");
    await expect.element(region).toMatchTextContent(/2 Codex · 1 Claude/u);
    await expect.element(region).toMatchTextContent(/2 GPT-6.3 Astra · 1 Sonnet 5.6/u);
    await expect.element(region).toMatchTextContent(/Claude main · 64% left/u);
    const trigger = screen.button("Spawn peer with Claude");
    await trigger.click();
    expect(workflow.onNewThread.mock.calls).toEqual([
      [
        {
          kind: "explicit-project",
          projectKey: PROJECT,
          accountKey: "laptop:claude",
          manualEnvironment: true,
        },
        trigger.element(),
      ],
    ]);
  });
});

describe("the composer under the map", () => {
  it("makes way for the chat of a picked thread, and comes back on close and on N", async () => {
    await using stack = new AsyncDisposableStack();
    setFleetMapView({ tab: "map", scope: "live", railOpen: true });
    stack.defer(() => setFleetMapView({ tab: "overview" }));
    const { screen } = await mountComb(stack, {
      data: { threads: [makeCombThread("a1", { state: "needsYou" })] },
      actions: {} as CombActions,
      className: "h-dvh",
    });
    const task = screen.getByRole("textbox", { name: "New thread prompt" });
    const chat = screen.getByRole("complementary", { name: "Thread preview" });
    const pick = async () => {
      const orb = screen.getByRole("option", { name: /^a1/ });
      await expect.element(orb).toBeInTheDocument();
      // The canvas lies over the list that screen readers pick from.
      (orb.element() as HTMLElement).click();
      await expect.element(chat).toBeVisible();
      // By role, so a hidden box is not there.
      expect(task.elements()).toEqual([]);
    };

    await task.fill("my task");
    await pick();
    await chat.getByRole("button", { name: "Close thread preview" }).click();
    await expect.element(task).toHaveValue("my task");

    await pick();
    (chat.getByRole("button", { name: "Clusters" }).element() as HTMLElement).focus();
    await userEvent.keyboard("n");
    await expect.element(chat).not.toBeInTheDocument();
    await expect.element(task).toHaveFocus();
    await expect.element(task).toHaveValue("my task");
  });
});

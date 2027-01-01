import appCss from "../../index.css?inline";
import combCss from "../comb.css?inline";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import type { CombData } from "../host";
import type { CombAccount, CombState, CombThread } from "../types";
import type { AccountCapacity } from "./accountCapacity";
import { FleetMap } from "./FleetMap";
import { HistoryExplorer } from "./FleetHistory";
import { buildConstellationScene } from "./fleetMapLayout";
import type { Camera, CapacityOf } from "./fleetMapTypes";
import {
  type FleetMapView,
  readFleetMapCamera,
  saveFleetMapCamera,
  setFleetMapView,
} from "./fleetMapView";
import { projectPoint } from "./fleetMapViewport";

const LAPTOP = EnvironmentId.make("laptop");
const ENV = { key: "laptop", label: "Laptop" };

const ACCOUNT_CODEX: CombAccount = {
  key: "laptop:codex",
  label: "Codex",
  provider: { key: "codex", label: "Codex" },
  environment: ENV,
  instanceId: "codex",
};

const ACCOUNT_CLAUDE: CombAccount = {
  key: "laptop:claude-1",
  label: "Claude 1",
  provider: { key: "claudeAgent", label: "Claude" },
  environment: ENV,
  instanceId: "claude-1",
};

const CAPACITY: AccountCapacity = {
  label: "42% left",
  resetsIn: null,
  tone: "normal",
  remainingPct: 42,
  detail: "",
};

function makeThread(
  id: string,
  title: string,
  account: CombAccount,
  projectName: string,
  state: CombState,
): CombThread {
  return {
    key: `laptop:${id}`,
    ref: { environmentId: LAPTOP, threadId: ThreadId.make(id) },
    title,
    state,
    unread: state === "unread",
    project: { key: `laptop:${projectName}`, label: projectName },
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
    workingSince: state === "working" ? 1_700_000_000_000 : null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
  };
}

function makeData(
  threads: readonly CombThread[],
  availableAccounts: readonly CombAccount[] = [ACCOUNT_CODEX, ACCOUNT_CLAUDE],
): CombData {
  return {
    ready: true,
    now: 1_700_001_000_000,
    threads,
    availableAccounts,
    providers: new Map(),
    projectsByKey: new Map(),
    environmentIds: [LAPTOP],
  } as unknown as CombData;
}

const DEFAULT_VIEW: Partial<FleetMapView> = {
  tab: "map",
  scope: "live",
  clusterMode: "accounts",
  providerKey: null,
  accountKey: null,
  modelKey: null,
  hiddenClusterIds: new Set(),
  railOpen: true,
};

async function mountMap(
  data: CombData,
  {
    width,
    height,
    view,
    capacityOf = () => null,
    onOpen = vi.fn(),
    renderThreadPreview,
  }: {
    readonly width: number;
    readonly height: number;
    readonly view: Partial<FleetMapView>;
    readonly capacityOf?: CapacityOf;
    readonly onOpen?: (thread: CombThread) => void;
    readonly renderThreadPreview?: (thread: CombThread) => ReactNode;
  },
) {
  const stack = new AsyncDisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss + combCss;
  document.head.append(style);
  stack.defer(() => style.remove());

  saveFleetMapCamera(null);
  setFleetMapView({ ...DEFAULT_VIEW, ...view });
  stack.defer(() => {
    saveFleetMapCamera(null);
    setFleetMapView(DEFAULT_VIEW);
  });

  await page.viewport(width, height);
  const ui = (shown: CombData, nextCapacity: CapacityOf = capacityOf) => (
    <SharedTooltipProvider>
      <div className="@container/cockpit flex h-screen w-screen flex-col bg-background">
        <FleetMap
          data={shown}
          capacityOf={nextCapacity}
          onOpen={onOpen}
          renderThreadPreview={renderThreadPreview}
        />
      </div>
    </SharedTooltipProvider>
  );
  const screen = stack.use(await render(ui(data, capacityOf)));
  return {
    screen,
    update: (next: CombData, capacityOf: CapacityOf) => screen.rerender(ui(next, capacityOf)),
    onOpen,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

/** The bar over the top of the map, which the camera keeps clear of. It wraps on a narrow pane. */
function hudElement(): HTMLElement {
  const hud = document.querySelector('[aria-label="Threads on the map"]')?.parentElement;
  if (!hud) throw new Error("The map has no filter bar");
  return hud;
}

/** The room the map keeps clear while the account dock is up and nothing covers its right side. */
const insetsNow = () => ({
  top: hudElement().offsetHeight + 24,
  right: 16,
  bottom: 68,
  left: 16,
});

const settledCamera = () =>
  vi.waitFor(() => {
    const snap = readFleetMapCamera();
    expect(snap).not.toBeNull();
    return snap!;
  });

/** Where every thread of the whole fleet is on the canvas. */
function threadPoints(data: CombData, canvas: HTMLCanvasElement, camera: Camera) {
  const { width, height } = canvas.getBoundingClientRect();
  return buildConstellationScene(
    data.threads,
    data.availableAccounts ?? [],
    { scope: "all", providerKey: null, accountKey: null, modelKey: null },
    "accounts",
  )
    .nodes.filter(({ kind }) => kind === "thread")
    .map((node) => ({
      node,
      ...projectPoint(node.x, node.y, node.z, camera, { width, height }, insetsNow()),
    }));
}

/** Stands in for the chat, and counts how many of it are on the page at once. */
function previewProbe() {
  const live = new Set<Element>();
  const stats = { peak: 0 };
  const attach = (node: HTMLElement | null) => {
    if (node === null) return;
    live.add(node);
    stats.peak = Math.max(stats.peak, live.size);
    return () => void live.delete(node);
  };
  const render = ({ title }: CombThread) => (
    <div>
      <button ref={attach} type="button">
        Chat of {title}
      </button>
      <textarea aria-label="Reply draft" />
    </div>
  );
  return { stats, render, shown: () => [...live].map((node) => node.textContent) };
}

describe("FleetMap browser interactions", () => {
  it("opens a thread on real browser double-click on a narrow pane even when click 1 mounts a sheet over it", async () => {
    // 10 threads give a spread starburst so the lowest orb sits under the narrow bottom sheet.
    const threads = Array.from({ length: 10 }, (_, index) =>
      makeThread(
        `t-${index}`,
        `Narrow pane thread ${index}`,
        ACCOUNT_CODEX,
        "alpha",
        index === 0 ? "needsYou" : "working",
      ),
    );
    const data = makeData(threads, [ACCOUNT_CODEX]);
    const onOpen = vi.fn();
    await using mounted = await mountMap(data, {
      width: 400,
      height: 650,
      view: { scope: "all", clusterMode: "accounts", railOpen: true },
      onOpen,
    });

    const canvas = await vi.waitFor(() => {
      const el = document.querySelector("canvas");
      expect(el).not.toBeNull();
      expect(el!.width).toBeGreaterThan(0);
      return el!;
    });
    // Trigger Fit so ResizeObserver and initial insets are settled and the exact live camera is recorded.
    await mounted.screen.getByRole("button", { name: "Fit" }).click();
    const settled = await settledCamera();

    const rect = canvas.getBoundingClientRect();
    const candidates = threadPoints(data, canvas, settled.camera)
      .filter(({ sx, sy }) => document.elementFromPoint(rect.left + sx, rect.top + sy) === canvas)
      .toSorted((a, b) => b.sy - a.sy);
    const lowest = candidates[0]!;

    // First verify single click mounts the sheet over that exact screen point.
    await userEvent.click(canvas, {
      position: { x: Math.round(lowest.sx), y: Math.round(lowest.sy) },
    });
    const inspector = await vi.waitFor(() => {
      const el = document.querySelector('section[aria-label="Thread details"]');
      if (el === null) {
        const branch = document.querySelector('section[aria-label="Branch actions"]')?.textContent;
        const live = document.querySelector('[aria-live="polite"]')?.textContent;
        throw new Error(
          `No Thread details after clicking (${Math.round(lowest.sx)}, ${Math.round(lowest.sy)}) for ${lowest.node.id}; branch=${branch}; live=${live}`,
        );
      }
      return el;
    });
    const hitAfterClick1 = document.elementFromPoint(rect.left + lowest.sx, rect.top + lowest.sy);
    expect(inspector.contains(hitAfterClick1)).toBe(true);

    // Dismiss the sheet, then perform a real browser double-click at that exact orb position.
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(document.querySelector('section[aria-label="Thread details"]')).toBeNull();
    });
    await userEvent.dblClick(canvas, {
      position: { x: Math.round(lowest.sx), y: Math.round(lowest.sy) },
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(lowest.node.thread);
  });

  it("reveals a hidden project cluster when quick-jumping from an empty live Projects map", async () => {
    const data = makeData([
      makeThread("t-quiet", "Quiet delta migration", ACCOUNT_CODEX, "delta", "quiet"),
    ]);
    await using mounted = await mountMap(data, {
      width: 1200,
      height: 760,
      view: {
        scope: "live",
        clusterMode: "projects",
        hiddenClusterIds: new Set(["project:laptop:delta"]),
        railOpen: true,
      },
    });

    const search = mounted.screen.getByRole("combobox", { name: "Search nodes" });
    await userEvent.click(search);
    await userEvent.type(search, "Quiet delta migration");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('ul[aria-label="Matching nodes"] li').length).toBe(1);
    });
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() => {
      const info = document.querySelector('section[aria-label="Node info"]');
      expect(info?.textContent).toContain("Quiet delta migration");
      expect(info?.textContent).toContain("Open thread");
    });
  });

  const URGENT_FLEET = [
    { ...makeThread("ask", "Approve the plan", ACCOUNT_CODEX, "alpha", "needsYou"), activityAt: 2 },
    { ...makeThread("broke", "Broken build", ACCOUNT_CLAUDE, "beta", "failed"), activityAt: 3 },
    makeThread("busy", "Busy work", ACCOUNT_CODEX, "alpha", "working"),
  ];
  const summary = () => document.querySelector('[aria-live="polite"]')?.textContent;
  const expectSelected = (title: string) =>
    vi.waitFor(() => expect(summary()).toContain(`Selected ${title}`));

  it("cycles urgent threads with the button and T, into hidden clusters and not while typing", async () => {
    await using mounted = await mountMap(makeData(URGENT_FLEET), {
      width: 1200,
      height: 760,
      view: { hiddenClusterIds: new Set([`account:${ACCOUNT_CLAUDE.key}`]) },
    });
    const { screen } = mounted;
    expect(summary()).toContain("1 of 2 clusters hidden");
    await screen.getByRole("button", { name: "Next urgent (2)" }).click();
    await expectSelected("Approve the plan");
    expect(summary()).toContain("1 of 2 clusters hidden");

    await userEvent.keyboard("t");
    await expectSelected("Broken build");
    expect(summary()).not.toContain("hidden");
    // The rail stays open, and the camera ends up on the thread.
    await expect.element(screen.getByRole("combobox", { name: "Search nodes" })).toBeVisible();
    await vi.waitFor(() => {
      const snap = readFleetMapCamera();
      const node = buildConstellationScene(
        URGENT_FLEET,
        [ACCOUNT_CODEX, ACCOUNT_CLAUDE],
        { scope: "live", providerKey: null, accountKey: null, modelKey: null },
        "accounts",
      ).byId.get("thread:laptop:broke")!;
      expect(snap?.mode).toBe("manual");
      expect(Math.hypot(snap!.camera.x - node.x, snap!.camera.y - node.y)).toBeLessThan(1);
    });
    await userEvent.keyboard("t");
    await expectSelected("Approve the plan");

    // Shift+T is a modified shortcut and must not advance triage.
    await userEvent.keyboard("{Shift>}T{/Shift}");
    expect(summary()).toContain("Selected Approve the plan");

    const search = screen.getByRole("combobox", { name: "Search nodes" });
    await userEvent.click(search);
    await userEvent.keyboard("t");
    await expect.element(search).toHaveValue("t");
    expect(summary()).toContain("Selected Approve the plan");
  });

  it("places nothing again when only the capacity changes", async () => {
    const data = makeData(URGENT_FLEET);
    await using mounted = await mountMap(data, { width: 1200, height: 760, view: {} });
    await mounted.screen.getByRole("button", { name: "Next urgent (2)" }).click();
    await expect.element(mounted.screen.getByText("No limit data")).toBeVisible();
    const settled = await vi.waitFor(() => {
      const snap = readFleetMapCamera();
      expect(snap?.mode).toBe("manual");
      return snap!;
    });
    // Only the last scene is kept, so this one comes back only if the map built no other since.
    const sceneNow = () =>
      buildConstellationScene(
        data.threads,
        data.availableAccounts ?? [],
        { scope: "live", providerKey: null, accountKey: null, modelKey: null },
        "accounts",
      );
    const before = sceneNow();
    const context = document.querySelector("canvas")!.getContext("2d")!;
    const paintSpy = vi.spyOn(context, "setTransform");
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    try {
      const fresh = () =>
        makeData(structuredClone(URGENT_FLEET), structuredClone([ACCOUNT_CODEX, ACCOUNT_CLAUDE]));
      await mounted.update(fresh(), () => CAPACITY);
      const info = mounted.screen.getByLabelText("Node info");
      await expect.element(info.getByText("42% left")).toBeVisible();
      expect(sceneNow()).toBe(before);
      expect(readFleetMapCamera()?.camera).toEqual(settled.camera);
      expect(rafSpy).toHaveBeenCalledTimes(1);

      // Painted first, since a frame still queued would hide one that the next update asks for.
      await vi.waitFor(() => expect(paintSpy).toHaveBeenCalled());
      rafSpy.mockClear();
      await mounted.update(fresh(), () => ({ ...CAPACITY }));
      expect(sceneNow()).toBe(before);
      expect(readFleetMapCamera()?.camera).toEqual(settled.camera);
      expect(rafSpy).toHaveBeenCalledTimes(0);
    } finally {
      rafSpy.mockRestore();
      paintSpy.mockRestore();
    }

    // A new title does reach the map, so a new scene would have shown above.
    const renamed = URGENT_FLEET.map((each) => ({ ...each, title: `${each.title} now` }));
    await mounted.update(makeData(renamed), () => CAPACITY);
    await expectSelected("Approve the plan now");
    expect(sceneNow()).not.toBe(before);
  });

  it("keeps one live chat at most, ends it with the pick, and leaves its keys alone", async () => {
    const probe = previewProbe();
    await using mounted = await mountMap(makeData(URGENT_FLEET), {
      width: 1400,
      height: 760,
      view: {},
      renderThreadPreview: probe.render,
    });
    const { screen } = mounted;
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    const pick = (name: RegExp) =>
      (screen.getByRole("option", { name }).element() as HTMLElement).click();
    const expectChats = (...titles: ReadonlyArray<string>) =>
      vi.waitFor(() => expect(probe.shown()).toEqual(titles.map((title) => `Chat of ${title}`)));
    expect(probe.shown()).toEqual([]);
    pick(/^Approve the plan/u);
    await expectChats("Approve the plan");
    pick(/^Broken build/u);
    await expectChats("Broken build");

    // A button, since typing in a field would keep these keys from the map anyway.
    await button("Chat of Broken build").click();
    await userEvent.keyboard("t/{Escape}");
    expect(probe.shown()).toEqual(["Chat of Broken build"]);
    await expect.element(button("Chat of Broken build")).toHaveFocus();
    const draft = screen.getByLabelText("Reply draft");
    await draft.click();
    await userEvent.keyboard("t/hi{ArrowLeft}{ArrowRight}{Escape}");
    await expect.element(draft).toHaveValue("t/hi");
    expect(probe.shown()).toEqual(["Chat of Broken build"]);

    pick(/^Codex, account/u);
    await expectChats();
    await expectSelected("Codex");

    await button("Next urgent (2)").click();
    await expectChats("Approve the plan");
    await button("Clusters").click();
    await expectChats();
    expect(summary()).toContain("Nothing selected");
    await expect.element(button("Codex visibility")).toBeVisible();

    pick(/^Busy work/u);
    await expectChats("Busy work");
    await draft.click();
    await userEvent.keyboard("ple");
    // It finishes, and with it the last live thread. A chat in use must not close for that, or the
    // rest of the reply would run the shortcuts of the map.
    const busy = (state: CombState) =>
      makeData([makeThread("busy", "Busy work", ACCOUNT_CODEX, "alpha", state)]);
    await mounted.update(busy("unread"), () => null);
    await userEvent.keyboard("at");
    await expect.element(draft).toHaveValue("pleat");
    await expect.element(draft).toHaveFocus();
    await expect.element(screen.getByText("0 threads", { exact: true })).toBeVisible();
    await mounted.update(busy("snoozed"), () => null);
    await expectChats();
    await mounted.update(makeData(URGENT_FLEET), () => null);
    pick(/^Busy work/u);
    await expectChats("Busy work");
    // Off the map and back, the thread must not start its chat again.
    await mounted.update(makeData(URGENT_FLEET.slice(0, 2)), () => null);
    await expectChats();
    await mounted.update(makeData(URGENT_FLEET), () => null);
    await expectSelected("Busy work");
    expect(probe.shown()).toEqual([]);

    pick(/^Broken build/u);
    await expectChats("Broken build");
    await button("Close thread preview").click();
    await expectChats();
    expect(probe.stats.peak).toBe(1);
  });

  it("opens a thread on a double click whose first click docks the chat and narrows the map", async () => {
    const data = makeData(
      [ACCOUNT_CODEX, ACCOUNT_CLAUDE].flatMap((account) =>
        Array.from({ length: 30 }, (_, index) =>
          makeThread(
            `${account.label}-${index}`,
            `${account.label} ${index}`,
            account,
            "a",
            "quiet",
          ),
        ),
      ),
    );
    const probe = previewProbe();
    await using mounted = await mountMap(data, {
      width: 1100,
      height: 900,
      view: { scope: "all", railOpen: false },
      renderThreadPreview: probe.render,
    });
    await mounted.screen.getByRole("button", { name: "Fit" }).click();
    const { camera } = await settledCamera();
    const canvas = document.querySelector("canvas")!;
    const wide = canvas.getBoundingClientRect().width;
    const outermost = threadPoints(data, canvas, camera).toSorted((a, b) => b.sx - a.sx)[0]!;
    // Out of what the chat leaves of the map, which is what makes this pick move the camera.
    expect(outermost.sx - wide / 2).toBeGreaterThan((wide - 440) / 2);
    const position = { x: Math.round(outermost.sx), y: Math.round(outermost.sy) };
    await userEvent.dblClick(canvas, { position });
    expect(mounted.onOpen).toHaveBeenCalledTimes(1);
    expect(mounted.onOpen).toHaveBeenCalledWith(outermost.node.thread);

    expect(probe.shown()).toEqual([`Chat of ${outermost.node.label}`]);
    await vi.waitFor(() => {
      const narrow = canvas.getBoundingClientRect().width;
      expect(narrow).toBe(wide - 440);
      const { sx } = threadPoints(data, canvas, readFleetMapCamera()!.camera).find(
        ({ node }) => node.id === outermost.node.id,
      )!;
      expect(sx).toBeCloseTo(narrow / 2, 0);
    });
  });

  it("sorts the account dock by remaining headroom descending, unknown last, and closes compact popover on outside pointer", async () => {
    const tiedIdle: CombAccount = { ...ACCOUNT_CODEX, key: "laptop:tied-idle", label: "Tied Idle" };
    const low: CombAccount = { ...ACCOUNT_CLAUDE, key: "laptop:low", label: "Low Cap" };
    const pctByKey: Record<string, number | null> = {
      [low.key]: 15,
      [ACCOUNT_CODEX.key]: 40,
      [tiedIdle.key]: 40,
      [ACCOUNT_CLAUDE.key]: 88,
    };
    const cap = (key: string): AccountCapacity | null => {
      const pct = pctByKey[key];
      return pct === undefined
        ? null
        : { label: `${pct}% left`, resetsIn: null, tone: "normal", remainingPct: pct, detail: "" };
    };
    const unknown: CombAccount = { ...ACCOUNT_CODEX, key: "laptop:unknown", label: "Unknown Cap" };
    await using mounted = await mountMap(
      makeData(URGENT_FLEET, [low, unknown, ACCOUNT_CODEX, tiedIdle, ACCOUNT_CLAUDE]),
      { width: 1200, height: 760, view: {}, capacityOf: ({ key }) => cap(key) },
    );
    const labels = mounted.screen
      .getByRole("group", { name: "Account limits" })
      .getByRole("button")
      .elements()
      .map((el) => el.querySelector("span > span:nth-child(2)")?.textContent?.trim() ?? "");
    expect(labels).toEqual(["Claude 1", "Tied Idle", "Codex", "Low Cap", "Unknown Cap"]);

    await page.viewport(900, 760);
    const strip = mounted.screen.getByRole("group", { name: "Account limits" }).element();
    await expect.poll(() => strip.scrollWidth > strip.clientWidth).toBe(true);
    expect(strip.scrollHeight).toBeLessThanOrEqual(strip.clientHeight);
    expect(getComputedStyle(strip, "::-webkit-scrollbar").height).toBe("6px");

    await page.viewport(500, 760);
    const trigger = mounted.screen.getByRole("button", { name: /Accounts · 5/u });
    await trigger.click();
    await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
    document
      .querySelector("canvas")!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps zoom controls clear of the overlay drawer at 800px, hides covered controls at 500px, and restores focus", async () => {
    const probe = previewProbe();
    await using mounted = await mountMap(makeData(URGENT_FLEET), {
      width: 800,
      height: 760,
      view: {},
      renderThreadPreview: probe.render,
    });
    const { screen } = mounted;
    await screen.getByRole("button", { name: "Next urgent (2)" }).click();
    const drawer = screen.getByRole("complementary", { name: "Thread preview" }).element();
    const zoom = screen.getByRole("group", { name: "Zoom" }).element();
    const dock = screen.getByRole("button", { name: /Accounts · 2/u }).element();
    expect(zoom.getBoundingClientRect().right).toBeLessThanOrEqual(
      drawer.getBoundingClientRect().left,
    );
    expect(dock.getBoundingClientRect().right).toBeLessThan(zoom.getBoundingClientRect().left);
    expect(hudElement().getBoundingClientRect().right).toBeLessThanOrEqual(
      drawer.getBoundingClientRect().left,
    );

    const mapList = screen.getByRole("listbox", { name: "Fleet map constellation" });
    await screen.getByRole("button", { name: "Close thread preview" }).click();
    await expect.element(mapList).toHaveFocus();

    await page.viewport(744, 760);
    await screen.getByRole("button", { name: "Open map panel" }).click();
    const { left } = screen.getByLabelText("Map panel").element().getBoundingClientRect();
    expect(hudElement().getBoundingClientRect().right).toBeLessThan(left);
    expect(zoom.getBoundingClientRect().right).toBeLessThan(left);
    const folded = screen.getByRole("button", { name: /Accounts · 2/u }).element();
    expect(folded.getBoundingClientRect().right).toBeLessThan(zoom.getBoundingClientRect().left);
    await screen.getByRole("button", { name: "Collapse map panel" }).click();

    await page.viewport(500, 760);
    await screen.getByRole("button", { name: "Next urgent (2)" }).click();
    const sheet = screen.getByRole("complementary", { name: "Thread preview" });
    await expect.element(sheet).toBeVisible();
    const closeSheet = screen.getByRole("button", { name: "Close thread preview" });
    await expect.element(closeSheet).toHaveFocus();
    expect(screen.getByRole("group", { name: "Zoom" }).elements()).toHaveLength(0);
    expect(screen.getByRole("button", { name: /Accounts · 2/u }).elements()).toHaveLength(0);
    // Covered canvas stays inert: focusing it or pressing map navigation keys does nothing.
    const coveredMap = document.querySelector<HTMLElement>(
      '[aria-label="Fleet map constellation"]',
    )!;
    expect(coveredMap.closest("[inert]")).not.toBeNull();
    coveredMap.focus();
    await expect.element(closeSheet).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowRight}");
    expect(probe.shown()).toEqual(["Chat of Approve the plan"]);

    await closeSheet.click();
    await expect.element(screen.getByRole("group", { name: "Zoom" })).toBeVisible();
    expect(coveredMap.closest("[inert]")).toBeNull();
    await expect.element(mapList).toHaveFocus();

    // Picking a hub from the sheet's Neighbors list also unmounts the sheet and restores map focus.
    await screen.getByRole("button", { name: "Next urgent (2)" }).click();
    await screen.getByRole("button", { name: /^Neighbors \(/u }).click();
    await screen.getByRole("button", { name: "Codex" }).click();
    expect(screen.getByRole("complementary", { name: "Thread preview" }).elements()).toHaveLength(
      0,
    );
    await expectSelected("Codex");
    expect(coveredMap.closest("[inert]")).toBeNull();
    await expect.element(mapList).toHaveFocus();
  });

  it.each([500, 400])(
    "hides covered filter controls and keeps them out of Shift+Tab behind the narrow rail at %ipx",
    async (width) => {
      await using mounted = await mountMap(makeData(URGENT_FLEET), {
        width,
        height: 760,
        view: { providerKey: "codex" },
      });
      const { screen } = mounted;
      await expect.element(screen.getByRole("button", { name: "Clear" })).toBeVisible();
      const openPanel = screen.getByRole("button", { name: "Open map panel" });
      await expect.element(openPanel).toBeVisible();
      (openPanel.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter>4/}");

      const search = screen.getByRole("combobox", { name: "Search nodes" });
      await expect.element(search).toHaveFocus();
      expect(screen.getByRole("button", { name: "Clear" }).elements()).toHaveLength(0);
      expect(screen.getByRole("group", { name: "Zoom" }).elements()).toHaveLength(0);
      const coveredMap = document.querySelector<HTMLElement>(
        '[aria-label="Fleet map constellation"]',
      )!;
      expect(coveredMap.closest("[inert]")).not.toBeNull();

      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      expect(coveredMap.closest("[inert]")!.contains(document.activeElement)).toBe(false);

      // Select a hub, reopen the narrow rail, and clear selection without losing focus to body.
      await screen.getByRole("button", { name: "Go to Codex" }).click();
      await expectSelected("Codex");
      await screen.getByRole("button", { name: "Open map panel" }).click();
      await screen.getByRole("button", { name: "Clear selection" }).click();
      expect(document.querySelector('section[aria-label="Node info"]')).toBeNull();
      await expect.element(screen.getByRole("combobox", { name: "Search nodes" })).toHaveFocus();

      await screen.getByRole("button", { name: "Collapse map panel" }).click();
      await expect.element(screen.getByRole("button", { name: "Clear" })).toBeVisible();
      await expect
        .element(screen.getByRole("listbox", { name: "Fleet map constellation" }))
        .toHaveFocus();
    },
  );

  it("goes back to a picked hub and to the whole map after panning, by pointer and by keyboard", async () => {
    await using mounted = await mountMap(makeData(URGENT_FLEET), {
      width: 1200,
      height: 760,
      view: {},
    });
    const { screen } = mounted;
    const canvas = document.querySelector("canvas")!;
    const cameraNow = () => readFleetMapCamera()!.camera;
    const expectCamera = ({ x, y, scale }: Camera) =>
      vi.waitFor(() => {
        const now = cameraNow();
        expect(now.x).toBeCloseTo(x, 0);
        expect(now.y).toBeCloseTo(y, 0);
        expect(now.scale).toBeCloseTo(scale, 2);
      });
    const panAway = async () => {
      const { x } = cameraNow();
      const { left, top, width, height } = canvas.getBoundingClientRect();
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          deltaX: 300,
          clientX: left + width / 2,
          clientY: top + height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
      await vi.waitFor(() => expect(Math.abs(cameraNow().x - x)).toBeGreaterThan(20));
    };

    const fitButton = screen.getByRole("button", { name: "Fit", exact: true });
    await fitButton.click();
    const whole = (await settledCamera()).camera;
    const goToCodex = screen.getByRole("button", { name: "Go to Codex" });
    await goToCodex.click();
    await expectSelected("Codex");
    await vi.waitFor(() => expect(cameraNow().scale).not.toBeCloseTo(whole.scale, 2));
    const hub = cameraNow();

    // The hub stays picked all along, so nothing else is there to move the camera.
    await panAway();
    await goToCodex.click();
    await expectCamera(hub);
    await panAway();
    (goToCodex.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expectCamera(hub);
    await panAway();
    await userEvent.fill(screen.getByRole("combobox", { name: "Search nodes" }), "Codex");
    await userEvent.keyboard("{Enter}");
    await expectCamera(hub);

    await fitButton.click();
    await expectCamera(whole);
    await panAway();
    screen.getByRole("listbox", { name: "Fleet map constellation" }).element().focus();
    await userEvent.keyboard("0");
    await expectCamera(whole);
  });

  it("ignores repeated Enter in SearchBox when reopening the narrow rail with a retained query", async () => {
    await using mounted = await mountMap(makeData(URGENT_FLEET), {
      width: 1200,
      height: 760,
      view: {},
    });
    const { screen } = mounted;
    const search = screen.getByRole("combobox", { name: "Search nodes" });
    await search.click();
    await userEvent.type(search, "Approve");
    await vi.waitFor(() => {
      expect(document.querySelectorAll('ul[aria-label="Matching nodes"] li').length).toBe(1);
    });

    await page.viewport(500, 760);
    const openPanel = screen.getByRole("button", { name: "Open map panel" });
    await expect.element(openPanel).toBeVisible();
    (openPanel.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter>4/}");

    await expect.element(screen.getByRole("combobox", { name: "Search nodes" })).toHaveFocus();
    await expect
      .element(screen.getByRole("combobox", { name: "Search nodes" }))
      .toHaveValue("Approve");
    expect(summary()).toContain("Nothing selected");
  });
});

it("finds old subagents beyond the first page and follows their parent across accounts", async () => {
  await using stack = new AsyncDisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss + combCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  await page.viewport(1280, 820);
  const root = makeThread("root", "Original task", ACCOUNT_CODEX, "core", "settled");
  const child = {
    ...makeThread("agent", "Earlier investigation", ACCOUNT_CLAUDE, "core", "settled"),
    parentKey: root.key,
    isSubagent: true,
    activityAt: root.activityAt - 86400000 * 14,
  };
  const threads = [
    root,
    child,
    ...Array.from({ length: 100 }, (_, i) => ({
      ...makeThread("t" + i, "Job " + i, ACCOUNT_CODEX, "app" + i, "quiet"),
      parentKey: i ? "laptop:t0" : null,
    })),
  ];
  const screen = stack.use(
    await render(
      <SharedTooltipProvider>
        <div className="flex h-screen flex-col bg-background">
          <HistoryExplorer
            threads={threads}
            now={root.activityAt}
            loading={false}
            failed={false}
            connected={1}
            refresh={vi.fn()}
            onOpen={vi.fn()}
          />
        </div>
      </SharedTooltipProvider>,
    ),
  );
  const status = screen.getByRole("status");
  await expect.element(status).toHaveTextContent("102 threads");
  const older = screen.getByRole("button", { name: /Claude 1.*1 subagent/ });
  await older.click();
  await expect.element(status).toHaveTextContent("1–1 of 1");
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await screen.getByRole("button", { name: "Compare", exact: true }).click();
  await expect.element(screen.getByText(/Previous ·/)).toBeVisible();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  const start = screen.getByRole("slider", { name: "Start date" });
  await expect.element(start).toBeVisible();
  await start.element().focus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(status).toHaveTextContent("101 threads");
  await expect.element(older).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Compare", exact: true }).click();
  await expect.element(screen.getByText(/previous period is incomplete/)).toBeVisible();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await screen.getByRole("button", { name: "Show threads" }).click();
  await expect.element(status).toHaveTextContent("1–96 of 101");
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await screen.getByRole("button", { name: "All dates" }).click();
  await screen.getByRole("searchbox").fill("Earlier investigation");
  await screen.getByRole("button", { name: /Earlier investigation.*Subagent/ }).click();
  await expect
    .element(screen.getByRole("button", { name: "Parent · Original task" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "View family" }).click();
  await expect.element(status).toHaveTextContent("1–2 of 2");
  await expect.element(screen.getByRole("button", { name: "Timeline", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(screen.getByRole("searchbox")).toHaveValue("Earlier investigation");
  await expect.element(status).toHaveTextContent("1–1 of 1");

  // Every project stays reachable, a page at a time, and a pick keeps its page in its family.
  await screen.getByRole("searchbox").fill("");
  await screen.getByRole("button", { name: "Projects", exact: true }).click();
  await expect.element(status).toHaveTextContent("1–48 of 101 projects · 102 threads");
  await expect.element(screen.getByText("48 of 101 projects on the map")).toBeVisible();
  await screen.getByRole("button", { name: "Next projects" }).click();
  await screen.getByRole("button", { name: "Next projects" }).click();
  await expect.element(status).toHaveTextContent("97–101 of 101 projects · 102 threads");
  await screen.getByRole("button", { name: /^app99/ }).click();
  await screen.getByRole("button", { name: /^Job 99/ }).click();
  await screen.getByRole("button", { name: "View family" }).click();
  await expect.element(status).toHaveTextContent("97–100 of 100");
  await expect
    .element(screen.getByRole("button", { name: /^Job 99/, pressed: true }))
    .toBeVisible();
});

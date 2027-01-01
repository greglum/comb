import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import { environmentThreadShells } from "../../state/threads";
import { makeThreadFixture } from "../../test-fixtures";
import type { CombData } from "../host";
import { DIMENSION_LABELS } from "../labels";
import {
  makeCombProject,
  makeCombThread,
  mountComb,
  seedAtom,
  combOutline,
} from "../combHarness.browser";
import type { CombFilter, CombMachine, CombState, CombThread } from "../types";
import type { CombActions } from "../useCombActions";

const NOW = Date.parse("2026-12-30T18:00:00.000Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const VIEWS = ["state", "project", "account", "agent"] as const;
type View = (typeof VIEWS)[number];

/** `app` and `docs` are on the laptop, `site` is on the server. Each has a picture to look for. */
const PLACES = {
  app: { machine: "laptop", icon: "🦊" },
  docs: { machine: "laptop", icon: "🐙" },
  site: { machine: "server", icon: "🐳" },
} as const;
type Place = keyof typeof PLACES;
const PLACE_IDS = Object.keys(PLACES) as ReadonlyArray<Place>;
const MACHINE_LABELS = { laptop: "Laptop", server: "Server" } as const;

const PROJECTS = PLACE_IDS.map((id) =>
  makeCombProject(id, {
    environmentId: EnvironmentId.make(PLACES[id].machine),
    projectIcon: { kind: "emoji", emoji: PLACES[id].icon },
  }),
);
const MACHINES = new Map<string, CombMachine>([
  ["laptop", { key: "laptop", label: "Laptop", kind: "laptop", isLocal: true, colorSlot: 0 }],
  ["server", { key: "server", label: "Server", kind: "server", isLocal: false, colorSlot: 1 }],
]);
const CODEX = {
  instanceId: "codex",
  driverKind: "codex",
  displayName: "Codex",
  status: "ready",
  snapshot: { driver: "codex", models: [], status: "ready", auth: { status: "authenticated" } },
};
const PROVIDERS = new Map(
  [...MACHINES.keys()].map((id) => [id, new Map([["codex", CODEX]])]),
) as unknown as CombData["providers"];

function thread(id: string, place: Place, state: CombState, more: Partial<CombThread> = {}) {
  const { machine } = PLACES[place];
  return makeCombThread(id, {
    ref: { environmentId: EnvironmentId.make(machine), threadId: ThreadId.make(id) },
    state,
    project: { key: `${machine}:${place}`, label: place },
    activityAt: NOW - DAY,
    workingSince: state === "working" ? NOW - 5 * MINUTE : null,
    snoozedUntil: state === "snoozed" ? NOW + DAY : null,
    ...more,
  });
}
const prs = (total: number, checks: "passing" | "failing") => ({
  pullRequests: total,
  prSummary: { open: total, draft: 0, merged: 0, closed: 0, total, checks },
});

/** Comb with every group open, so each thread has a row to look at. */
async function openComb({
  threads,
  view = "state",
  multiMachine = false,
  filters = [],
  query = "",
  width = 348,
  viewport = 1400,
}: {
  threads: ReadonlyArray<CombThread>;
  view?: View;
  multiMachine?: boolean;
  filters?: ReadonlyArray<CombFilter>;
  query?: string;
  width?: number;
  viewport?: number;
}) {
  await using stack = new AsyncDisposableStack();
  for (const { ref } of threads) {
    const shell = makeThreadFixture({ environmentId: ref.environmentId, id: ref.threadId });
    seedAtom(stack, environmentThreadShells.quietThreadShellAtom(ref), shell);
  }
  const open = { default: true, overrides: [] };
  const { screen, updateThreads } = await mountComb(stack, {
    data: {
      threads,
      projects: PROJECTS,
      providers: PROVIDERS,
      // Known in both cases, so only the flag can keep the icons away.
      machines: MACHINES,
      multiMachine,
      now: NOW,
    },
    actions: {} as CombActions,
    cut: { groupBy: [view], filters, includeSettled: true },
    stored: {
      expansion: { now: Object.fromEntries(VIEWS.map((each) => [each, open])) },
      widths: { threads: width },
    },
    router: query === "" ? "/" : `/?q=${query}`,
    viewport: [viewport, 900],
  });
  const { tree, focusTree } = combOutline(screen);

  await expect.element(tree).toBeVisible();
  const search = screen.getByRole("combobox", { name: "Search or filter threads" });
  // Off the rows, where an earlier test can have left the pointer.
  await search.hover();
  const nav = screen.getByRole("navigation", { name: "Threads" }).element() as HTMLElement;
  const owned = stack.move();

  /** The drawn rows from top to bottom, each with the heading it stands under. */
  const rows = () => {
    let heading: string | null = null;
    return [...nav.querySelectorAll<HTMLElement>("[role=treeitem]")]
      .map((element) => ({ element, top: element.getBoundingClientRect().top }))
      .sort((a, b) => a.top - b.top)
      .map(({ element }) => {
        const title = element.querySelector("[data-comb-title]")?.textContent ?? null;
        if (title === null) heading = element.querySelector(".truncate")!.textContent;
        return { element, title, heading: title && element.ariaLevel !== "2" ? null : heading };
      });
  };
  const threadRows = () =>
    rows().flatMap((row) => (row.title === null ? [] : [{ ...row, title: row.title }]));
  const elementOf = (title: string | null, heading?: string) => {
    const isWanted = (row: ReturnType<typeof rows>[number]) =>
      row.title === title && (title !== null || row.heading === heading);
    const row = rows().find(isWanted);
    if (row === undefined) throw new Error(`No row for ${title ?? heading}`);
    return row.element;
  };
  const rowOf = (title: string) => elementOf(title);
  const showsView = (view: View) => {
    const name = new RegExp(`grouped by ${DIMENSION_LABELS[view]}$`, "u");
    return expect.element(screen.getByRole("tree", { name })).toBeVisible();
  };
  return {
    tree,
    nav,
    search,
    rows,
    threadRows,
    rowOf,
    showsView,
    updateThreads,
    titlesUnder: (name: string | null) =>
      threadRows().flatMap(({ title, heading }) => (heading === name ? [title] : [])),
    heading: (name: string) => elementOf(null, name),
    pressV: async (expected: View) => {
      focusTree();
      await userEvent.keyboard("v");
      await showsView(expected);
    },
    /** Picks a grouping in the display menu. */
    pickView: async (next: View) => {
      await screen.getByRole("button", { name: /Group & display options/ }).click();
      await page.getByRole("menuitemradio", { name: DIMENSION_LABELS[next], exact: true }).click();
      await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
      await showsView(next);
    },
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

const locate = (element: Element): Locator => page.elementLocator(element);
const machineIcons = (within: Element) =>
  Array.from(within.querySelectorAll('[class*="comb-machine-"]'), (icon) => icon.textContent);
/** Whether an element stands between the left and right edges of another. */
const fits = (element: Element | Range, within: Element) => {
  const box = element.getBoundingClientRect();
  const bounds = within.getBoundingClientRect();
  return box.left >= bounds.left - 1 && box.right <= bounds.right + 1;
};
const spread = (values: ReadonlyArray<number>) => Math.max(...values) - Math.min(...values);

/** Ranks that agree with neither urgency nor title, so only the user's own order explains them. */
const PINNED = [
  thread("pin z", "app", "quiet", { pinned: true, pinRank: 0 }),
  thread("pin m", "site", "working", { pinned: true, pinRank: 1 }),
  thread("pin a", "app", "needsYou", { pinned: true, pinRank: 2 }),
];
const root = thread("a1", "app", "needsYou");
const MIXED = [
  ...PINNED.toReversed(),
  thread("pin snoozed", "app", "snoozed", { pinned: true, pinRank: 3 }),
  thread("pin settled", "site", "settled", { pinned: true, pinRank: 4 }),
  root,
  thread("a2", "app", "working"),
  thread("a3", "app", "quiet"),
  thread("s1", "site", "unread"),
  thread("s2", "site", "quiet"),
];
const FAMILY = { parentKey: root.key, rootKey: root.key, isSubagent: true };
const CHILD = thread("a1 child", "app", "quiet", FAMILY);

describe("Comb sidebar views", () => {
  it("switches views on V alone, with the search and filters kept and no tab bar", async () => {
    await using comb = await openComb({
      threads: [
        thread("river one", "app", "needsYou"),
        thread("river two", "app", "working"),
        thread("other", "app", "needsYou"),
        thread("river site", "site", "needsYou"),
      ],
      filters: [{ dimension: "project", keys: ["laptop:app"] }],
      query: "ri",
    });
    const isIntact = async () => {
      await vi.waitFor(() =>
        expect(comb.threadRows().map(({ title }) => title)).toEqual(["river one", "river two"]),
      );
      await expect.element(comb.search).toHaveValue("ri");
      expect(comb.nav.querySelectorAll("[role=tablist], [role=tab]")).toHaveLength(0);
    };
    await comb.showsView("state");
    await isIntact();
    for (const other of ["project", "account", "agent"] as const) {
      await (other === "project" ? comb.pressV(other) : comb.pickView(other));
      await isIntact();
      await comb.pressV("state");
      await isIntact();
    }

    await comb.search.click();
    await userEvent.keyboard("{End}v");
    await expect.element(comb.search).toHaveValue("riv");
    await comb.showsView("state");

    // Removing a filter from the keyboard removes the button under the focus.
    const chip = page.getByRole("button", { name: "Remove filter Project: app" });
    (chip.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(chip).not.toBeInTheDocument();
    await expect.element(comb.tree).toHaveFocus();
    await comb.search.fill("nothing has this title");
    const clear = page.getByRole("button", { name: "Clear filters" });
    await expect.element(clear).toBeVisible();
    (clear.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(clear).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(document.activeElement?.closest('[data-comb-column="outline"]')).not.toBeNull(),
    );
  });

  it("keeps active pins on top in the user's order in every view, and each thread once", async () => {
    await using comb = await openComb({ threads: [...MIXED, CHILD] });
    for (const view of VIEWS) {
      if (view !== "state") await comb.pickView(view);
      const expected = view === "agent" ? [...MIXED, CHILD] : MIXED;
      const titles = (all: ReadonlyArray<{ title: string }>) =>
        all.map((each) => each.title).sort();
      await vi.waitFor(() => expect(titles(comb.threadRows())).toEqual(titles(expected)));
      expect(comb.rows()[0]).toMatchObject({ title: null, heading: "Pinned" });
      expect(comb.titlesUnder("Pinned")).toEqual(["pin z", "pin m", "pin a"]);
      if (view === "state") {
        expect(comb.titlesUnder("Snoozed")).toEqual(["pin snoozed"]);
        expect(comb.titlesUnder("Settled")).toEqual(["pin settled"]);
      }
      for (const { title, project } of PINNED) {
        expect(comb.rowOf(title).textContent).toContain(PLACES[project.label as Place].icon);
        expect(comb.rowOf(title).querySelector(".lucide-pin")).toBeNull();
      }
      // The pin still marks one that stands elsewhere.
      expect(comb.rowOf("pin snoozed").querySelector(".lucide-pin")).not.toBeNull();
      // Under its own project, the heading alone has the picture.
      expect(comb.rowOf("a2").textContent?.includes(PLACES.app.icon)).toBe(view !== "project");
    }

    await locate(comb.heading("Pinned")).click();
    await vi.waitFor(() => expect(comb.titlesUnder("Pinned")).toEqual([]));
    expect(comb.heading("Pinned").ariaExpanded).toBe("false");
    await locate(comb.heading("Pinned")).click();
    await vi.waitFor(() => expect(comb.titlesUnder("Pinned")).toHaveLength(3));
  });

  it("offers only folding on the Pinned heading", async () => {
    await using comb = await openComb({ threads: MIXED, view: "project" });
    const buttons = (name: string) =>
      Array.from(comb.heading(name).parentElement!.querySelectorAll("button"), (b) => b.ariaLabel);
    await vi.waitFor(() => expect(comb.titlesUnder("Pinned")).toHaveLength(3));
    await locate(comb.heading("app")).hover();
    expect(buttons("app")).toEqual(["Show only app", "New thread in app"]);
    await locate(comb.heading("Pinned")).hover();
    expect(buttons("Pinned")).toEqual([]);

    const menuOf = async (name: string) => {
      await locate(comb.heading(name)).click({ button: "right" });
      const menu = page.getByRole("menu");
      await expect.element(menu).toBeVisible();
      const items = Array.from(
        menu.element().querySelectorAll("[role=menuitem], [role=separator]"),
        (item) => item.textContent || "(separator)",
      );
      await userEvent.keyboard("{Escape}");
      await expect.element(menu).not.toBeInTheDocument();
      return items;
    };
    const all = ["Expand all", "Collapse all", "Reset expansion"];
    expect(await menuOf("Pinned")).toEqual(["Collapse", ...all]);
    const review = expect.stringMatching(/eligible threads/u);
    const own = ["New thread in app", "Show only app", review, "Collapse", "(separator)"];
    expect(await menuOf("app")).toEqual([...own, ...all]);
  });

  it("offers to reset the expansion only while it is changed, and keeps the focus", async () => {
    await using comb = await openComb({ threads: MIXED, view: "project" });
    const trigger = comb.nav.querySelector<HTMLElement>('[aria-label*="Group & display options"]')!;
    const reset = page.getByRole("menuitem", { name: "Reset expansion" });
    const open = async () => {
      await locate(trigger).click();
      await expect.element(page.getByRole("menuitem", { name: "Expand all groups" })).toBeVisible();
    };
    // The harness stores every group as opened.
    await open();
    (reset.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    await expect.element(locate(trigger)).toHaveFocus();
    await open();
    expect(reset.elements()).toHaveLength(0);
  });

  it.each([false, true])("names machines only where it helps (several: %s)", async (several) => {
    await using comb = await openComb({ threads: MIXED, multiMachine: several });
    for (const view of VIEWS) {
      if (view !== "state") await comb.pickView(view);
      await vi.waitFor(() => expect(comb.threadRows()).toHaveLength(MIXED.length));
      if (!several) {
        expect(machineIcons(comb.nav)).toEqual([]);
        continue;
      }
      for (const { element, title, heading } of comb.rows()) {
        const own = MIXED.find((each) => each.title === title);
        // Under a project's heading, only the heading names the machine.
        const byHeading = view === "project" && heading !== "Pinned";
        const place = byHeading ? (own ? null : heading) : own?.project.label;
        const icons = place ? [MACHINE_LABELS[PLACES[place as Place].machine]] : [];
        const at = `${view}: ${title ?? `heading ${heading}`}`;
        expect({ at, icons: machineIcons(element) }).toEqual({ at, icons });
      }
    }
  });
});

const SLOTS = ["checks", "pr", "age", "provider"] as const;
const slotOf = (row: Element, slot: (typeof SLOTS)[number]) =>
  row.querySelector<HTMLElement>(`[data-comb-slot="${slot}"]`)!;

/** The text and marks a slot paints, without what only a screen reader gets. */
function paintedIn(slot: Element): ReadonlyArray<Element | Range> {
  const marks = [...slot.querySelectorAll("svg, span[aria-hidden]")];
  if (marks.length > 0 || slot.textContent === "") return marks;
  const range = document.createRange();
  range.selectNodeContents(slot);
  return [range];
}

describe("Comb sidebar rows", () => {
  it.each([
    { viewport: 1400, action: 24, views: ["state", "project"] },
    { viewport: 480, action: 28, views: ["project"] },
  ] as const)(
    "lines the rail up at $viewport px, and a hover moves no title and covers no mark",
    async ({ viewport, action, views }) => {
      const project = { key: "laptop:app", label: "A project name far too long for its heading" };
      const threads = [
        thread("lone", "app", "quiet", { project, ...prs(12, "passing") }),
        thread("busy", "docs", "unread", { runningSubagents: 3, ...prs(2, "failing") }),
        thread("reviewed", "site", "unread", prs(1, "passing")),
        thread("old", "docs", "quiet", { activityAt: NOW - 335 * DAY }),
        thread("running", "docs", "working"),
        thread("pinned", "site", "quiet", { pinned: true, pinRank: 0, ...prs(12, "passing") }),
      ];
      await using comb = await openComb({ threads, view: views[0], multiMachine: true, viewport });
      /** Hovers a row, whose actions must start to the right of what it keeps in sight. */
      const hoverBeside = async (row: HTMLElement, kept: Element) => {
        await locate(row).hover();
        const buttons = [...row.parentElement!.querySelectorAll("button")];
        expect(buttons).toHaveLength(2);
        const { left, width } = buttons[0]!.getBoundingClientRect();
        expect(width).toBe(action);
        expect(left).toBeGreaterThanOrEqual(kept.getBoundingClientRect().right);
      };
      for (const view of views) {
        if (view !== views[0]) await comb.pressV(view);
        await vi.waitFor(() => expect(comb.threadRows()).toHaveLength(threads.length));
        const rows = comb.threadRows().map(({ element }) => element);
        for (const slot of SLOTS) {
          const xs = rows.map((row) => slotOf(row, slot).getBoundingClientRect().x);
          expect(spread(xs), `${view} ${slot}`).toBeLessThanOrEqual(1);
          for (const row of rows) {
            // What a slot holds stays in it, or a wide value would run into its neighbour.
            const own = slotOf(row, slot);
            for (const mark of paintedIn(own)) expect(fits(mark, own), row.textContent).toBe(true);
          }
        }
        const text = (title: string, slot: (typeof SLOTS)[number]) =>
          slotOf(comb.rowOf(title), slot).textContent;
        expect([text("old", "age"), text("running", "age")]).toEqual(["11mo", "5m"]);
        expect(text("busy", "pr")).toBe("22 open pull requests");
        expect(slotOf(comb.rowOf("busy"), "checks").innerHTML).toContain("Checks failing");
        for (const row of rows) expect(slotOf(row, "provider").querySelector("svg")).not.toBeNull();

        for (const { title } of threads) {
          const row = comb.rowOf(title);
          const box = () =>
            row.querySelector("[data-comb-title]")!.getBoundingClientRect().toJSON();
          const age = slotOf(row, "age");
          await comb.search.hover();
          const rest = box();
          expect(getComputedStyle(age).visibility).toBe("visible");
          await hoverBeside(row, slotOf(row, "pr"));
          await vi.waitFor(() => expect(getComputedStyle(age).visibility).toBe("hidden"));
          expect(box()).toEqual(rest);
        }
      }

      const heading = comb.heading(project.label);
      const label = heading.querySelector(".truncate")!;
      if (viewport === 1400) expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
      await hoverBeside(heading, heading.querySelector('[class*="comb-machine-"]')!);
    },
  );

  it("keeps calm rows to one line, and says why a thread waits without a hover", async () => {
    const calm = (["quiet", "working", "unread", "snoozed"] as const).map((state) =>
      thread(`calm ${state}`, "app", state),
    );
    const reasons = ["approval", "question", "limit", "error"] as const;
    const waiting = reasons.map((reason, index) =>
      thread(`w ${reason}`, "app", index < 2 ? "needsYou" : "failed", {
        attentionReason: reason,
        limitStopped: reason === "limit",
        note: `Waits for ${reason}`,
      }),
    );
    await using comb = await openComb({ threads: [...calm, ...waiting] });
    await vi.waitFor(() => expect(comb.threadRows()).toHaveLength(8));
    const weight = (title: string) =>
      getComputedStyle(comb.rowOf(title).querySelector("[data-comb-title]")!).fontWeight;
    for (const { title } of calm) {
      expect(comb.rowOf(title).getBoundingClientRect().height, title).toBe(32);
    }
    // A quiet row has nothing where the others have their mark.
    expect(comb.rowOf("calm quiet").firstElementChild!.childElementCount).toBe(0);
    expect([weight("calm quiet"), weight("w approval")]).toEqual(["400", "500"]);

    const marks = waiting.map(({ title, note }) => {
      const row = comb.rowOf(title);
      const box = row.getBoundingClientRect();
      expect(box.height, title).toBe(48);
      const reason = [...row.querySelectorAll("[dir=auto]")].find(
        (each) => each.textContent === note,
      )!;
      const seen = { opacityProperty: true, visibilityProperty: true };
      expect(reason.checkVisibility(seen)).toBe(true);
      const line = reason.getBoundingClientRect();
      const above = row.querySelector("[data-comb-title]")!.getBoundingClientRect();
      expect(line.top).toBeGreaterThanOrEqual(above.bottom - 1);
      expect(line.bottom).toBeLessThanOrEqual(box.bottom);
      const mark = row.firstElementChild!;
      expect(mark.getBoundingClientRect().width).toBeGreaterThan(0);
      return mark.outerHTML;
    });
    expect(new Set(marks).size).toBe(waiting.length);
  });
});

const DENSE_STATES = ["needsYou", "failed", "unread", "working", "quiet", "snoozed"] as const;
const DENSE = Array.from({ length: 198 }, (_, index) => {
  const state = DENSE_STATES[index % DENSE_STATES.length]!;
  const waits = state === "needsYou" || state === "failed";
  const title = `${index} Reconcile the streaming parser with the retry queue after a reconnect`;
  return thread(title, PLACE_IDS[(index % 7) % PLACE_IDS.length]!, state, {
    activityAt: NOW - index * 2 * DAY,
    runningSubagents: index % 5 === 0 ? 12 : 0,
    ...(index % 3 === 0 ? prs((index % 11) + 1, index % 2 === 0 ? "passing" : "failing") : {}),
    ...(index < 6 ? { pinned: true, pinRank: index } : {}),
    note: waits ? "Waiting for approval to run the whole migration again" : null,
  });
});

describe("Comb sidebar row heights", () => {
  it("knows every height before it is drawn, and follows a thread that calms down", async () => {
    const waiting = Array.from({ length: 40 }, (_, index) =>
      thread(`wait ${index}`, "app", "needsYou", { activityAt: NOW - index, note: "Approval" }),
    );
    const calm = Array.from({ length: 40 }, (_, index) =>
      thread(`calm ${index}`, "app", "quiet", { activityAt: NOW - DAY - index }),
    );
    // In one project, so a thread keeps its row and the list its cached height.
    await using comb = await openComb({ threads: [...waiting, ...calm], view: "project" });
    const scroller = comb.tree.element().querySelector<HTMLElement>("[role=group]")!;
    const full = 2 + 32 + 40 * 48 + 40 * 32 + 12;
    const isAligned = (total: number) =>
      vi.waitFor(() => {
        expect(scroller.scrollHeight).toBe(total);
        const bounds = scroller.getBoundingClientRect();
        // A row the list keeps for later can stand anywhere out of view.
        const boxes = comb
          .rows()
          .map(({ element }) => element.getBoundingClientRect())
          .filter((box) => box.bottom > bounds.top && box.top < bounds.bottom);
        expect(boxes[0]!.top).toBeLessThanOrEqual(bounds.top + 3);
        expect(boxes.at(-1)!.bottom).toBeGreaterThanOrEqual(bounds.bottom - 13);
        for (const [index, box] of boxes.slice(1).entries()) {
          expect(Math.abs(box.top - boxes[index]!.bottom)).toBeLessThanOrEqual(1);
        }
      });
    await isAligned(full);

    const [first, ...others] = waiting;
    for (const [note, height] of [
      [null, 32],
      ["Approval", 48],
    ] as const) {
      await comb.updateThreads([{ ...first!, note }, ...others, ...calm]);
      await isAligned(full - 48 + height);
      expect(comb.rowOf("wait 0").getBoundingClientRect().height).toBe(height);
    }

    // Across the change from tall to short rows, and to the end.
    for (const top of [40 * 48 - 300, full]) {
      scroller.scrollTo({ top });
      await vi.waitFor(() => comb.rowOf(top === full ? "calm 39" : "calm 0"));
      await isAligned(full);
    }
  });
});

describe("Comb sidebar at 288px with 198 threads", () => {
  it("cuts nothing off, and mounts only the rows in view without a gap", async () => {
    await using comb = await openComb({ threads: DENSE, multiMachine: true, width: 288 });
    const { nav } = comb;
    expect(nav.getBoundingClientRect().width).toBe(288);

    const controls = [...nav.querySelectorAll<HTMLElement>("button, input")].filter(
      (each) => each.closest("[role=tree]") === null && each.checkVisibility(),
    );
    const names = controls.map((each) => each.ariaLabel).join("\n");
    const counts = ["Needs you: 33", "Blocked: 33", "To read: 33", "Working: 33"];
    const tools = ["New thread in project", "Close Comb", "Search or filter", "Group & display"];
    for (const name of [...counts, ...tools]) expect(names).toContain(name);
    for (const control of controls) {
      for (let box = control.parentElement; box !== null; box = box.parentElement) {
        const clips = getComputedStyle(box).overflowX !== "visible" || box === nav;
        if (clips) expect(fits(control, box), control.ariaLabel ?? "").toBe(true);
        if (box === nav) break;
      }
    }

    for (const view of ["state", "project"] as const) {
      if (view === "project") await comb.pressV("project");
      const scroller = comb.tree.element().querySelector<HTMLElement>("[role=group]")!;
      const seen = new Set<string>();
      for (const part of [0, 0.5, 1]) {
        scroller.scrollTo({ top: part * scroller.scrollHeight });
        await vi.waitFor(() => {
          // Rows measured on the way can make the list longer than it was.
          if (part === 1) scroller.scrollTo({ top: scroller.scrollHeight });
          const bounds = scroller.getBoundingClientRect();
          const boxes = comb
            .rows()
            .map(({ element }) => element.getBoundingClientRect())
            .filter((box) => box.bottom > bounds.top && box.top < bounds.bottom);
          expect(boxes.length).toBeGreaterThan(10);
          expect(boxes[0]!.top).toBeLessThanOrEqual(bounds.top + 3);
          expect(boxes.at(-1)!.bottom).toBeGreaterThanOrEqual(bounds.bottom - 13);
          for (const [index, box] of boxes.slice(1).entries()) {
            expect(Math.abs(box.top - boxes[index]!.bottom)).toBeLessThanOrEqual(1);
          }
        });
        const rows = comb.rows();
        expect(rows.length).toBeLessThan(DENSE.length / 2);
        for (const box of [nav, comb.tree.element(), scroller]) {
          expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
        }
        for (const { element, title } of rows) {
          expect(element.scrollWidth, title ?? "").toBeLessThanOrEqual(element.clientWidth + 1);
          expect(fits(element, scroller)).toBe(true);
          if (title === null) continue;
          seen.add(title);
          for (const slot of SLOTS) expect(fits(slotOf(element, slot), element)).toBe(true);
          const titleBox = element.querySelector("[data-comb-title]")!.getBoundingClientRect();
          expect(titleBox.width).toBeGreaterThan(60);
        }
      }
      const last = comb.rows().at(-1)!.element;
      expect(last.ariaPosInSet).toBe(last.ariaSetSize);
      expect(seen.size).toBeGreaterThan(30);
    }
  });
});

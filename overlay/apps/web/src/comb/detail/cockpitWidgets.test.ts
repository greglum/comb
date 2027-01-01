import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  COCKPIT_WIDGETS,
  type CockpitWidgetId,
  type CockpitWidgetPreferences,
  decodeCockpitWidgets,
  deckLayout,
  resetCockpitWidgets,
  resolveVisibleWidgets,
  toggleWidgetVisibility,
  updateCockpitWidgets,
} from "./cockpitWidgets";

const KEY = "t3comb:cockpit-widgets:v1";
const REJECTED_KEY = `${KEY}:rejected`;
const DEFAULTS = resetCockpitWidgets();
const ALL = { inbox: true, shipping: true };

const hiding = (...ids: ReadonlyArray<CockpitWidgetId>): CockpitWidgetPreferences =>
  ids.reduce(toggleWidgetVisibility, DEFAULTS);
const idsOf = (preferences: CockpitWidgetPreferences, availability = ALL) =>
  resolveVisibleWidgets(preferences, availability).map(({ id }) => id);

describe("decodeCockpitWidgets", () => {
  it.each<[string, unknown, CockpitWidgetPreferences["overrides"], boolean]>([
    ["nothing stored", null, {}, true],
    [
      "a choice",
      { version: 1, overrides: { "github-inbox": false } },
      { "github-inbox": false },
      true,
    ],
    ["a choice that is the default", { version: 1, overrides: { accounts: true } }, {}, true],
    [
      "a value that is not a boolean",
      { version: 1, overrides: { accounts: "no", projects: false } },
      { projects: false },
      false,
    ],
    [
      "a widget it does not know",
      { version: 1, overrides: { weather: true, projects: false } },
      { projects: false },
      false,
    ],
    ["overrides that are not a record", { version: 1, overrides: [] }, {}, false],
    ["no version", { overrides: { projects: false } }, {}, false],
    ["a later version", { version: 2, overrides: { projects: false } }, {}, false],
    ["text", "nope", {}, false],
  ])("reads %s", (_name, raw, overrides, complete) => {
    expect(decodeCockpitWidgets(raw)).toEqual({ preferences: { version: 1, overrides }, complete });
  });
});

describe("visible widgets", () => {
  it.each([
    [ALL, ["accounts", "projects", "github-shipping", "github-inbox"]],
    [{ inbox: true, shipping: false }, ["accounts", "projects", "github-inbox"]],
    [{ inbox: false, shipping: true }, ["accounts", "projects", "github-shipping"]],
    [{ inbox: false, shipping: false }, ["accounts", "projects"]],
  ])("with %j are in order", (availability, ids) => {
    expect(idsOf(DEFAULTS, availability)).toEqual(ids);
  });

  it("can all be hidden, and keep a choice made for one that comes and goes", () => {
    expect(idsOf(hiding(...COCKPIT_WIDGETS.map(({ id }) => id)))).toEqual([]);
    const noInbox = hiding("github-inbox");
    expect(idsOf(noInbox, { inbox: false, shipping: false })).toEqual(["accounts", "projects"]);
    expect(idsOf(noInbox)).toEqual(["accounts", "projects", "github-shipping"]);
  });

  it("stores no override for a widget that is back at its default", () => {
    expect(hiding("projects").overrides).toEqual({ projects: false });
    expect(hiding("projects", "projects")).toEqual(DEFAULTS);
  });
});

describe("deckLayout", () => {
  type AttentionCount = 0 | 1 | 2;
  type Slot = "needsYou" | "blocked" | "accounts" | "projects" | "shipping" | "inbox";
  interface Area {
    readonly column: number;
    readonly row: number;
    readonly columns: number;
    readonly rows: number;
  }

  /** The last class that applies at this pane width wins, as in the generated styles. */
  const valueOf = (classes: string, width: number, prefix: string) =>
    [0, 700, 960, 1040]
      .filter((from) => from <= width)
      .flatMap((from) => {
        const variant = from === 0 ? "" : `@[${from}px]/cockpit:`;
        return classes
          .split(" ")
          .filter((each) => each.startsWith(`${variant}${prefix}`))
          .map((each) => each.slice(variant.length + prefix.length));
      })
      .at(-1);
  const areaOf = (classes: string, width: number): Area => ({
    column: Number(valueOf(classes, width, "col-start-") ?? 0),
    row: Number(valueOf(classes, width, "row-start-") ?? 0),
    columns: Number(valueOf(classes, width, "col-span-") ?? 1),
    rows: Number(valueOf(classes, width, "row-span-") ?? 1),
  });
  const columnsOf = (grid: string, width: number) => {
    const value = valueOf(grid, width, "grid-cols-") ?? "1";
    return value.startsWith("[") ? value.split("_").length : Number(value);
  };

  const RAIL = ["github-inbox", "github-shipping"] as const;
  const CASES: ReadonlyArray<readonly [ReadonlyArray<CockpitWidgetId>, AttentionCount, number]> = [
    [["accounts"], 0, 700],
    [["github-shipping"], 1, 700],
    [RAIL, 1, 700],
    [["accounts", "projects", "github-inbox"], 2, 700],
    [["accounts", "projects", "github-inbox"], 2, 960],
    [["accounts", ...RAIL], 0, 700],
    [["accounts", ...RAIL], 1, 960],
    [["accounts", "projects", ...RAIL], 1, 700],
    [["accounts", "projects", ...RAIL], 2, 960],
  ];

  /** What stands in a cell of its own at this width; a rail counts as its two cards. */
  function placed(ids: ReadonlyArray<CockpitWidgetId>, attention: AttentionCount, width: number) {
    const layout = deckLayout(attention, ids);
    const slots: Array<readonly [Slot, Area]> = [];
    const put = (slot: Slot, classes: string) => slots.push([slot, areaOf(classes, width)]);
    if (attention > 0) put("needsYou", layout.needsYou);
    if (attention > 1) put("blocked", layout.blocked);
    if (ids.includes("accounts")) put("accounts", layout.accounts);
    if (ids.includes("projects")) put("projects", layout.projects);
    const split = [700, 960]
      .filter((from) => from <= width)
      .some((from) => layout.github.includes(`@[${from}px]/cockpit:contents`));
    if (ids.includes("github-shipping")) put("shipping", split ? layout.shipping : layout.github);
    if (ids.includes("github-inbox")) put("inbox", split ? layout.inbox : layout.github);
    return { layout, slots: new Map(slots), split };
  }

  it.each(CASES)("gives %j with %d attention cards at %dpx its own cells", (ids, count, width) => {
    const { layout, slots, split } = placed(ids, count, width);
    const total = columnsOf(layout.grid, width);
    expect(total).toBe(
      ids.length === 1 && count === 0 ? 1 : ids.length > 2 && width >= 960 ? 3 : 2,
    );
    const taken = new Map<string, Slot>();
    for (const [slot, area] of slots) {
      // Without attention cards, one or two widgets follow each other on their own.
      if (area.column === 0) {
        expect(count).toBe(0);
        continue;
      }
      expect(area.column + area.columns - 1).toBeLessThanOrEqual(total);
      for (let row = area.row; row < area.row + area.rows; row++) {
        for (let column = area.column; column < area.column + area.columns; column++) {
          const cell = `${row}:${column}`;
          const other = taken.get(cell);
          const sharesRail = !split && slot === "inbox" && other === "shipping";
          if (!sharesRail) expect(other, `${slot} at ${cell}`).toBeUndefined();
          taken.set(cell, slot);
        }
      }
    }
    for (const classes of [layout.needsYou, layout.blocked].slice(0, count)) {
      expect(classes).toContain("@[700px]/cockpit:max-h-[35cqh]");
    }
  });

  it("keeps one GitHub card in the calm layout wherever it is the only one", () => {
    for (const count of [0, 1, 2] as const) {
      expect(deckLayout(count, ["accounts", "projects", "github-shipping"])).toEqual(
        deckLayout(count, ["accounts", "projects", "github-inbox"]),
      );
    }
  });

  it.each([0, 1, 2] as const)("gives a wide rail the full height beside %d cards", (count) => {
    const rail = placed(["accounts", "projects", ...RAIL], count, 960).slots.get("shipping");
    expect(rail).toEqual({ column: 3, row: 1, columns: 1, rows: count === 0 ? 1 : 2 });
    const medium = deckLayout(count, ["accounts", "projects", ...RAIL]);
    expect(medium.github).not.toContain("max-h-");
    for (const lead of [medium.accounts, medium.projects]) expect(areaOf(lead, 700).column).toBe(1);
  });

  it("limits only a GitHub card that is alone, from 700px up", () => {
    const limit = "@[700px]/cockpit:max-w-[560px]";
    for (const count of [0, 1, 2] as const) {
      expect(deckLayout(count, ["github-inbox"]).github).toContain(limit);
      expect(deckLayout(count, ["github-shipping"]).github).toContain(limit);
      expect(deckLayout(count, ["accounts"]).accounts).not.toContain(limit);
      expect(deckLayout(count, RAIL).github).not.toContain(limit);
    }
  });

  it("puts the notice for no widgets below the attention cards", () => {
    expect(deckLayout(0, []).empty).toBe("");
    expect(areaOf(deckLayout(1, []).empty, 700)).toMatchObject({ row: 2, columns: 2 });
  });
});

describe("updateCockpitWidgets", () => {
  function stubStorage(text: string | null, refuses: string | null = null) {
    const items = new Map(text === null ? [] : [[KEY, text]]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (key === refuses) throw new Error("full");
          items.set(key, value);
        },
      },
      dispatchEvent: () => true,
    });
    return items;
  }
  const hideProjects = () =>
    updateCockpitWidgets((preferences) => toggleWidgetVisibility(preferences, "projects"));
  const stored = (items: ReadonlyMap<string, string>) => JSON.parse(items.get(KEY)!);

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("adds each choice to the latest stored ones, and resets them", () => {
    const items = stubStorage(null);
    hideProjects();
    items.set(KEY, JSON.stringify(hiding("projects", "accounts")));
    updateCockpitWidgets((preferences) => toggleWidgetVisibility(preferences, "github-inbox"));
    expect(stored(items)).toEqual({
      version: 1,
      overrides: { accounts: false, projects: false, "github-inbox": false },
    });
    updateCockpitWidgets(resetCockpitWidgets);
    expect(stored(items)).toEqual({ version: 1, overrides: {} });
    expect(items.has(REJECTED_KEY)).toBe(false);
  });

  it.each([
    ["text that is not JSON", "{oops", {}],
    [
      "a partly readable store",
      JSON.stringify({ version: 1, overrides: { accounts: false, weather: true } }),
      { accounts: false },
    ],
  ])("keeps a copy of %s before overwriting it", (_name, text, kept) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const items = stubStorage(text);
    hideProjects();
    expect(items.get(REJECTED_KEY)).toBe(text);
    expect(stored(items)).toEqual({ version: 1, overrides: { ...kept, projects: false } });
  });

  it("changes nothing when that copy cannot be made", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const items = stubStorage("{oops", REJECTED_KEY);
    hideProjects();
    expect([...items]).toEqual([[KEY, "{oops"]]);
  });

  it("never writes over a later version", () => {
    const text = JSON.stringify({ version: 2, overrides: { projects: false }, pages: [] });
    const items = stubStorage(text);
    hideProjects();
    updateCockpitWidgets(resetCockpitWidgets);
    expect([...items]).toEqual([[KEY, text]]);
  });
});

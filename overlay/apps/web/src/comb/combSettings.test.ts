import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  decodeCombStore,
  editCut,
  EMPTY_COMB_STORE,
  openCut,
  resetExpansion,
  setAllGroupsOpen,
  setGroupOpen,
  toggleFilterKey,
  updateCombStore,
} from "./combSettings";
import type { CombCut } from "./types";

const cut = (id: string, patch: Partial<CombCut> = {}): CombCut => ({
  id,
  name: `Cut ${id}`,
  groupBy: ["project", "state"],
  filters: [],
  sort: "recent",
  includeSubagents: false,
  includeSettled: false,
  ...patch,
});

const EDITS = { now: cut("now") };

function stubStorage(initial: ReadonlyArray<readonly [string, string]>) {
  const items = new Map(initial);
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    },
    dispatchEvent: () => true,
  });
  return items;
}

describe("decodeCombStore", () => {
  it("drops only unusable edits", () => {
    const good = cut("good");
    const { store, complete } = decodeCombStore({
      edits: {
        good,
        dimension: { ...good, id: "dimension", groupBy: ["planet"] },
        sort: { ...good, id: "sort", sort: "random" },
        twice: { ...good, id: "twice", groupBy: ["state", "state"] },
        other: good,
        empty: null,
      },
      widths: { first: -1 },
    });
    expect(store.edits).toEqual({ good });
    expect(store.widths).toEqual(EMPTY_COMB_STORE.widths);
    expect(complete).toBe(false);
  });

  it.each([["text"], [[]], [{ edits: "nope" }]])("survives %j", (raw) => {
    expect(decodeCombStore(raw)).toEqual({ store: EMPTY_COMB_STORE, complete: false });
  });

  it("reads a store that still has the retired fields as complete", () => {
    const kept = {
      edits: { now: { ...cut("now"), sort: "title" as const } },
      lastCutId: "timeline",
      widths: { threads: 420 },
      expansion: { now: { project: { overrides: [["app", true]] } } },
    };
    const { store, complete } = decodeCombStore({
      ...kept,
      saved: [],
      flipped: {},
      synced: null,
      customActions: [],
      companion: { threadKey: "env-1:tidepool-1", model: null },
    });
    expect(complete).toBe(true);
    expect(store).toEqual(kept);
    expect(openCut(store, "now")).toMatchObject({ groupBy: ["project", "state"], sort: "title" });
  });

  it("round-trips serialized CombStore cleanly", () => {
    let store = editCut(EMPTY_COMB_STORE, "now", { sort: "title" });
    store = setAllGroupsOpen(store, "now", "project", false);
    store = setGroupOpen(store, "now", "project", "app", true);
    store = resetExpansion(store, "now", "account");
    expect(decodeCombStore(JSON.parse(JSON.stringify(store)))).toEqual({ store, complete: true });
  });

  it("drops only malformed expansion entries", () => {
    const good = { default: false, overrides: [["app", true]] };
    const { store, complete } = decodeCombStore({
      expansion: {
        now: {
          project: good,
          account: { overrides: [["a", true], ["b", "yes"], ["c"], null] },
          model: { default: "open", overrides: [] },
          agent: { default: true },
          planet: good,
          tag: null,
        },
        projects: { project: { overrides: [] } },
        timeline: "nope",
      },
    });
    expect(complete).toBe(false);
    expect(store.expansion).toEqual({
      now: { project: good, account: { overrides: [["a", true]] } },
      projects: { project: { overrides: [] } },
    });
    expect(decodeCombStore({ expansion: [] })).toEqual({
      store: EMPTY_COMB_STORE,
      complete: false,
    });
  });
});

describe("updateCombStore", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["one bad edit", JSON.stringify({ edits: { ...EDITS, b: { id: "b" } } }), EDITS],
    ["text that is not JSON", "{oops", {}],
    [
      "a malformed expansion",
      JSON.stringify({ edits: EDITS, expansion: { now: { project: { overrides: "x" } } } }),
      EDITS,
    ],
    [
      "more group choices than are kept",
      JSON.stringify({
        edits: EDITS,
        expansion: {
          now: { project: { overrides: Array.from({ length: 101 }, (_, i) => [`p${i}`, true]) } },
        },
      }),
      EDITS,
    ],
    ["damaged widths", JSON.stringify({ edits: EDITS, widths: { threads: "wide" } }), EDITS],
    ["a damaged last cut", JSON.stringify({ edits: EDITS, lastCutId: 7 }), EDITS],
  ])("keeps a rejected copy of %s before overwriting", (_name, text, edits) => {
    const items = stubStorage([["t3comb:settings:v1", text]]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    updateCombStore((store) => setGroupOpen(store, "now", "project", "app", true));
    expect(items.get("t3comb:settings:v1:rejected")).toBe(text);
    expect(JSON.parse(items.get("t3comb:settings:v1")!).edits).toEqual(edits);
  });
});

describe("group expansion", () => {
  const entry = (store: typeof EMPTY_COMB_STORE, dimension = "project") =>
    store.expansion.now?.[dimension];

  it("resets one grouping and leaves the others", () => {
    let store = setGroupOpen(EMPTY_COMB_STORE, "now", "project", "app", true);
    store = setGroupOpen(store, "now", "account", "codex", false);
    store = resetExpansion(store, "now", "project");
    expect(entry(store)).toEqual({ overrides: [] });
    expect(entry(store, "account")).toEqual({ overrides: [["codex", false]] });
  });

  it("keeps the newest 100 choices, and choosing again makes a group the newest", () => {
    let store = EMPTY_COMB_STORE;
    for (let index = 0; index < 100; index += 1) {
      store = setGroupOpen(store, "now", "project", `p${index}`, true);
    }
    store = setGroupOpen(store, "now", "project", "p0", false);
    expect(entry(store)?.overrides).toHaveLength(100);
    store = setGroupOpen(store, "now", "project", "new", true);
    const overrides = entry(store)!.overrides;
    expect(overrides).toHaveLength(100);
    expect(overrides[0]).toEqual(["p2", true]);
    expect(overrides.slice(-2)).toEqual([
      ["p0", false],
      ["new", true],
    ]);
  });

  it("reads no more than the newest 100 stored choices, and says that some were left out", () => {
    const read = (count: number) => {
      const overrides = Array.from({ length: count }, (_, index) => [`p${index}`, true]);
      const { store, complete } = decodeCombStore({
        expansion: { now: { project: { overrides } } },
      });
      const kept = entry(store)!.overrides;
      return { complete, count: kept.length, first: kept[0]![0], last: kept.at(-1)![0] };
    };
    expect(read(100)).toEqual({ complete: true, count: 100, first: "p0", last: "p99" });
    expect(read(103)).toEqual({ complete: false, count: 100, first: "p3", last: "p102" });
  });

  it("replaces single choices with one default for all, which single choices then refine", () => {
    let store = setGroupOpen(EMPTY_COMB_STORE, "now", "project", "app", true);
    store = setAllGroupsOpen(store, "now", "project", false);
    expect(entry(store)).toEqual({ default: false, overrides: [] });
    store = setGroupOpen(store, "now", "project", "app", true);
    expect(entry(store)).toEqual({ default: false, overrides: [["app", true]] });
  });
});

describe("cut edits and openCut", () => {
  it("persists inbox edits across reloads and drops invalid edits", () => {
    let store = EMPTY_COMB_STORE;
    for (const group of ["project", "account", "model", "agent"] as const) {
      store = editCut(store, "now", { groupBy: [group] });
      expect(openCut(store, "now")).toMatchObject({ id: "now", groupBy: [group] });
      const decoded = decodeCombStore(JSON.parse(JSON.stringify(store)));
      expect(decoded.complete).toBe(true);
      expect(openCut(decoded.store, "now").groupBy).toEqual([group]);
    }
    expect(editCut(store, "now", { groupBy: ["state", "state"] })).toBe(store);
  });

  it("prefers the address, then lastCutId, then now", () => {
    const store = { ...EMPTY_COMB_STORE, lastCutId: "timeline" };
    expect(openCut(store, "projects").id).toBe("projects");
    expect(openCut(store, "gone").id).toBe("timeline");
    expect(openCut(EMPTY_COMB_STORE, "gone").id).toBe("now");
  });
});

describe("toggleFilterKey", () => {
  it("adds, removes, and leaves no empty filter", () => {
    const one = toggleFilterKey([], "state", "failed");
    const two = toggleFilterKey(one, "state", "unread");
    expect(two).toEqual([{ dimension: "state", keys: ["failed", "unread"] }]);
    expect(toggleFilterKey(toggleFilterKey(two, "state", "failed"), "state", "unread")).toEqual([]);
  });
});

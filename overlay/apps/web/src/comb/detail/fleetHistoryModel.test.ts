import { describe, expect, it } from "vite-plus/test";

import type { CombThread } from "../types";
import type { DateRange } from "./FleetDates";
import {
  historyIndex,
  historyPeriods,
  historyResults,
  singleFilter,
  toggleFilter,
  withFilter,
  type HistoryFilters,
} from "./fleetHistoryModel";
import { decodeHistoryViews } from "./fleetHistoryViews";
import { summarize, TREND_BARS } from "./fleetOverview";

const facet = (key: string) => ({ key, label: key.toUpperCase() });
const thread = (key: string, model: string, patch: Partial<CombThread> = {}) =>
  ({
    key,
    title: key,
    state: "quiet",
    project: facet("p"),
    environment: facet("e"),
    provider: facet("codex"),
    account: facet("a"),
    model: facet(model),
    branch: null,
    tags: [],
    parentKey: null,
    pullRequests: 0,
    activityAt: 1_000_000,
    ...patch,
  }) as unknown as CombThread;

const index = historyIndex(
  [
    thread("1", "x", { tags: ["bug", "ui"] }),
    thread("2", "y", { tags: ["bug"], branch: "main" }),
    thread("3", "z", { tags: ["ui"], isSubagent: true }),
    thread("4", "x", { archived: true, state: "settled" }),
  ],
  1_000_000,
);
const run = (filters: HistoryFilters) => historyResults(index, null, filters, "", null);
const keys = (filters: HistoryFilters) => run(filters).matches.map((t) => t.key);

describe("history filters", () => {
  it("matches any value within a dimension, all dimensions, and no excluded value", () => {
    expect(keys({})).toEqual(["1", "2", "3", "4"]);
    expect(keys({ model: { any: ["x", "y"] } })).toEqual(["1", "2", "4"]);
    expect(keys({ model: { any: ["x", "y"] }, tag: { any: ["bug"] } })).toEqual(["1", "2"]);
    expect(keys({ tag: { any: ["bug"], none: ["ui"] } })).toEqual(["2"]);
    expect(keys(singleFilter("state", "archived"))).toEqual(["4"]);
    expect(keys(withFilter({ model: { any: ["x", "y"] } }, "model", "z"))).toEqual(["3"]);
  });

  it("keeps a dimension's other options, and chosen ones that match nothing", () => {
    const { facets } = run({ model: { any: ["x"] }, tag: { any: ["ui"] } });
    expect([...facets.get("model")!.keys()]).toEqual(["x", "z"]);
    const empty = run({ model: { any: ["y"] }, agent: { any: ["subagent"] } });
    expect(empty.facets.get("model")!.get("y")).toEqual({ label: "Y", count: 0 });
  });

  it("finds a thread by the state its row, its filter and its counts show", () => {
    const states = historyIndex(
      [
        thread("broken", "x", { state: "failed" }),
        thread("paused", "x", { state: "failed", limitStopped: true }),
        thread("asks", "x", { state: "needsYou" }),
        thread("news", "x", { state: "unread" }),
      ].map((each) => ({ ...each, limitResetAt: null })),
      1_000_000,
    );
    const found = (query: string) =>
      historyResults(states, null, {}, query, null).matches.map((t) => t.key);
    expect(found("blocked")).toEqual(["broken", "paused"]);
    // The stored name keeps finding every stopped thread, as `state:failed` does.
    expect(found("failed")).toEqual(["broken", "paused"]);
    expect(found("limit")).toEqual(["paused"]);
    expect(found("needs you")).toEqual(["asks"]);
    expect(found("to read")).toEqual(["news"]);
    expect(found("unread")).toEqual(["news"]);
  });

  it("tells a tag named like the key for no tag from having none", () => {
    const tagged = historyIndex(
      [
        thread("none", "x"),
        thread("odd", "x", { tags: ["~none"] }),
        thread("odder", "x", { tags: ["~~none"] }),
      ],
      1_000_000,
    );
    const { facets } = historyResults(tagged, null, {}, "", null);
    const options = [...facets.get("tag")!];
    expect(options.map(([, { label, count }]) => [label, count])).toEqual([
      ["No tag", 1],
      ["~none", 1],
      ["~~none", 1],
    ]);
    // Saved views hold these keys, so they have to keep their meaning.
    expect(options[0]![0]).toBe("~none");
    expect(options[2]![0]).toBe("~~none");
    for (const [i, key] of ["none", "odd", "odder"].entries()) {
      const filters = singleFilter("tag", options[i]![0]);
      expect(historyResults(tagged, null, filters, "", null).matches.map((t) => t.key)).toEqual([
        key,
      ]);
    }
  });

  it("moves a value between include and exclude, and drops empty rules", () => {
    const excluded = toggleFilter(singleFilter("tag", "ui"), "tag", "ui", "none");
    expect(excluded).toEqual({ tag: { none: ["ui"] } });
    expect(toggleFilter(excluded, "tag", "ui", "none")).toEqual({});
  });

  it("reads saved views without trusting their shape", () => {
    expect(
      decodeHistoryViews([
        null,
        { name: "ok", filters: { tag: { any: ["ui", 3] }, bogus: {} }, range: [9, 1] },
      ]),
    ).toEqual([{ name: "ok", filters: { tag: { any: ["ui"], none: [] } }, range: null }]);
    expect(decodeHistoryViews({})).toEqual([]);
  });

  it.each([
    { range: [-Infinity, 5] },
    { range: [5, Infinity] },
    { range: [3, 5] },
    { range: null },
  ])("keeps the range $range of a saved view", ({ range }) => {
    const stored = JSON.parse(JSON.stringify([{ name: "v", filters: {}, range }]));
    expect(decodeHistoryViews(stored)).toEqual([{ name: "v", filters: {}, range }]);
  });
});

describe("compared periods", () => {
  /** Noon on day 100, in any time zone. */
  const TODAY = new Date(1970, 0, 101, 12).getTime();

  it("ends the default period today, also when a machine's clock runs ahead", () => {
    expect(historyPeriods({ min: 50, max: 100 }, null, TODAY).compared).toEqual([94, 100]);
    expect(historyPeriods({ min: 50, max: 101 }, null, TODAY).compared).toEqual([94, 100]);
    expect(historyPeriods({ min: 97, max: 101 }, null, TODAY).compared).toEqual([97, 100]);
  });

  it("puts the previous period before the picked one, also outside all history", () => {
    const at = { min: 50, max: 100 };
    expect(historyPeriods(at, [90, 94], TODAY).previous).toEqual([85, 89]);
    expect(historyPeriods(at, [-Infinity, 59], TODAY).previous).toEqual([40, 49]);
    expect(historyPeriods(at, [91, Infinity], TODAY).previous).toEqual([81, 90]);
    expect(historyPeriods(at, [20, 26], TODAY).previous).toEqual([13, 19]);
    expect(historyPeriods(at, [-Infinity, 26], TODAY).previous).toEqual([25, 25]);
    expect(historyPeriods(at, [110, 114], TODAY).previous).toEqual([105, 109]);
    expect(historyPeriods(at, [110, Infinity], TODAY).previous).toEqual([109, 109]);
  });

  it("counts when each group was last active, in equal steps over the dates on show", () => {
    const on = (day: number, hour = 0) => new Date(1970, 0, day + 1, hour).getTime();
    const days = historyIndex(
      [
        thread("a", "m", { project: facet("x"), activityAt: on(5) }),
        thread("b", "m", { project: facet("x"), activityAt: on(52, 23) }),
        thread("c", "m", { project: facet("x"), activityAt: on(53) }),
        thread("d", "m", { project: facet("x"), activityAt: on(56, 23) }),
        thread("e", "m", { project: facet("y"), activityAt: on(57) }),
        thread("f", "m", { project: facet("x"), activityAt: on(60, 23) }),
        thread("g", "m", { project: facet("x"), activityAt: on(100) }),
      ],
      TODAY,
    );
    const trends = (range: DateRange | null, bars = TREND_BARS) => {
      const { dates, previous } = historyPeriods(days, range, TODAY);
      return [previous, dates].map((part) => {
        const { matches } = historyResults(days, part, {}, "", null);
        return Object.fromEntries(
          [...summarize(matches, "projects", days, part, bars)].map(([key, row]) => [
            key,
            row.trend,
          ]),
        );
      });
    };
    const all = trends(null)[1]!.x!;
    expect(all).toHaveLength(TREND_BARS);
    expect([all[0], all[11], all[12], all[13], all[23]]).toEqual([1, 1, 2, 1, 1]);
    // Never more parts than days, and the two compared periods never share a bar.
    expect(trends([57, 60])).toEqual([{ x: [1, 0, 0, 1] }, { y: [1, 0, 0, 0], x: [0, 0, 0, 1] }]);
    expect(trends([57, 60], 2)).toEqual([{ x: [1, 1] }, { y: [1, 0], x: [0, 1] }]);
    // Five days in two bars. The oldest bar is the one that gets fewer days.
    expect(trends([56, 60], 2)).toEqual([{ x: [1, 1] }, { x: [1, 1], y: [1, 0] }]);
    expect(trends([110, 114])).toEqual([{}, {}]);
  });
});

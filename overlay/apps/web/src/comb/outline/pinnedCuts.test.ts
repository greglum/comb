import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { isPinnedGroup, KNOWN_CUTS, nextQuickGroupBy, QUEUE_GROUPS, sliceComb } from "../cuts";
import type { GroupExpansion } from "../combSettings";
import {
  PINNED_GROUP_KEY,
  type CombCut,
  type CombDimension,
  type CombState,
  type CombThread,
} from "../types";
import { outlineRows, startsBareRun, type OutlineRow } from "./rows";

const NOW = new Date(2026, 5, 15, 12).getTime();

function thread(key: string, state: CombState, patch: Partial<CombThread> = {}): CombThread {
  return {
    key,
    ref: { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make(key) },
    title: key,
    state,
    project: { key: "app", label: "App" },
    repo: null,
    environment: { key: "laptop", label: "Laptop" },
    provider: { key: "codex", label: "Codex" },
    account: { key: "laptop:codex", label: "Codex" },
    model: { key: "model-a", label: "Model A" },
    group: null,
    branch: null,
    tags: [],
    parentKey: null,
    rootKey: key,
    runningSubagents: 0,
    pullRequests: 0,
    githubPrKeys: [],
    githubIssueKeys: [],
    pinned: false,
    unread: state === "unread",
    activityAt: NOW,
    askedAt: patch.activityAt ?? NOW,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

const site = { project: { key: "site", label: "Site" } };
const pinned = { pinned: true };

const slice = (
  dimension: CombDimension,
  threads: ReadonlyArray<CombThread>,
  { query = "", ...patch }: Partial<CombCut> & { readonly query?: string } = {},
) =>
  sliceComb({
    threads,
    cut: { ...KNOWN_CUTS[0]!, groupBy: [dimension], ...patch },
    state: null,
    query,
    now: NOW,
  });

const keys = (items: ReadonlyArray<{ readonly key: string }>) => items.map((item) => item.key);
const grouped = (result: ReturnType<typeof slice>) =>
  result.groups.map((group) => [group.key, keys(group.threads)]);

/** Headings as `+ key` when open and `- key` when closed, threads by their key. */
const drawn = (rows: ReadonlyArray<OutlineRow>) =>
  rows.map((row) =>
    row.kind === "thread" ? row.thread.key : `${row.open ? "+" : "-"} ${row.group.key}`,
  );
const PLAIN = { narrowed: false, openThread: null };

describe("the Pinned section", () => {
  it.each([...QUEUE_GROUPS, "tag"] as const)("stands first by %s, with each pin once", (by) => {
    const threads = [
      thread("ask", "needsYou"),
      thread("pin", "quiet", { ...pinned, tags: ["a", "b"] }),
    ];
    const result = slice(by, threads);
    const [first, ...rest] = result.groups;
    expect(first).toMatchObject({ key: PINNED_GROUP_KEY, label: "Pinned", dimension: by });
    expect(isPinnedGroup(first!)).toBe(true);
    expect(keys(first!.threads)).toEqual(["pin"]);
    expect(rest.map((group) => keys(group.threads))).toEqual([["ask"]]);
    // The list and the title bar's counts still have every thread.
    expect(keys(result.threads)).toEqual(["ask", "pin"]);
    expect(result.counts).toMatchObject({ needsYou: 1, quiet: 1 });
  });

  it("leaves out snoozed and settled pins, headings it empties, and itself without a match", () => {
    const threads = [
      thread("pin", "quiet", { ...pinned, ...site }),
      thread("asleep", "snoozed", pinned),
      thread("done", "settled", pinned),
    ];
    expect(grouped(slice("project", threads, { includeSettled: true }))).toEqual([
      [PINNED_GROUP_KEY, ["pin"]],
      ["app", ["asleep", "done"]],
    ]);
    expect(grouped(slice("project", threads, { query: "asleep" }))).toEqual([["app", ["asleep"]]]);
  });

  it("follows the pin order by attention, then urgency, and an explicit sort over both", () => {
    const threads = [
      thread("c", "quiet", { ...pinned, pinRank: 1, activityAt: NOW - 1 }),
      thread("a", "needsYou", { ...pinned, pinRank: 2, activityAt: NOW - 3 }),
      thread("d", "quiet", { ...pinned, pinRank: null, activityAt: NOW }),
      thread("b", "working", { ...pinned, activityAt: NOW - 2 }),
    ];
    const order = (sort: CombCut["sort"]) =>
      keys(slice("state", threads, { sort }).groups[0]!.threads);
    expect(order("attention")).toEqual(["c", "a", "b", "d"]);
    expect(order("recent")).toEqual(["d", "c", "b", "a"]);
    expect(order("oldest")).toEqual(["a", "b", "c", "d"]);
    expect(order("title")).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps a family together when its root is pinned", () => {
    const threads = [
      thread("root", "quiet", pinned),
      thread("child", "working", { parentKey: "root", rootKey: "root" }),
    ];
    expect(grouped(slice("agent", threads))).toEqual([
      [PINNED_GROUP_KEY, ["root"]],
      ["root", ["child"]],
    ]);
  });
});

describe("Pinned in the outline", () => {
  const livePin = thread("pin", "needsYou", pinned);

  it("always has an open heading in the inbox, and folds nothing that stood bare", () => {
    expect(drawn(outlineRows(slice("state", [livePin]), PLAIN))).toEqual(["+ ~pinned", "pin"]);
    const rows = outlineRows(slice("state", [livePin, thread("old", "quiet")]), PLAIN);
    expect(drawn(rows)).toEqual(["+ ~pinned", "pin", "old"]);
    expect(rows.map(({ level, position, siblings }) => [level, position, siblings])).toEqual([
      [1, 1, 2],
      [2, 1, 1],
      [1, 2, 2],
    ]);
    const collapsed = { expansion: { default: false, overrides: [] }, ...PLAIN };
    expect(
      drawn(outlineRows(slice("state", [livePin, thread("run", "working")]), collapsed)),
    ).toEqual(["- ~pinned", "run"]);
  });

  it("marks where it ends only when no heading follows", () => {
    const threads = [livePin, thread("ask", "needsYou"), thread("run", "working")];
    const marked = (dimension: CombDimension, all = threads, expansion?: GroupExpansion) => {
      const rows = outlineRows(slice(dimension, all), { ...PLAIN, expansion });
      return drawn(rows.filter((_, index) => startsBareRun(rows, index)));
    };
    expect(marked("state")).toEqual(["ask"]);
    expect(marked("state", threads, { default: false, overrides: [] })).toEqual(["ask"]);
    expect(marked("state", [livePin, thread("old", "quiet")])).toEqual([]);
    expect(marked("state", threads.slice(1))).toEqual([]);
    expect(marked("project")).toEqual([]);
    const searchThreads = [thread("old", "quiet"), thread("ask", "needsYou")];
    const searchSlice = {
      ...slice("state", searchThreads),
      threads: searchThreads,
      groups: [],
      search: {
        freeText: "q",
        matchedQuery: "q",
        snippets: new Map(),
        isPending: false,
        failed: false,
        possiblyTruncated: false,
      },
    };
    const searchRows = outlineRows(searchSlice, PLAIN);
    expect(drawn(searchRows)).toEqual(["old", "ask"]);
    expect(searchRows.filter((_, index) => startsBareRun(searchRows, index))).toEqual([]);
  });

  it("does not take the first project's open slot, though a pin is live", () => {
    const threads = [livePin, thread("old-1", "quiet"), thread("old-2", "quiet", site)];
    expect(drawn(outlineRows(slice("project", threads), PLAIN))).toEqual([
      "+ ~pinned",
      "pin",
      "+ app",
      "old-1",
      "- site",
    ]);
  });

  it("keeps an open pin in sight once while closed, and frames no project for it", () => {
    const result = slice("project", [livePin, thread("old", "quiet")]);
    const expansion = { overrides: [[PINNED_GROUP_KEY, false]] as const };
    const rows = outlineRows(result, { expansion, narrowed: false, openThread: "pin" });
    expect(drawn(rows)).toEqual(["- ~pinned", "pin", "+ app", "old"]);
    expect(rows.every((row) => row.framePosition === null)).toBe(true);
  });
});

it("flips the quick view between urgency and project, and back to urgency from others", () => {
  expect(nextQuickGroupBy("state")).toBe("project");
  expect(nextQuickGroupBy("project")).toBe("state");
  expect(nextQuickGroupBy("account")).toBe("state");
});

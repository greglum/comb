import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { KNOWN_CUTS, sliceComb } from "../cuts";
import type { GroupExpansion } from "../combSettings";
import type { CombDimension, CombState, CombThread } from "../types";
import {
  cursorIndex,
  fallbackCursorAfterHide,
  findRowKeyForThread,
  moveInOutline,
  outlineRows,
  rowAfter,
  threadAfter,
  threadKeyFromRowKey,
  type OutlineKey,
} from "./rows";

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
const THREADS = [
  thread("ask", "needsYou"),
  thread("run", "working", site),
  thread("old-1", "quiet"),
  thread("old-2", "quiet", site),
];

function outline(
  cutId: string,
  {
    threads = THREADS,
    expansion,
    narrowed = false,
    openThread = null,
  }: {
    threads?: ReadonlyArray<CombThread>;
    expansion?: GroupExpansion;
    narrowed?: boolean;
    openThread?: string | null;
  } = {},
) {
  const cut = KNOWN_CUTS.find((each) => each.id === cutId)!;
  const slice = sliceComb({ threads, cut, state: null, query: "", now: NOW });
  return outlineRows(slice, { expansion, narrowed, openThread });
}

/** Every group closed but the named ones. */
const only = (...keys: ReadonlyArray<string>): GroupExpansion => ({
  default: false,
  overrides: keys.map((key) => [key, true] as const),
});

function sliceBy(dimension: CombDimension, threads: ReadonlyArray<CombThread>) {
  const cut = { ...KNOWN_CUTS[0]!, groupBy: [dimension] as const };
  return sliceComb({ threads, cut, state: null, query: "", now: NOW });
}

/** Headings as `+ key` when open and `- key` when closed, threads by their key. */
const drawn = (rows: ReturnType<typeof outline>) =>
  rows.map((row) =>
    row.kind === "thread" ? row.thread.key : `${row.open ? "+" : "-"} ${row.group.key}`,
  );

describe("outlineRows", () => {
  it("lists what is alive without headings, and folds the rest", () => {
    const rows = outline("now");
    expect(drawn(rows)).toEqual(["ask", "run", "- quiet"]);
    expect(rows.map(({ level, position, siblings }) => [level, position, siblings])).toEqual([
      [1, 1, 3],
      [1, 2, 3],
      [1, 3, 3],
    ]);
  });

  it("does not fold what is quiet when there is nothing else", () => {
    expect(drawn(outline("now", { threads: THREADS.slice(2) }))).toEqual(["old-1", "old-2"]);
  });

  it("opens groups with something alive, or the first when all are quiet", () => {
    const docs = { project: { key: "docs", label: "Docs" } };
    const threads = [...THREADS, thread("old-3", "quiet", docs)];
    expect(drawn(outline("projects", { threads }))).toEqual([
      "+ app",
      "ask",
      "old-1",
      "- docs",
      "+ site",
      "run",
      "old-2",
    ]);
    expect(drawn(outline("projects", { threads: THREADS.slice(2) }))).toEqual([
      "+ app",
      "old-1",
      "- site",
    ]);
  });

  it("keeps the recency defaults", () => {
    const day = 24 * 60 * 60 * 1000;
    const at = (key: string, days: number) =>
      thread(key, "needsYou", { activityAt: NOW - days * day });
    const opened = (...threads: ReadonlyArray<CombThread>) =>
      outlineRows(sliceBy("recency", threads), { narrowed: false, openThread: null }).flatMap(
        (row) => (row.kind === "group" ? [row.open] : []),
      );
    expect(opened(at("a", 0), at("b", 1), at("c", 200))).toEqual([true, true, false]);
    expect(opened(at("b", 20), at("c", 200))).toEqual([true, false]);
  });

  it.each([true, false])(
    "keeps an explicit choice (open: %s) whatever the default does",
    (open) => {
      const expansion = { overrides: [["app", open]] as const };
      const quiet = thread("old-1", "quiet");
      for (const threads of [
        [quiet],
        [thread("ask", "needsYou")],
        [quiet, thread("run", "working", site)],
        [thread("ask", "needsYou"), thread("run", "working", site)],
      ]) {
        const rows = outline("projects", { threads, expansion });
        expect(rows.find((row) => row.key === "app")).toMatchObject({ open });
      }
    },
  );

  it("opens and closes any number of groups at once", () => {
    const threads = Array.from({ length: 120 }, (_, index) =>
      thread(`t${index}`, index % 2 === 0 ? "quiet" : "working", {
        project: { key: `p${index}`, label: `P${index}` },
      }),
    );
    const closed = outline("projects", { threads, expansion: only() });
    expect(closed).toHaveLength(120);
    expect(outline("projects", { threads, expansion: only("p7") })).toHaveLength(121);
    const all = { default: true, overrides: [] };
    expect(outline("projects", { threads, expansion: all })).toHaveLength(240);
  });

  it("opens all while narrowed, but for the choices of that round", () => {
    const closed = ["+ app", "ask", "old-1", "- site"];
    const expansion = { overrides: [["site", false]] as const };
    expect(drawn(outline("projects", { expansion, narrowed: true }))).toEqual(closed);
    expect(drawn(outline("projects", { expansion: only(), narrowed: true }))).toEqual([
      "- app",
      "- site",
    ]);
    const slice = sliceBy("project", THREADS.slice(2));
    expect(outlineRows(slice, { narrowed: true, openThread: null })).toHaveLength(4);
  });

  it("keeps the open thread in sight under a closed heading, but only once", () => {
    const sheltered = outline("projects", { expansion: only(), openThread: "old-2" });
    expect(drawn(sheltered)).toEqual(["- app", "- site", "old-2"]);
    // A closed heading has no children to a screen reader.
    expect(sheltered[2]).toMatchObject({ level: 1, position: 3, siblings: 3 });
    const tagged = [
      thread("both", "quiet", { tags: ["a", "b"] }),
      thread("one", "quiet", { tags: ["b"] }),
    ];
    const cut = { ...KNOWN_CUTS[1]!, groupBy: ["tag"] as const };
    const slice = sliceComb({ threads: tagged, cut, state: null, query: "", now: NOW });
    const rowsWith = (expansion: GroupExpansion) =>
      drawn(outlineRows(slice, { expansion, narrowed: false, openThread: "both" }));
    expect(rowsWith(only())).toEqual(["- a", "both", "- b"]);
    expect(rowsWith(only("b"))).toEqual(["- a", "+ b", "both", "one"]);
  });

  it("frames the drawn rows of the open thread's project, and nothing in other groupings", () => {
    const frames = (cutId: string, input: Parameters<typeof outline>[1]) =>
      outline(cutId, input).map((row) => row.framePosition);
    const all = { default: true, overrides: [] };
    const threads = [...THREADS, thread("old-3", "quiet")];
    // app, ask, old-1, old-3, site, run, old-2
    expect(frames("projects", { threads, expansion: all, openThread: "old-1" })).toEqual([
      "header",
      "middle",
      "middle",
      "last",
      null,
      null,
      null,
    ]);
    // Under a closed heading only the open thread is drawn.
    expect(frames("projects", { threads, expansion: only(), openThread: "old-1" })).toEqual([
      "header",
      "last",
      null,
    ]);
    for (const [cutId, openThread] of [
      ["projects", null],
      ["projects", "gone"],
      ["now", "ask"],
      ["accounts", "ask"],
      ["agents", "ask"],
    ] as const) {
      const rows = frames(cutId, { threads, expansion: all, openThread });
      expect(rows.every((frame) => frame === null)).toBe(true);
    }
  });

  it("handles account, model, and agent groupings cleanly", () => {
    const grouped = [
      thread("root", "needsYou", {
        title: "Root",
        account: { key: "laptop:claude", label: "Claude" },
        model: { key: "claude-sonnet", label: "Claude Sonnet" },
      }),
      thread("child", "working", {
        parentKey: "root",
        rootKey: "root",
        account: { key: "laptop:codex", label: "Codex" },
        model: { key: "gpt-5", label: "GPT-5" },
      }),
      thread("solo", "quiet"),
    ];

    expect(
      drawn(outline("accounts", { threads: grouped, expansion: only("laptop:claude") })),
    ).toEqual(["+ laptop:claude", "root", "- laptop:codex"]);
    expect(drawn(outline("models", { threads: grouped, openThread: "solo" }))).toEqual([
      "+ claude-sonnet",
      "root",
      "- model-a",
      "solo",
    ]);
    expect(drawn(outline("agents", { threads: grouped }))).toEqual([
      "+ root",
      "root",
      "child",
      "- ~none",
    ]);
  });
});

describe("moveInOutline", () => {
  const rows = outline("projects", { expansion: only("app") });
  const move = (key: OutlineKey, index: number, lastIndex: number | null = null) => {
    const result = moveInOutline(key, rows, index, lastIndex);
    return result?.to === "row" ? result.row.key : result;
  };
  const at = (index: number) => rows[index]!.key;

  it("walks headings and threads, and stays at the ends", () => {
    expect(drawn(rows)).toEqual(["+ app", "ask", "old-1", "- site"]);
    expect(move("ArrowDown", 0)).toBe(at(1));
    expect(move("ArrowDown", 3)).toBe(at(3));
    expect(move("ArrowUp", 0)).toBe(at(0));
    expect(move("End", 0)).toBe(at(3));
  });

  it("opens, enters, leaves and closes a group sideways", () => {
    expect(move("ArrowRight", 3)).toEqual({ to: "flip", group: "site" });
    expect(move("ArrowRight", 0)).toBe(at(1));
    expect(move("ArrowRight", 1)).toEqual({ to: "detail" });
    expect(move("ArrowLeft", 2)).toBe(at(0));
    expect(move("ArrowLeft", 0)).toEqual({ to: "flip", group: "app" });
    expect(move("ArrowLeft", 3)).toBeNull();
  });

  it("goes on from the place the open thread left", () => {
    expect(move("ArrowDown", -1, 2)).toBe(at(2));
    expect(move("ArrowUp", -1, 2)).toBe(at(1));
    expect(move("ArrowDown", -1)).toBe(at(0));
    expect(moveInOutline("ArrowDown", [], -1, 2)).toBeNull();
  });
});

describe("cursorIndex", () => {
  it("is on the heading the keys reached, and follows the open thread otherwise", () => {
    const rows = outline("projects", { expansion: only("app"), openThread: "ask" });
    expect(cursorIndex(rows, "site", "ask")).toBe(3);
    expect(cursorIndex(rows, null, "ask")).toBe(1);
    // The cursor was on another thread, which something else has since replaced.
    expect(cursorIndex(rows, rows[2]!.key, "ask")).toBe(1);
    // With no thread open, the cursor may be on any row.
    expect(cursorIndex(rows, rows[2]!.key, null)).toBe(2);
    // An open thread that left the outline has no row, whatever the cursor was on.
    expect(cursorIndex(rows, JSON.stringify(["elsewhere", "old-1"]), "gone")).toBe(-1);
  });

  it("stays on its thread through regrouping, in the same group where it can", () => {
    const all = { expansion: { default: true, overrides: [] }, narrowed: false, openThread: null };
    const threads = [
      thread("both", "working", { tags: ["a", "b"] }),
      thread("one", "quiet", { tags: ["b"] }),
    ];
    const byState = outlineRows(sliceBy("state", threads), all);
    const byTag = outlineRows(sliceBy("tag", threads), all);
    const byAccount = outlineRows(sliceBy("account", threads), all);
    expect(drawn(byTag)).toEqual(["+ a", "both", "+ b", "both", "one"]);

    const from = byState.find((row) => row.kind === "thread" && row.thread.key === "both")!.key;
    expect(cursorIndex(byTag, from, null)).toBe(1);
    expect(byAccount[cursorIndex(byAccount, byTag[3]!.key, null)]).toMatchObject({
      kind: "thread",
      thread: { key: "both" },
    });
    expect(cursorIndex(byTag, JSON.stringify(["b", "both"]), null)).toBe(3);
    expect(cursorIndex(byAccount, "a", null)).toBe(-1);
    expect(findRowKeyForThread(byTag, "both", "b")).toBe(byTag[3]!.key);
    expect(findRowKeyForThread(byTag, "both", "gone")).toBe(byTag[1]!.key);
    expect(findRowKeyForThread(byTag, "gone")).toBeNull();
  });

  it.each([
    [JSON.stringify(["app", "ask"]), "ask"],
    ["app", null],
    ["123", null],
    ['["one"]', null],
    ["[1,2]", null],
    [null, null],
  ])("reads the thread of row key %j as %j", (key, expected) => {
    expect(threadKeyFromRowKey(key)).toBe(expected);
  });
});

describe("fallbackCursorAfterHide", () => {
  it("stands on the thread, else its heading, else the first row", () => {
    const rows = outline("projects", { expansion: only("app") });
    expect(fallbackCursorAfterHide(rows, "old-1", "app")).toBe(rows[2]!.key);
    expect(fallbackCursorAfterHide(rows, "run", "site")).toBe("site");
    expect(fallbackCursorAfterHide(rows, "run", "gone")).toBe("app");
    expect(fallbackCursorAfterHide(rows, "run")).toBe("app");
    expect(fallbackCursorAfterHide([], "run", "site")).toBeNull();
  });
});

describe("threadAfter", () => {
  const rowsOf = (...keys: ReadonlyArray<string>) =>
    outline("now", {
      threads: keys.map((key, index) => thread(key, "needsYou", { activityAt: NOW - index })),
    });
  it.each([
    { from: "b", before: ["a", "b", "c"], now: ["a", "b", "c"], to: "c" },
    { from: "b", before: ["a", "b", "c"], now: ["a", "c"], to: "c" },
    // A settled thread that stays listed sinks to the end.
    { from: "a", before: ["a", "b", "c"], now: ["b", "c", "a"], to: "b" },
    { from: "c", before: ["a", "b", "c"], now: ["a", "b"], to: "b" },
    { from: "a", before: ["a"], now: ["a"], to: null },
  ])("moves from $from to $to", ({ from, before, now, to }) => {
    expect(threadAfter(before.indexOf(from), rowsOf(...before), rowsOf(...now))).toBe(to);
  });

  it("goes on in the group the thread was settled in", () => {
    const threads = [
      thread("both", "needsYou", { tags: ["a", "b"] }),
      thread("only-a", "quiet", { tags: ["a"] }),
      thread("only-b", "quiet", { tags: ["b"] }),
    ];
    const cut = { ...KNOWN_CUTS[1]!, groupBy: ["tag"] as const };
    const slice = sliceComb({ threads, cut, state: null, query: "", now: NOW });
    const rows = outlineRows(slice, { narrowed: true, openThread: "both" });
    const inB = rows.findLastIndex((row) => row.kind === "thread" && row.thread.key === "both");
    expect(threadAfter(inB, rows, rows)).toBe("only-b");
    // The cursor stays in that group too, though the thread before it stands in both.
    const onlyB = rows.findIndex((row) => row.kind === "thread" && row.thread.key === "only-b");
    const next = rows.find((row) => row.key === rowAfter(onlyB, rows, rows));
    expect(next).toMatchObject({ kind: "thread", thread: { key: "both" } });
    expect(next).toBe(rows[inB]);
  });
});

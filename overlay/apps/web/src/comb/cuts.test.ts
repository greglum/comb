import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFacetIndex,
  buildSuggestions,
  formatFilterChip,
  trailingFilterToken,
} from "./controls/queueSuggestions";
import {
  KNOWN_CUTS,
  buildFleetPulse,
  canToggleSettled,
  effectiveCut,
  facetsOf,
  holdRead,
  prBadgeState,
  prSummaryLabel,
  sliceComb,
  spanOf,
  withSpan,
} from "./cuts";
import { detectNaturalFilters, narrowToState, parseQuery } from "./query";
import type { CombCut, CombFilter, CombState, CombThread } from "./types";

const NOW = new Date(2026, 5, 15, 12).getTime();
const LAPTOP = { key: "laptop", label: "Laptop" };
const DESKTOP = { key: "desktop", label: "Desktop" };
const CODEX = { key: "codex", label: "Codex" };

function thread(key: string, patch: Partial<CombThread> = {}): CombThread {
  return {
    key,
    ref: { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make(key) },
    title: key,
    state: "quiet",
    project: { key: "laptop:app", label: "App" },
    repo: null,
    environment: LAPTOP,
    provider: CODEX,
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
    unread: false,
    activityAt: NOW,
    askedAt: patch.activityAt ?? NOW,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

const cutOf = (patch: Partial<CombCut> = {}): CombCut => ({
  ...KNOWN_CUTS.find((cut) => cut.id === "now")!,
  ...patch,
});

const slice = (
  threads: ReadonlyArray<CombThread>,
  input: { cut?: CombCut; state?: CombState; query?: string } = {},
) =>
  sliceComb({
    threads,
    cut: input.cut ?? cutOf(),
    state: input.state ?? null,
    query: input.query ?? "",
    now: NOW,
  });

const keys = (items: ReadonlyArray<{ readonly key: string }>) => items.map((item) => item.key);

describe("Comb slice", () => {
  it("counts every status while one is picked, so each count is what pressing it shows", () => {
    const threads = [
      thread("a", { state: "needsYou" }),
      thread("b", { state: "unread", unread: true }),
      // Read just now, and held in its place.
      thread("c", { state: "unread" }),
    ];
    const picked = slice(threads, { state: "unread" });
    expect(keys(picked.threads)).toEqual(["b", "c"]);
    expect(picked.counts).toMatchObject({ needsYou: 1, unread: 1, quiet: 1 });
  });

  it("resolves state: tokens by whole or partial name, and an unknown one matches nothing", () => {
    const threads = [
      thread("a", { state: "needsYou" }),
      thread("b", { state: "settled" }),
      thread("c", { state: "snoozed" }),
      thread("d", { parentKey: "a", rootKey: "a", state: "settled" }),
      thread("e", { state: "failed" }),
    ];
    expect(keys(slice(threads, { query: "state:settled" }).threads)).toEqual(["b"]);
    expect(keys(slice(threads, { query: "state:sett" }).threads)).toEqual(["b"]);
    expect(keys(slice(threads, { query: "state:s" }).threads).toSorted()).toEqual(["b", "c"]);
    expect(keys(slice(threads, { query: "state:failed" }).threads)).toEqual(["e"]);
    expect(keys(slice(threads, { query: "state:blocked" }).threads)).toEqual(["e"]);
    expect(keys(slice(threads, { query: "state:bogus" }).threads)).toEqual([]);
    expect(keys(slice(threads, { query: "state:" }).threads).toSorted()).toEqual(["a", "c", "e"]);
  });

  it.each([
    [false, false, ["root", "snoozed"]],
    [true, false, ["child", "root", "snoozed"]],
    [false, true, ["root", "snoozed", "settled"]],
  ])("with subagents %s and settled %s lists %j", (includeSubagents, includeSettled, expected) => {
    const threads = [
      thread("root"),
      thread("child", { parentKey: "root", rootKey: "root" }),
      thread("snoozed", { state: "snoozed" }),
      thread("settled", { state: "settled" }),
    ];
    const result = slice(threads, { cut: cutOf({ includeSubagents, includeSettled }) });
    expect(keys(result.threads)).toEqual(expected);
  });

  it("groups agents by family, and lists the threads without one last", () => {
    const result = slice(
      [
        thread("root", { title: "Root" }),
        thread("child", { parentKey: "root", rootKey: "root" }),
        thread("orphan-1", { parentKey: "gone", rootKey: "gone", activityAt: NOW - 1 }),
        thread("orphan-2", { parentKey: "gone", rootKey: "gone", activityAt: NOW - 2 }),
        thread("done", { state: "settled" }),
        thread("only-child", { parentKey: "done", rootKey: "done" }),
        thread("alone"),
      ],
      { cut: KNOWN_CUTS.find((cut) => cut.id === "agents")! },
    );
    expect(result.groups.map((group) => [group.label, keys(group.threads)])).toEqual([
      ["Root", ["child", "root"]],
      ["Earlier thread", ["orphan-1", "orphan-2"]],
      ["On their own", ["alone", "only-child"]],
    ]);
  });

  it("names the machine only where labels collide, and merges a model across accounts", () => {
    const threads = [
      thread("a"),
      thread("b", {
        project: { key: "desktop:app", label: "App" },
        account: { key: "desktop:codex", label: "Codex" },
        environment: DESKTOP,
      }),
      thread("c", { project: { key: "laptop:site", label: "Site" } }),
    ];
    const labels = (dimension: "project" | "model") =>
      slice(threads, { cut: cutOf({ groupBy: [dimension], sort: "title" }) }).groups.map(
        (group) => group.label,
      );
    expect(labels("project")).toEqual(["App · Desktop", "App · Laptop", "Site"]);
    expect(labels("model")).toEqual(["Model A"]);
  });

  it("puts a thread under each of its tags once, with untagged threads last", () => {
    const result = slice(
      [thread("a", { tags: ["ui", "bug", "ui"] }), thread("b", { state: "needsYou" })],
      { cut: cutOf({ groupBy: ["tag"] }) },
    );
    expect(result.groups.map((group) => [group.label, keys(group.threads)])).toEqual([
      ["bug", ["a"]],
      ["ui", ["a"]],
      ["No tag", ["b"]],
    ]);
    expect(result.counts).toMatchObject({ quiet: 1, needsYou: 1 });
  });

  it("tells a tag named like the key for no tag from having none", () => {
    const threads = [
      thread("none"),
      thread("odd", { tags: ["~none"] }),
      thread("odder", { tags: ["~~none"] }),
    ];
    const { groups } = slice(threads, { cut: cutOf({ groupBy: ["tag"], sort: "title" }) });
    expect(groups.map((group) => [group.label, keys(group.threads)])).toEqual([
      ["~~none", ["odder"]],
      ["~none", ["odd"]],
      ["No tag", ["none"]],
    ]);
    const filtered = (key: string) =>
      keys(
        slice(threads, { cut: cutOf({ filters: [{ dimension: "tag", keys: [key] }] }) }).threads,
      );
    expect(groups.map((group) => filtered(group.key))).toEqual([["odder"], ["odd"], ["none"]]);
    // Saved views hold these keys, so they have to keep their meaning.
    expect([filtered("~none"), filtered("~~none")]).toEqual([["none"], ["odder"]]);
  });

  it.each([
    ["RESUME cafe", ["a"]],
    ["  résumé   codex ", ["a"]],
    ["resume missing", []],
    ["", ["a", "b"]],
  ])("finds %j", (query, expected) => {
    const threads = [thread("a", { title: "Résumé page", branch: "Open-the-Café" }), thread("b")];
    expect(keys(slice(threads, { query }).threads)).toEqual(expected);
  });

  it.each<[string, ReadonlyArray<CombFilter>, ReadonlyArray<string>]>([
    ["any key within a filter", [{ dimension: "tag", keys: ["ui", "bug"] }], ["a", "b"]],
    [
      "every filter",
      [
        { dimension: "tag", keys: ["ui", "bug"] },
        { dimension: "state", keys: ["failed"] },
      ],
      ["b"],
    ],
    ["an unknown key", [{ dimension: "tag", keys: ["gone"] }], []],
    ["no keys", [{ dimension: "tag", keys: [] }], ["b", "a", "c"]],
  ])("filters by %s", (_name, filters, expected) => {
    const threads = [
      thread("a", { tags: ["ui"] }),
      thread("b", { tags: ["bug"], state: "failed" }),
      thread("c"),
    ];
    const result = keys(slice(threads, { cut: cutOf({ filters }) }).threads);
    expect(result.toSorted()).toEqual(expected.toSorted());
  });
});

describe("the attention order", () => {
  it("does not move a thread or its project when an agent starts again by itself", () => {
    const site = { project: { key: "laptop:site", label: "Site" } };
    const at = (askedAt: number, activityAt: number, state: CombState = "working") => ({
      askedAt,
      activityAt,
      state,
    });
    const order = (threads: ReadonlyArray<CombThread>) => [
      keys(slice(threads).threads),
      keys(slice(threads, { cut: cutOf({ groupBy: ["project"] }) }).groups),
    ];
    const before = order([
      thread("a", at(NOW - 1, NOW - 1)),
      thread("b", { ...site, ...at(NOW - 2, NOW - 2) }),
    ]);
    expect(
      order([thread("a", at(NOW - 1, NOW - 1)), thread("b", { ...site, ...at(NOW - 2, NOW) })]),
    ).toEqual(before);
    // Nor does a project move when its work ends without news.
    expect(
      order([
        thread("a", at(NOW - 1, NOW - 1, "quiet")),
        thread("b", { ...site, ...at(NOW - 2, NOW) }),
      ])[1],
    ).toEqual(before[1]);
  });
});

describe("holdRead", () => {
  it("keeps a read thread in place, but not one that was settled or started again", () => {
    const threads = [
      thread("read"),
      thread("settled", { state: "settled" }),
      thread("busy", { state: "working" }),
      thread("other"),
    ];
    const held = holdRead(threads, new Set(["read", "settled", "busy"]));
    expect(held.map(({ state }) => state)).toEqual(["unread", "settled", "working", "quiet"]);
    expect(held[0]?.unread).toBe(false);
  });

  it("keeps the group of a read thread in place too", () => {
    const site = { project: { key: "laptop:site", label: "Site" } };
    const threads = [thread("read", { activityAt: NOW - 1000 }), thread("newer", site)];
    const cut = cutOf({ groupBy: ["project"] });
    expect(slice(threads, { cut }).groups[0]?.sample.key).toBe("newer");
    const held = holdRead(threads, new Set(["read"]));
    expect(slice(held, { cut }).groups[0]?.sample.key).toBe("read");
  });
});

describe("pr facet and effectiveCut", () => {
  it("groups and filters threads by pull request presence", () => {
    const withPr = thread("with-pr", { pullRequests: 2 });
    const withoutPr = thread("without-pr", { pullRequests: 0 });
    const context = { now: NOW, titles: new Map(), families: new Set<string>() };
    expect(facetsOf(withPr, "pr", context)).toEqual([{ key: "yes", label: "Has PR" }]);
    expect(facetsOf(withoutPr, "pr", context)).toEqual([{ key: "no", label: "No PR" }]);

    const grouped = slice([withPr, withoutPr], { cut: cutOf({ groupBy: ["pr"] }) });
    expect(grouped.groups.map((g) => [g.key, g.label, keys(g.threads)])).toEqual([
      ["no", "No PR", ["without-pr"]],
      ["yes", "Has PR", ["with-pr"]],
    ]);
  });

  it("auto-enables subagents for agent (Family) grouping without mutating the cut", () => {
    const saved = cutOf({ groupBy: ["agent"], includeSubagents: false });
    const effective = effectiveCut(saved);
    expect(saved.includeSubagents).toBe(false);
    expect(effective.includeSubagents).toBe(true);

    const plain = cutOf({ groupBy: ["project"], includeSubagents: false });
    expect(effectiveCut(plain)).toBe(plain);

    const result = slice(
      [thread("root", { title: "Root" }), thread("child", { parentKey: "root", rootKey: "root" })],
      { cut: saved },
    );
    expect(saved.includeSubagents).toBe(false);
    expect(keys(result.threads)).toEqual(["child", "root"]);
    expect(result.groups.map((g) => [g.label, keys(g.threads)])).toEqual([
      ["Root", ["child", "root"]],
    ]);
  });

  it("keeps a family filter on the same threads in every grouping, and when one settles", () => {
    const threads = [
      thread("root", { title: "Root" }),
      thread("child", { parentKey: "root", rootKey: "root" }),
      thread("alone"),
    ];
    const settledChild = threads.map((each) =>
      each.key === "child" ? { ...each, state: "settled" as const } : each,
    );
    const filter = (key: string): CombFilter => ({ dimension: "agent", keys: [key] });
    for (const groupBy of ["agent", "project"] as const) {
      const cut = cutOf({ groupBy: [groupBy], filters: [filter("root")] });
      expect(keys(slice(threads, { cut }).threads)).toEqual(["child", "root"]);
      expect(keys(slice(settledChild, { cut }).threads)).toEqual(["root"]);
      expect(formatFilterChip(filter("root"), buildFacetIndex(threads, NOW, cut))).toBe("Root");
      const onTheirOwn = { ...cut, filters: [filter("~none")] };
      expect(keys(slice(threads, { cut: onTheirOwn }).threads)).toEqual(["alone"]);
    }
  });
});

describe("pull request badge", () => {
  it.each([
    [{ open: 1 }, "open", "1 open pull request"],
    [{ open: 2, draft: 2 }, "draft", "2 draft pull requests"],
    [{ open: 1, merged: 1 }, "open", "2 pull requests (1 open, 1 merged)"],
    [{ merged: 2 }, "merged", "2 merged pull requests"],
    [{ merged: 1, closed: 1 }, "closed", "2 pull requests (1 merged, 1 closed)"],
  ])("shows %j as %s", (patch, state, label) => {
    const counts = { open: 0, draft: 0, merged: 0, closed: 0, ...patch };
    const summary = { ...counts, total: counts.open + counts.merged + counts.closed };
    expect([prBadgeState(summary), prSummaryLabel(summary)]).toEqual([state, label]);
  });
});

describe("parseQuery and inline tokens", () => {
  it("parses supported prefixes, quoted values, unknown prefixes, and incomplete tokens", () => {
    const parsed = parseQuery(
      'proj:"OSS Triage" acct:work provider:codex model:sonnet state:needsyou pr:yes tag:ui age:today env:laptop proj: foo:bar bug',
    );
    expect(Object.fromEntries(parsed.tokens)).toEqual({
      project: ["OSS Triage"],
      account: ["work"],
      provider: ["codex"],
      model: ["sonnet"],
      state: ["needsyou"],
      pr: ["yes"],
      tag: ["ui"],
      recency: ["today"],
      environment: ["laptop"],
    });
    expect(parsed.words).toEqual(["foo:bar", "bug"]);
  });

  it("applies inline tokens with OR within dimension, AND across dimensions, and ignores incomplete tokens", () => {
    const threads = [
      thread("a", {
        title: "Fix login",
        project: { key: "laptop:oss", label: "OSS Triage" },
        model: { key: "sonnet", label: "Claude Sonnet" },
        pullRequests: 1,
        state: "failed",
      }),
      thread("b", {
        title: "Fix navbar",
        project: { key: "laptop:site", label: "Site" },
        model: { key: "opus", label: "Claude Opus" },
        pullRequests: 0,
        githubPrKeys: [],
        state: "needsYou",
      }),
      thread("c", {
        title: "fix:bug cleanup",
        project: { key: "laptop:app", label: "App" },
        model: { key: "sonnet", label: "Claude Sonnet" },
        pullRequests: 0,
        githubPrKeys: [],
        state: "unread",
        unread: true,
      }),
    ];

    expect(keys(slice(threads, { query: 'proj:"OSS Triage" pr:yes' }).threads)).toEqual(["a"]);
    expect(keys(slice(threads, { query: "pr:no" }).threads)).toEqual(["b", "c"]);
    expect(keys(slice(threads, { query: "proj:site proj:app" }).threads)).toEqual(["b", "c"]);
    expect(keys(slice(threads, { query: "proj:app model:sonnet" }).threads)).toEqual(["c"]);
    expect(keys(slice(threads, { query: "proj:" }).threads)).toEqual(["b", "a", "c"]);
    // Keys hold ids nobody sees or types.
    for (const query of ["proj:laptop", "acct:laptop"]) {
      expect(keys(slice(threads, { query }).threads)).toEqual([]);
    }
    expect(keys(slice(threads, { query: "fix:bug" }).threads)).toEqual(["c"]);

    // state: narrows after counts when input.state === null; input.state remains authoritative.
    const byToken = slice(threads, { query: "state:needsyou" });
    expect(keys(byToken.threads)).toEqual(["b"]);
    expect(byToken.counts).toMatchObject({ needsYou: 1, failed: 1, unread: 1 });

    // The home charts type Quiet, which must leave the other counts to pick from.
    const quiet = narrowToState('fix statex "state:a" state:"needs you" proj:app', "quiet", false);
    const rest = 'fix statex "state:a" proj:app';
    expect(quiet).toEqual({ state: null, query: `state:quiet ${rest}` });
    expect(narrowToState(quiet.query, "quiet", true)).toEqual({ state: null, query: rest });
    expect(narrowToState(quiet.query, "needsYou", false)).toEqual({
      state: "needsYou",
      query: rest,
    });
    expect(slice(threads, { query: "state:quiet" }).counts).toEqual(slice(threads).counts);

    const overridden = slice(threads, { state: "failed", query: "state:needsyou" });
    expect(keys(overridden.threads)).toEqual(["a"]);
  });
});

describe("buildFleetPulse", () => {
  it("excludes settled threads, splits needsYou and blocked (limit-stopped first), disambiguates labels, and ranks accounts", () => {
    const threads = [
      thread("settled-fail", {
        state: "settled",
        project: { key: "laptop:done", label: "Done" },
        account: { key: "laptop:done-acct", label: "Done Acct" },
      }),
      thread("fail-new", { state: "failed", activityAt: NOW - 10 }),
      thread("limit-older", {
        state: "failed",
        activityAt: NOW - 80,
        limitResetAt: "2026-06-15T14:00:00.000Z",
        note: "Usage limit reached",
      }),
      thread("need-old", {
        state: "needsYou",
        activityAt: NOW - 100,
        project: { key: "desktop:app", label: "App" },
        account: { key: "desktop:codex", label: "Codex" },
        environment: DESKTOP,
      }),
      thread("need-new", {
        state: "needsYou",
        activityAt: NOW - 5,
        project: { key: "desktop:app", label: "App" },
        account: { key: "desktop:codex", label: "Codex" },
        environment: DESKTOP,
      }),
      thread("work-1", {
        state: "working",
        activityAt: NOW - 20,
        project: { key: "laptop:infra", label: "Infra" },
        account: { key: "laptop:claude", label: "Claude" },
      }),
      thread("idle-1", {
        state: "quiet",
        activityAt: NOW - 50,
        project: { key: "laptop:alpha", label: "Alpha" },
        account: { key: "laptop:aaa", label: "AAA" },
      }),
    ];

    const result = buildFleetPulse(slice(threads, { cut: cutOf({ includeSettled: true }) }), true);

    expect(result.scoped).toBe(true);
    expect(result.totalUnsettled).toBe(6);
    expect(keys(result.needsYou)).toEqual(["need-new", "need-old"]);
    expect(keys(result.blocked)).toEqual(["limit-older", "fail-new"]);

    expect(
      result.accounts.map((a) => [a.key, a.label, a.limitStopped, a.working, a.actionable]),
    ).toEqual([
      ["laptop:codex", "Codex · Laptop", 1, 0, 2],
      ["laptop:claude", "Claude", 0, 1, 0],
      ["desktop:codex", "Codex · Desktop", 0, 0, 2],
      ["laptop:aaa", "AAA", 0, 0, 0],
    ]);
  });

  it("ranks project loads by urgent threads, then size, and leaves snoozed ones out of the total", () => {
    const infra = { project: { key: "laptop:infra", label: "Infra" } };
    const threads = [
      thread("a", { state: "failed" }),
      thread("b", { state: "snoozed" }),
      ...["c", "d", "e"].map((key) => thread(key, { ...infra, state: "working" })),
      thread("f", {
        state: "quiet",
        project: { key: "desktop:app", label: "App" },
        environment: DESKTOP,
      }),
      thread("g", { state: "snoozed", project: { key: "laptop:asleep", label: "Asleep" } }),
    ];
    const { projects } = buildFleetPulse(slice(threads), false);
    expect(projects.map(({ key, label, total }) => [key, label, total])).toEqual([
      ["laptop:app", "App · Laptop", 1],
      ["laptop:infra", "Infra", 3],
      ["desktop:app", "App · Desktop", 1],
    ]);
    expect(projects[1]).toMatchObject({ needsYou: 0, failed: 0, unread: 0, working: 3, quiet: 0 });
  });

  it("gives each project one subtitle: its top ask, then its top blocked thread", () => {
    const old = { activityAt: NOW - 9 };
    const ask = { state: "needsYou", attentionReason: "approval" } as const;
    const limit = { state: "failed", limitStopped: true, ...old } as const;
    const failed = { state: "failed" } as const;
    const working = { state: "working" } as const;
    const unread = { state: "unread", unread: true } as const;
    const cases = [
      [[unread, working, limit, { ...ask, ...old }, ask], "Approval · 4"],
      [[{ ...ask, attentionReason: "question" }], "Question · 0"],
      [[ask, { ...ask, attentionReason: null, activityAt: NOW + 1 }], "Needs you · 1"],
      [[unread, working, failed, limit], "Limit · 3"],
      [[unread, working, failed], "Failed · 2"],
      [[{}, unread, working], null],
    ] as const;
    const threads = cases.flatMap(([patches], row) =>
      patches.map((patch, index) => {
        const project = { key: `${row}`, label: `${row}` };
        return thread(`${row}-${index}`, { title: `${index}`, project, ...patch });
      }),
    );
    const { projects } = buildFleetPulse(slice(threads), false);
    const subtitles = new Map(projects.map(({ key, subtitle }) => [key, subtitle]));
    expect(cases.map((_, row) => subtitles.get(`${row}`))).toEqual(cases.map(([, text]) => text));
  });

  it("lists available accounts without threads, and in a scoped view only a picked one", () => {
    const available = [
      { key: "laptop:codex", label: "Codex", provider: CODEX, environment: LAPTOP },
      { key: "desktop:codex", label: "Codex", provider: CODEX, environment: DESKTOP },
      { key: "laptop:idle", label: "Idle", provider: CODEX, environment: LAPTOP },
    ];
    const threads = [thread("a", { state: "working" })];
    const accounts = (scoped: boolean, filters: ReadonlyArray<CombFilter> = []) =>
      buildFleetPulse(slice(threads, { cut: cutOf({ filters }) }), scoped, available).accounts.map(
        ({ key, label, working }) => [key, label, working],
      );

    expect(accounts(false)).toEqual([
      ["laptop:codex", "Codex · Laptop", 1],
      ["desktop:codex", "Codex · Desktop", 0],
      ["laptop:idle", "Idle", 0],
    ]);
    expect(accounts(true, [{ dimension: "project", keys: ["laptop:app"] }])).toEqual([
      ["laptop:codex", "Codex", 1],
    ]);
    expect(accounts(true, [{ dimension: "account", keys: ["laptop:idle"] }])).toEqual([
      ["laptop:idle", "Idle", 0],
    ]);
  });
});

describe("detectNaturalFilters and queueSuggestions", () => {
  it("recognizes multi-word NL combinations, preserves unmatched/quoted text, and avoids ambiguous account guesses", () => {
    const threads = [
      thread("t1", {
        state: "failed",
        provider: { key: "claudeAgent", label: "Claude Code" },
        account: { key: "laptop:claude-work", label: "Claude Work" },
        project: { key: "laptop:lancedb", label: "LanceDB" },
        model: { key: "sonnet", label: "Claude Sonnet 4.6" },
        pullRequests: 1,
      }),
      thread("t2", {
        state: "needsYou",
        provider: { key: "claudeAgent", label: "Claude Code" },
        account: { key: "laptop:claude-personal", label: "Claude Personal" },
        project: { key: "laptop:lancedb", label: "LanceDB" },
        model: { key: "opus", label: "Claude Opus 4.6" },
      }),
      thread("t3", {
        state: "quiet",
        provider: { key: "codex", label: "Codex" },
        account: { key: "laptop:codex-work", label: "Codex Work" },
        project: { key: "laptop:app", label: "App" },
      }),
    ];
    const index = buildFacetIndex(threads, NOW, cutOf());

    expect(detectNaturalFilters("failed claude with pr", index)).toEqual({
      label: "Blocked · Claude Code · Has PR",
      state: "failed",
      filters: [
        { dimension: "provider", keys: ["claudeAgent"] },
        { dimension: "pr", keys: ["yes"] },
      ],
      remainingQuery: "",
    });

    expect(detectNaturalFilters("needs you lancedb", index)).toEqual({
      label: "Needs you · LanceDB",
      state: "needsYou",
      filters: [{ dimension: "project", keys: ["laptop:lancedb"] }],
      remainingQuery: "",
    });

    expect(detectNaturalFilters('failed claude "exact error" auth', index)).toEqual({
      label: "Blocked · Claude Code",
      state: "failed",
      filters: [{ dimension: "provider", keys: ["claudeAgent"] }],
      remainingQuery: '"exact error" auth',
    });

    // "work" matches both Claude Work and Codex Work: must not guess.
    expect(detectNaturalFilters("failed work", index)).toBeNull();

    // Explicit multi-word account name resolves to that account.
    expect(detectNaturalFilters("failed claude work with pr", index)).toEqual({
      label: "Blocked · Claude Work · Has PR",
      state: "failed",
      filters: [
        { dimension: "account", keys: ["laptop:claude-work"] },
        { dimension: "pr", keys: ["yes"] },
      ],
      remainingQuery: "",
    });
  });

  it("builds empty quick-filters, multi-category free-text results with fallback, and shared chip labels", () => {
    const threads = [
      thread("t1", {
        state: "needsYou",
        project: { key: "laptop:lancedb", label: "LanceDB" },
        provider: { key: "claudeAgent", label: "Claude Code" },
        account: { key: "laptop:claude", label: "Claude" },
        model: { key: "sonnet", label: "Claude Sonnet" },
        pullRequests: 1,
      }),
      thread("t2", {
        state: "unread",
        unread: true,
        project: { key: "desktop:lancedb", label: "LanceDB" },
        environment: DESKTOP,
        provider: { key: "codex", label: "Codex" },
        account: { key: "desktop:codex", label: "Codex" },
        model: { key: "gpt", label: "GPT-5" },
      }),
    ];
    const cut = cutOf();
    const index = buildFacetIndex(threads, NOW, cut);

    // Empty query omits 0-count "Blocked" and surfaces Needs you, Has PR, Projects, Accounts.
    const empty = buildSuggestions({
      facetIndex: index,
      cut,
      activeState: null,
      query: "",
      token: null,
    });
    expect(empty.map((item) => item.id)).toEqual([
      "quick:needsYou",
      "quick:pr:yes",
      "project:desktop:lancedb",
      "project:laptop:lancedb",
      "account:laptop:claude",
      "account:desktop:codex",
    ]);

    // Many active accounts stay uncapped in empty and prefix suggestions while projects stay at 3.
    const manyThreads = Array.from({ length: 12 }, (_, idx) =>
      thread(`acct-${idx}`, {
        project: { key: `laptop:proj-${idx % 5}`, label: `Proj ${idx % 5}` },
        account: { key: `laptop:acct-${idx}`, label: `Account ${idx}` },
      }),
    );
    const manyIndex = buildFacetIndex(manyThreads, NOW, cut);
    const manyEmpty = buildSuggestions({
      facetIndex: manyIndex,
      cut,
      activeState: null,
      query: "",
      token: null,
    });
    expect(manyEmpty.filter((item) => item.category === "Projects")).toHaveLength(3);
    expect(manyEmpty.filter((item) => item.category === "Accounts")).toHaveLength(12);
    const manyPrefix = buildSuggestions({
      facetIndex: manyIndex,
      cut,
      activeState: null,
      query: "acct:",
      token: trailingFilterToken("acct:"),
    });
    expect(manyPrefix).toHaveLength(12);

    // Free-text ranks across dimensions without adding a generic search fallback row.
    const typed = buildSuggestions({
      facetIndex: index,
      cut,
      activeState: null,
      query: "claude",
      token: trailingFilterToken("claude"),
    });
    expect(typed.some((item) => item.kind === "facet" && item.dimension === "provider")).toBe(true);
    expect(typed.some((item) => item.kind === "facet" && item.dimension === "account")).toBe(true);
    expect(typed.some((item) => item.kind === "facet" && item.dimension === "model")).toBe(true);

    // Natural filter stays without a generic search fallback row on multi-word query.
    const natural = buildSuggestions({
      facetIndex: index,
      cut,
      activeState: null,
      query: "needs you claude",
      token: trailingFilterToken("needs you claude"),
    });
    expect(natural[0]).toMatchObject({
      kind: "natural",
      suggestion: { label: "Needs you · Claude Code" },
    });

    // Explicit prefix still narrows to that dimension.
    const prefixed = buildSuggestions({
      facetIndex: index,
      cut,
      activeState: null,
      query: "proj:desk",
      token: trailingFilterToken("proj:desk"),
    });
    expect(prefixed.map((item) => item.id)).toEqual(["project:desktop:lancedb"]);
    const byId = { facetIndex: index, cut, activeState: null, query: "acct:top" };
    expect(buildSuggestions({ ...byId, token: trailingFilterToken(byId.query) })).toEqual([]);

    expect(formatFilterChip({ dimension: "project", keys: ["desktop:lancedb"] }, index)).toBe(
      "LanceDB · Desktop",
    );

    const idle = buildFacetIndex(threads, NOW, cut, [
      {
        key: "laptop:antigravity",
        label: "Antigravity",
        provider: { key: "antigravity", label: "Antigravity" },
        environment: LAPTOP,
      },
      { key: "laptop:codex", label: "Codex", provider: CODEX, environment: LAPTOP },
    ]);
    const accountChip = (key: string) =>
      formatFilterChip({ dimension: "account", keys: [key] }, idle);
    expect(accountChip("laptop:antigravity")).toBe("Antigravity");
    expect(accountChip("laptop:codex")).toBe("Codex · Laptop");
    expect(accountChip("desktop:codex")).toBe("Codex · Desktop");
    expect(idle.accounts.map(({ key }) => key)).not.toContain("laptop:antigravity");
  });

  it("ignores prototype property names as query prefixes without throwing", () => {
    expect(trailingFilterToken("constructor:test")).toBeNull();
    expect(trailingFilterToken("toString:foo")).toBeNull();
    const threads = [thread("a", { title: "constructor:test fix" })];
    expect(keys(slice(threads, { query: "constructor:test" }).threads)).toEqual(["a"]);
  });

  it("uses cumulative COMB_SPANS for age: tokens, suggestions, counts, and chip labels", () => {
    const hour = 3_600_000;
    const day = 24 * hour;
    const threads = [
      thread("h", { activityAt: NOW - 10 * 60_000 }),
      thread("t", { activityAt: NOW - 3 * hour }),
      thread("y", { activityAt: NOW - day }),
      thread("w", { activityAt: NOW - 4 * day }),
      thread("m", { activityAt: NOW - 15 * day }),
      thread("o", { activityAt: NOW - 60 * day }),
    ];

    for (const [query, expected] of [
      ["age:hour", ["h"]],
      ["age:today", ["h", "t"]],
      ["age:yesterday", ["y"]],
      ["age:week", ["h", "t", "y", "w"]],
      ['age:"Past 7 days"', ["h", "t", "y", "w"]],
      ["age:month", ["h", "t", "y", "w", "m"]],
      ["age:older", ["o"]],
      ["age:any", ["h", "t", "y", "w", "m", "o"]],
      ['age:"Any time"', ["h", "t", "y", "w", "m", "o"]],
    ] as const) {
      expect(keys(slice(threads, { query }).threads)).toEqual(expected);
    }

    const todayCut = cutOf({ filters: withSpan(cutOf(), "Today") });
    expect(spanOf(todayCut)).toBe("Today");
    expect(keys(slice(threads, { cut: todayCut }).threads)).toEqual(["h", "t"]);

    const index = buildFacetIndex(threads, NOW, todayCut);
    const ageItems = buildSuggestions({
      facetIndex: index,
      cut: todayCut,
      activeState: null,
      query: "age:",
      token: trailingFilterToken("age:"),
    });
    expect(
      ageItems.map((item) =>
        item.kind === "facet" ? [item.key, item.count, item.active] : [item.kind],
      ),
    ).toEqual([
      ["hour", 1, false],
      ["today", 2, true],
      ["yesterday", 1, false],
      ["week", 4, false],
      ["month", 5, false],
      ["older", 1, false],
    ]);
    expect(formatFilterChip(todayCut.filters[0]!, index)).toBe("Today");
    expect(withSpan(todayCut, null)).toEqual([]);
  });
});

describe("canToggleSettled", () => {
  it("offers no Settle on a usage limit, but always offers Unsettle", () => {
    const limits: ReadonlyArray<Partial<CombThread>> = [
      { limitStopped: true },
      { limitResetAt: "2026-06-15T20:00:00.000Z" },
    ];
    for (const limit of limits) {
      expect(canToggleSettled(thread("a", { state: "failed", ...limit }))).toBe(false);
      expect(canToggleSettled(thread("a", { state: "settled", ...limit }))).toBe(true);
    }
    expect(canToggleSettled(thread("a", { state: "failed", limitStopped: false }))).toBe(true);
  });
});

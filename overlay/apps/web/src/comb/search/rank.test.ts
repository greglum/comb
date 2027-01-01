import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadSearchMatch } from "@t3tools/client-runtime/state/thread-search";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { KNOWN_CUTS, sliceComb } from "../cuts";
import { combThreads } from "../host";
import { freeTextOf } from "../query";
import type { CombCut } from "../types";
import { applyLockedOrder, rankGlobalSearch, resolveSearchScope } from "./rank";

const AT = "2026-04-10T10:00:00.000Z";
const NOW = Date.parse("2026-04-10T12:00:00.000Z");
const LAPTOP = EnvironmentId.make("laptop");
const DESKTOP = EnvironmentId.make("desktop");
const LABELS = new Map([
  ["laptop", "Travel"],
  ["desktop", "Office"],
]);
const CUT = KNOWN_CUTS.find((cut) => cut.id === "now")!;

const shell = (
  environmentId: EnvironmentId,
  id: string,
  patch: Partial<EnvironmentThreadShell> = {},
) => {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId,
    projectId: ProjectId.make("app"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
    title: id,
    branch: null,
    createdAt: AT,
    updatedAt: AT,
    archivedAt: null,
    lastVisitedAt: AT,
    latestUserMessageAt: AT,
    latestUserAuthoredMessageAt: AT,
    latestRun: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    settledOverride: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pullRequests: [],
    source: {} as EnvironmentThreadShell["source"],
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    ...patch,
  };
  return thread as EnvironmentThreadShell;
};

const match = (
  environmentId: EnvironmentId,
  id: string,
  patch: Partial<EnvironmentThreadSearchMatch> = {},
): EnvironmentThreadSearchMatch => ({
  environmentId,
  threadId: ThreadId.make(id),
  projectId: ProjectId.make("app"),
  source: "assistant",
  snippet: `${environmentId} ${id}`,
  messageCreatedAt: AT,
  quality: 1,
  ...patch,
});

const rank = (
  shells: ReadonlyArray<EnvironmentThreadShell>,
  matches: ReadonlyArray<EnvironmentThreadSearchMatch>,
  patch: Partial<Parameters<typeof rankGlobalSearch>[0]> = {},
) =>
  rankGlobalSearch({
    shells,
    freeText: "retry",
    matchedQuery: "retry",
    matches,
    projectTitleOf: () => null,
    environmentLabelOf: null,
    hasClientOnlyFacets: false,
    previousOrder: null,
    locked: false,
    now: NOW,
    ...patch,
  });

const slice = (
  shells: ReadonlyArray<EnvironmentThreadShell>,
  ranked: ReturnType<typeof rankGlobalSearch>,
  query: string,
  lockedOrder: ReadonlyArray<string> | null = null,
) => {
  const { order: _, ...search } = ranked;
  return sliceComb({
    threads: combThreads({
      shells,
      delegated: new Set(),
      projects: new Map(),
      environmentLabels: LABELS,
      providers: new Map(),
      now: new Date(NOW).toISOString(),
    }),
    cut: CUT,
    state: null,
    query,
    now: NOW,
    globalSearch: {
      ...search,
      lockedOrder,
      freeText: freeTextOf(query),
      matchedQuery: "retry",
      isPending: false,
      failed: false,
    },
  });
};

const keys = (items: ReadonlyArray<{ readonly key: string }>) => items.map(({ key }) => key);

describe("Comb global search", () => {
  it("lists title, message and Comb-only hits once each, and keeps machines and filters apart", () => {
    const tagged = { source: { tags: ["retry"] } as unknown as EnvironmentThreadShell["source"] };
    const shells = [
      shell(LAPTOP, "tagged", tagged),
      // The same id on two machines: one hit is a message, the other a title.
      shell(LAPTOP, "same", { title: "Queue work" }),
      shell(DESKTOP, "same", { title: "Retry the queue" }),
      shell(LAPTOP, "unrelated"),
    ];
    const ranked = rank(shells, [
      match(LAPTOP, "same", { messageId: MessageId.make("m1") }),
      match(DESKTOP, "same"),
    ]);
    const all = slice(shells, ranked, "retry");
    expect(keys(all.threads)).toEqual(["desktop:same", "laptop:same", "laptop:tagged"]);
    expect(all.groups).toEqual([]);
    expect([...all.search!.snippets]).toEqual([
      [
        "laptop:same",
        {
          source: "assistant",
          snippet: "laptop same",
          query: "retry",
          messageId: "m1",
          quality: 1,
        },
      ],
    ]);
    expect(keys(slice(shells, ranked, "retry env:travel").threads)).toEqual([
      "laptop:same",
      "laptop:tagged",
    ]);
    expect(freeTextOf(' env:travel "retry  queue" state: "')).toBe('"retry  queue"');
  });

  it("asks only the machines and projects in scope, and lists settled and cut-off results", () => {
    const project = (environmentId: EnvironmentId, id: string, title: string) => ({
      environmentId,
      id: ProjectId.make(id),
      title,
    });
    const scope = (query: string, patch: Partial<CombCut> = {}) =>
      resolveSearchScope({
        query,
        cut: { ...CUT, ...patch },
        state: null,
        connectedEnvironmentIds: [LAPTOP, DESKTOP],
        environmentLabels: new Map([...LABELS].map(([key, label]) => [key, { key, label }])),
        projects: [
          project(LAPTOP, "a", "App"),
          project(DESKTOP, "b", "App"),
          project(DESKTOP, "c", "Site"),
        ],
      });
    expect(scope("retry")).toEqual({
      environmentIds: [LAPTOP, DESKTOP],
      hasClientOnlyFacets: false,
    });
    expect(scope("retry project:app")).toMatchObject({
      environmentIds: [LAPTOP, DESKTOP],
      projectIdsByEnvironment: { laptop: ["a"], desktop: ["b"] },
    });
    const onlyApp = { filters: [{ dimension: "project", keys: ["desktop:b"] }] } as const;
    expect(scope("retry project:app project:site env:office env:gone", onlyApp)).toMatchObject({
      environmentIds: [DESKTOP],
      projectIdsByEnvironment: { desktop: ["b"] },
    });
    expect(scope("retry env:nowhere").environmentIds).toEqual([]);
    expect(scope("retry project:nothing").environmentIds).toEqual([]);
    expect(scope(`retry project:${LAPTOP}`).environmentIds).toEqual([]);

    const settled = shell(LAPTOP, "old", { settledOverride: "settled" });
    // Only one of the 50 is loaded, so the cap is counted before anything is left out.
    const matches = Array.from({ length: 50 }, (_, index) =>
      match(LAPTOP, index === 0 ? "old" : `gone-${index}`),
    );
    const { hasClientOnlyFacets } = scope("retry pr:no");
    const ranked = rank([settled], matches, { hasClientOnlyFacets });
    const result = slice([settled], ranked, "retry pr:no");
    expect(keys(result.threads)).toEqual(["laptop:old"]);
    expect(result.counts.settled).toBe(1);
    expect(result.search?.possiblyTruncated).toBe(true);
    expect(rank([settled], matches).possiblyTruncated).toBe(false);
    expect(rank([settled], matches.slice(1), { hasClientOnlyFacets }).possiblyTruncated).toBe(
      false,
    );
  });

  it("puts a late machine's better match below the rows once the order is locked", () => {
    const shells = [shell(LAPTOP, "first"), shell(LAPTOP, "second"), shell(DESKTOP, "late")];
    const early = [
      match(LAPTOP, "first", { quality: 0.8 }),
      match(LAPTOP, "second", { quality: 0.3 }),
    ];
    const both = [...early, match(DESKTOP, "late", { quality: 1.25 })];
    const { order } = rank(shells, early);
    expect(rank(shells, both, { previousOrder: order }).rankedKeys).toEqual([
      "desktop:late",
      "laptop:first",
      "laptop:second",
    ]);
    const locked = rank(shells, both, { previousOrder: order, locked: true });
    expect(locked.rankedKeys).toEqual(["laptop:first", "laptop:second", "desktop:late"]);
    // Unchanged results must return the same order, which the hook keeps in state while rendering.
    const again = rank(shells, both, { previousOrder: locked.order, locked: true });
    expect(again.order).toBe(locked.order);
  });

  it("puts late title and message hits below every kind of row once the list is locked", () => {
    const tagged = { source: { tags: ["retry"] } as unknown as EnvironmentThreadShell["source"] };
    const early = [shell(LAPTOP, "message"), shell(LAPTOP, "tagged", tagged)];
    const hit = match(LAPTOP, "message", { quality: 0.3 });
    const first = rank(early, [hit]);
    const shown = keys(slice(early, first, "retry").threads);
    expect(shown).toEqual(["laptop:message", "laptop:tagged"]);

    const all = [
      ...early,
      shell(DESKTOP, "title", {
        title: "Retry the queue",
        settledOverride: "settled",
        latestUserMessageAt: "2026-01-10T10:00:00.000Z",
      }),
      shell(DESKTOP, "late"),
    ];
    const matches = [hit, match(DESKTOP, "late", { quality: 1.25 })];
    const late = rank(all, matches, { previousOrder: first.order, locked: true });
    // Free, the title goes above the locked rows, and the message above the Comb-only one.
    expect(keys(slice(all, late, "retry").threads)).toEqual([
      "desktop:title",
      "laptop:message",
      "desktop:late",
      "laptop:tagged",
    ]);
    const locked = keys(slice(all, late, "retry", shown).threads);
    expect(locked).toEqual([...shown, "desktop:title", "desktop:late"]);
    expect(keys(slice(all, late, "retry", locked).threads)).toEqual(locked);
    // A row that is gone closes up, and unchanged rows return the same order.
    expect(applyLockedOrder(locked.slice(1), locked)).toEqual(locked.slice(1));
    expect(applyLockedOrder(locked.toReversed(), locked)).toBe(locked);
  });

  it("lets the next visible message lead when a client filter hides the strongest hit", () => {
    const hidden = shell(LAPTOP, "hidden");
    const visibleMsg = shell(LAPTOP, "visible-msg");
    const projectOnly = shell(LAPTOP, "project-only", {
      projectId: "proj-retry" as EnvironmentThreadShell["projectId"],
    });
    const shells = [hidden, visibleMsg, projectOnly];
    const matches = [
      match(LAPTOP, "hidden", { quality: 1.5, snippet: "exact retry hit" }),
      match(LAPTOP, "visible-msg", { quality: 1.2, snippet: "second retry hit" }),
    ];
    const projectTitleOf = (t: EnvironmentThreadShell) =>
      t.projectId === "proj-retry" ? "Retry" : "App";
    const eligibleKeys = new Set(["laptop:visible-msg", "laptop:project-only"]);
    const withoutEligible = rankGlobalSearch({
      shells,
      freeText: "retry",
      matchedQuery: "retry",
      matches,
      projectTitleOf,
      environmentLabelOf: null,
      hasClientOnlyFacets: true,
      previousOrder: null,
      locked: false,
      now: NOW,
    });
    expect(withoutEligible.rankedKeys.filter((k) => eligibleKeys.has(k))).toEqual([
      "laptop:project-only",
      "laptop:visible-msg",
    ]);
    const withEligible = rankGlobalSearch({
      shells,
      freeText: "retry",
      matchedQuery: "retry",
      matches,
      projectTitleOf,
      environmentLabelOf: null,
      eligibleKeys,
      hasClientOnlyFacets: true,
      previousOrder: null,
      locked: false,
      now: NOW,
    });
    expect(withEligible.rankedKeys.filter((k) => eligibleKeys.has(k))).toEqual([
      "laptop:visible-msg",
      "laptop:project-only",
    ]);
  });
});

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { CombThread } from "../types";
import type { GithubInboxState } from "../useGithubInbox";
import { projectFleetMapGithub, sameNodeIdSet } from "./fleetMapGithub";
import type { MapNode } from "./fleetMapTypes";
import { GITHUB_NOTIFICATIONS_URL, type GithubInboxItem } from "./githubInbox";

function thread(key: string, patch: Partial<CombThread> = {}): CombThread {
  return {
    key,
    ref: { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make(key) },
    title: key,
    state: "quiet",
    unread: false,
    project: { key: "laptop:app", label: "App" },
    repo: "Acme/App",
    environment: { key: "laptop", label: "Laptop" },
    provider: { key: "codex", label: "Codex" },
    account: { key: "laptop:codex", label: "Codex" },
    model: { key: "model", label: "Model" },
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
    activityAt: 0,
    askedAt: 0,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

const node = (from: CombThread, patch: Partial<MapNode> = {}): MapNode => ({
  id: `thread:${from.key}`,
  kind: "thread",
  key: from.key,
  label: from.title,
  clusterId: null,
  parentId: null,
  thread: from,
  account: null,
  providerKey: null,
  state: from.state,
  activeCount: 0,
  totalCount: 0,
  accountCount: 0,
  context: false,
  satellite: false,
  crossAccountLabel: null,
  x: 0,
  y: 0,
  z: 0,
  radius: 10,
  colorKey: from.key,
  ...patch,
});

const item = (id: string, patch: Partial<GithubInboxItem> = {}): GithubInboxItem => ({
  id,
  repo: "Acme/App",
  kind: "PullRequest",
  number: 7,
  title: "Fix the build",
  reason: "review_requested",
  updatedAt: "2026-12-30T12:00:00.000Z",
  htmlUrl: "https://github.com/Acme/App/pull/7",
  ...patch,
});

const inbox = (
  items: GithubInboxItem[],
  patch: Partial<Extract<GithubInboxState, { status: "ready" }>> = {},
): GithubInboxState => ({
  status: "ready",
  items,
  hasMore: false,
  checkedAt: "2026-12-30T12:00:00.000Z",
  stale: false,
  staleReason: null,
  refreshing: false,
  refresh: async () => {},
  ...patch,
});

const project = (threads: CombThread[], state?: GithubInboxState) =>
  projectFleetMapGithub({ nodes: threads.map((each) => node(each)) }, state);
const alertIds = (alerts: readonly { readonly id: string }[] | undefined) =>
  alerts?.map(({ id }) => id);

const PR_7 = "acme/app#7";
const summary = (patch: Partial<NonNullable<CombThread["prSummary"]>>) => ({
  open: 0,
  draft: 0,
  merged: 0,
  closed: 0,
  total: 1,
  ...patch,
});

describe("projectFleetMapGithub threads", () => {
  it("matches pull requests and issues only by their own kind of link", () => {
    const threads = [
      thread("pr", { githubPrKeys: [PR_7] }),
      thread("issue", { githubIssueKeys: [PR_7] }),
      thread("neither"),
    ];
    const signals = project(
      threads,
      inbox([item("a"), item("b", { kind: "Issue", reason: "assign" })]),
    );
    expect(alertIds(signals.byThreadKey.get("pr")?.alerts)).toEqual(["a"]);
    expect(alertIds(signals.byThreadKey.get("issue")?.alerts)).toEqual(["b"]);
    expect(signals.byThreadKey.get("neither")).toMatchObject({
      alerts: [],
      hasActiveSignal: false,
    });
    expect([...signals.markedNodeIds]).toEqual(["thread:pr", "thread:issue"]);
  });

  it("keeps each alert once", () => {
    const twice = thread("a", { githubPrKeys: [PR_7, "Acme/App#7"] });
    const signals = project([twice], inbox([item("a")]));
    expect(alertIds(signals.byThreadKey.get("a")?.alerts)).toEqual(["a"]);
  });

  it("counts from the summary first, and marks open work but not merged work", () => {
    const { byThreadKey, markedNodeIds } = project([
      thread("synced", { openPullRequests: 9, prSummary: summary({ open: 2, draft: 1 }) }),
      thread("older", { openPullRequests: 1, pullRequests: 3 }),
      thread("merged", { prSummary: summary({ merged: 1 }), githubPrKeys: [PR_7] }),
    ]);
    expect(byThreadKey.get("synced")).toMatchObject({ openPrs: 2 });
    expect(byThreadKey.get("older")).toMatchObject({ openPrs: 1 });
    expect(byThreadKey.get("merged")).toMatchObject({ mergedPrs: 1 });
    expect([...markedNodeIds]).toEqual(["thread:synced", "thread:older"]);
  });

  it("words CI without a verdict, and does not trust a link to somewhere else", () => {
    const signals = project(
      [thread("a", { githubPrKeys: [PR_7] })],
      inbox([
        item("ci", { reason: "ci_activity" }),
        item("bad", { reason: "new_reason", htmlUrl: "https://example.com/Acme/App/pull/7" }),
      ]),
    );
    expect(signals.byThreadKey.get("a")?.alerts).toMatchObject([
      { reasonText: "CI activity", url: "https://github.com/Acme/App/pull/7" },
      { reasonText: "Activity", url: GITHUB_NOTIFICATIONS_URL },
    ]);
  });
});

describe("projectFleetMapGithub projects", () => {
  it("gives the rest of a repository to its projects and to no thread", () => {
    const other = { key: "laptop:other", label: "Other" };
    const signals = project(
      [
        thread("linked", { githubPrKeys: [PR_7] }),
        thread("unrelated"),
        thread("elsewhere", { project: other, repo: "acme/other" }),
        thread("local", { project: { key: "laptop:local", label: "Local" }, repo: null }),
      ],
      inbox([
        item("release", { kind: "Release", number: null, repo: "acme/APP" }),
        item("unlinked", { number: 8 }),
        item("linked"),
      ]),
    );
    expect(alertIds(signals.byThreadKey.get("unrelated")?.alerts)).toEqual([]);
    expect([...signals.markedNodeIds]).toEqual(["thread:linked"]);
    // The linked one leads, and is not there twice.
    const app = signals.byProjectKey.get("laptop:app");
    expect(alertIds(app?.alerts)).toEqual(["linked", "release", "unlinked"]);
    expect(signals.byProjectKey.get("laptop:other")?.alerts).toEqual([]);
    expect(signals.byProjectKey.get("laptop:local")).toMatchObject({ alerts: [] });
  });

  it("counts threads by state and a shared pull request once, without context threads", () => {
    const open = { githubPrKeys: [PR_7], prSummary: summary({ open: 1 }) };
    const nodes = [
      node(thread("a", { ...open, repo: null })),
      node(thread("b", open)),
      node(thread("c", { githubPrKeys: ["acme/app#6"], prSummary: summary({ merged: 1 }) })),
      node(thread("context", { ...open, githubPrKeys: ["acme/app#5"] }), { context: true }),
    ];
    const signals = projectFleetMapGithub({ nodes });
    expect(signals.byProjectKey.get("laptop:app")).toEqual({
      threadsWithOpenPrs: 2,
      threadsWithMergedPrs: 1,
      distinctPrCount: 2,
      alerts: [],
      stale: false,
    });
    expect(signals.byThreadKey.has("context")).toBe(true);
  });

  it("says when the snapshot is old, and has no alerts while it is hidden", () => {
    const threads = [thread("a", { githubPrKeys: [PR_7], openPullRequests: 1 })];
    const appOf = (state: GithubInboxState) =>
      project(threads, state).byProjectKey.get("laptop:app");
    expect(appOf(inbox([item("a")]))?.stale).toBe(false);
    expect(appOf(inbox([item("a")], { stale: true }))).toMatchObject({
      stale: true,
      alerts: [{ id: "a" }],
    });
    expect(appOf(inbox([], { staleReason: "Rate limited" }))?.stale).toBe(true);
    expect(appOf({ status: "hidden", reason: "missing" })).toMatchObject({
      stale: false,
      alerts: [],
      threadsWithOpenPrs: 1,
    });
  });
});

describe("sameNodeIdSet", () => {
  it("compares by value, where none at all is the same as empty", () => {
    expect(sameNodeIdSet(undefined, new Set())).toBe(true);
    expect(sameNodeIdSet(new Set(["a", "b"]), new Set(["b", "a"]))).toBe(true);
    expect(sameNodeIdSet(undefined, new Set(["a"]))).toBe(false);
    expect(sameNodeIdSet(new Set(["a"]), new Set(["b"]))).toBe(false);
    expect(sameNodeIdSet(new Set(["a"]), new Set(["a", "b"]))).toBe(false);
  });
});

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "vite-plus/test";

import type { CombThread } from "../types";
import { projectPullRequests } from "./linkedPullRequests";

type Snapshot = NonNullable<ThreadPullRequestLink["snapshot"]>;
const DAY = (day: number) => `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`;

const link = (
  number: number,
  snapshot: Partial<Snapshot> | null,
  overrides: Partial<ThreadPullRequestLink> = {},
) =>
  ({
    host: "github.com",
    repository: "acme/app",
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    source: "manual",
    linkedAt: DAY(1),
    snapshot: snapshot && {
      state: "open",
      title: `PR ${number}`,
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      updatedAt: DAY(2),
      syncedAt: DAY(2),
      ...snapshot,
    },
    stack: null,
    ...overrides,
  }) as ThreadPullRequestLink;

interface Linked {
  readonly thread: CombThread;
  readonly links: ReadonlyArray<ThreadPullRequestLink>;
}

const thread = (
  id: string,
  links: ReadonlyArray<ThreadPullRequestLink>,
  overrides: Partial<CombThread> = {},
): Linked => ({
  links,
  thread: {
    key: `laptop:${id}`,
    ref: { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make(id) },
    title: id,
    state: "needsYou",
    unread: false,
    project: { key: "laptop:app", label: "app" },
    repo: null,
    environment: { key: "laptop", label: "Laptop" },
    provider: { key: "codex", label: "Codex" },
    account: { key: "laptop:codex", label: "Codex" },
    model: { key: "model", label: "Model" },
    group: null,
    branch: null,
    tags: [],
    parentKey: null,
    rootKey: `laptop:${id}`,
    runningSubagents: 0,
    pullRequests: links.length,
    githubPrKeys: [],
    githubIssueKeys: [],
    pinned: false,
    activityAt: 0,
    askedAt: 0,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...overrides,
  },
});

const rowsOf = (linked: ReadonlyArray<Linked>) =>
  projectPullRequests(
    linked.map((each) => each.thread),
    new Map(linked.map((each) => [each.thread.key, each.links])),
    ["laptop:app"],
  );

describe("projectPullRequests", () => {
  it("lists a pull request once, in its last synced state, with every thread that links it", () => {
    const rows = rowsOf([
      thread("child", [link(7, { syncedAt: DAY(3) })], {
        parentKey: "laptop:new",
        activityAt: 9,
      }),
      thread("old", [link(7, null)], { activityAt: 1 }),
      thread("new", [link(7, { state: "merged", syncedAt: DAY(5) }, { repository: "Acme/App" })], {
        activityAt: 5,
      }),
      thread("elsewhere", [link(7, {})], { project: { key: "laptop:site", label: "site" } }),
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.snapshot?.state).toBe("merged");
    expect(rows[0]?.threads.map(({ title }) => title)).toEqual(["new", "old", "child"]);
  });

  it("keeps the same number on another host or repository apart", () => {
    const rows = rowsOf([
      thread("a", [
        link(7, {}),
        link(7, {}, { host: "git.example.com" }),
        link(7, {}, { repository: "acme/site" }),
      ]),
    ]);
    expect(rows).toHaveLength(3);
  });

  it("puts open, draft and unsynced ones before the finished, and the newest first", () => {
    const rows = rowsOf([
      thread("a", [
        link(1, { state: "merged", updatedAt: DAY(9) }),
        link(2, { updatedAt: DAY(4) }),
        link(3, null, { linkedAt: DAY(6) }),
        link(4, { isDraft: true, updatedAt: DAY(5) }),
        link(5, { state: "closed", updatedAt: DAY(8) }),
      ]),
    ]);
    expect(rows.map(({ number }) => number)).toEqual([3, 4, 2, 1, 5]);
  });

  it("links to nothing but a web address", () => {
    const urls = ["javascript:alert(1)", "https://github.com/acme/app/pull/2"];
    const rows = rowsOf([
      thread(
        "a",
        urls.map((url, index) => link(index + 1, {}, { url })),
      ),
    ]);
    expect(new Map(rows.map(({ number, url }) => [number, url]))).toEqual(
      new Map([
        [1, null],
        [2, urls[1]],
      ]),
    );
  });
});

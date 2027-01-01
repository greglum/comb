import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { CombThread } from "../types";
import {
  correlateInboxThreads,
  GITHUB_NOTIFICATIONS_URL,
  type GithubInboxItem,
  type InboxMatch,
  isDirectInboxItem,
  isEmphasizedInboxReason,
  isInboxStale,
  isRoutineInboxReason,
  parseGithubInbox,
  reasonLabel,
} from "./githubInbox";

const NOW = Date.parse("2026-12-30T12:00:00.000Z");
const CHECKED_AT = "2026-12-30T11:59:00.000Z";

const rawItem = (patch: Record<string, unknown> = {}) => ({
  id: "1",
  repo: "Acme/App",
  kind: "PullRequest",
  number: 482,
  title: "Fix the build",
  reason: "review_requested",
  unread: true,
  updatedAt: CHECKED_AT,
  htmlUrl: "https://github.com/Acme/App/pull/482",
  ...patch,
});

const parse = (patch: Record<string, unknown> = {}) =>
  parseGithubInbox(
    JSON.stringify({
      version: 1,
      checkedAt: CHECKED_AT,
      pollIntervalSec: 60,
      hasMore: false,
      staleReason: null,
      items: [rawItem()],
      ...patch,
    }),
  );

const urlFor = (htmlUrl: unknown, patch: Record<string, unknown> = {}) =>
  parse({ items: [rawItem({ ...patch, htmlUrl })] })?.items[0]?.htmlUrl;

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
    pullRequests: 1,
    githubPrKeys: [],
    githubIssueKeys: [],
    pinned: false,
    activityAt: NOW,
    askedAt: NOW,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

/** A thread linked to the pull request of `rawItem`. */
const linked = (key: string, patch: Partial<CombThread> = {}) =>
  thread(key, { githubPrKeys: ["acme/app#482"], ...patch });

const inboxItem = (patch: Partial<GithubInboxItem> = {}): GithubInboxItem => ({
  ...(parse()?.items[0] as GithubInboxItem),
  ...patch,
});

const project = (id: string, patch: Record<string, unknown> = {}) =>
  ({
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("laptop"),
    title: id,
    repositoryIdentity: {
      canonicalKey: "github.com/acme/app",
      provider: "github",
      owner: "acme",
      name: "App",
    },
    ...patch,
  }) as unknown as EnvironmentProject;

const match = (
  threads: ReadonlyArray<CombThread>,
  {
    item = inboxItem(),
    projects = [],
    active = [],
  }: {
    readonly item?: GithubInboxItem;
    readonly projects?: ReadonlyArray<EnvironmentProject>;
    readonly active?: ReadonlyArray<string>;
  } = {},
): InboxMatch | undefined => {
  const found = correlateInboxThreads([item], threads, projects, active).get(item.id);
  // The match must not depend on the order threads and projects arrive in.
  expect(
    correlateInboxThreads([item], threads.toReversed(), projects.toReversed(), active).get(item.id),
  ).toEqual(found);
  return found;
};

const exactKey = (...args: Parameters<typeof match>) => {
  const found = match(...args);
  return found?.kind === "exact" ? found.thread.key : undefined;
};

const repoMatch = (...args: Parameters<typeof match>) => {
  const found = match(...args);
  if (found?.kind !== "repo") throw new Error(`Expected a repo match, got ${found?.kind}`);
  return {
    projects: found.projects.map((each) => `${each.environmentId}:${each.id}`),
    projectKey: found.projectKey,
    suggestions: found.suggestions.map((each) => each.thread.key),
    branchMatches: found.suggestions
      .filter((each) => each.branchMatch)
      .map((each) => each.thread.key),
  };
};

describe("parseGithubInbox", () => {
  it("reads a snapshot", () => {
    expect(parse({ hasMore: true, staleReason: "offline" })).toEqual({
      checkedAt: CHECKED_AT,
      pollIntervalSec: 60,
      hasMore: true,
      staleReason: "offline",
      items: [
        {
          id: "1",
          repo: "Acme/App",
          kind: "PullRequest",
          number: 482,
          title: "Fix the build",
          reason: "review_requested",
          updatedAt: CHECKED_AT,
          htmlUrl: "https://github.com/Acme/App/pull/482",
        },
      ],
    });
    expect(parse({ items: [] })?.items).toEqual([]);
    expect(parse({ items: [rawItem({ unread: false })] })?.items).toEqual([]);
  });

  it("reads the file of a collector whose first check failed", () => {
    expect(parse({ checkedAt: null, staleReason: "gh is not signed in", items: [] })).toMatchObject(
      { checkedAt: null, staleReason: "gh is not signed in", items: [] },
    );
  });

  it("rejects a file it cannot trust as a whole", () => {
    expect(parseGithubInbox("{")).toBeNull();
    expect(parseGithubInbox("[]")).toBeNull();
    for (const patch of [
      { version: 2 },
      { checkedAt: "yesterday" },
      { checkedAt: 5 },
      { pollIntervalSec: "60" },
      { pollIntervalSec: 0 },
      { pollIntervalSec: 1e9 },
      { hasMore: "no" },
      { staleReason: 5 },
      { items: null },
      { items: [null, { id: "x" }] },
    ]) {
      expect(parse(patch), JSON.stringify(patch)).toBeNull();
    }
  });

  it("leaves out bad and repeated items and softens unknown values", () => {
    const snapshot = parse({
      items: [
        null,
        rawItem({ id: 5 }),
        rawItem({ id: "bad-repo", repo: "acme/app/extra" }),
        rawItem({ id: "dot-repo", repo: "acme/.." }),
        rawItem({ id: "bad-date", updatedAt: "soon" }),
        rawItem({ id: "no-title", title: "\n" }),
        rawItem({ id: "ok", kind: "Gist", number: null, reason: 1, htmlUrl: null }),
        rawItem({ id: "ok", title: "again" }),
      ],
    });
    expect(snapshot?.items).toHaveLength(1);
    expect(snapshot?.items[0]).toMatchObject({ id: "ok", kind: "Other", number: null });
  });

  it("caps items and titles, and drops characters that could disguise a title", () => {
    const items = Array.from({ length: 31 }, (_, index) =>
      rawItem({ id: String(index), title: `a\u202eb\n${"x".repeat(300)}` }),
    );
    const snapshot = parse({ items });
    expect(snapshot?.items).toHaveLength(30);
    expect(snapshot?.hasMore).toBe(true);
    expect(snapshot?.items[0]?.title).toHaveLength(180);
    expect(snapshot?.items[0]?.title.startsWith("a b x")).toBe(true);
  });

  it("keeps links to the item on github.com", () => {
    for (const [url, patch] of [
      ["https://github.com/Acme/App/issues/482", { kind: "Issue" }],
      ["https://github.com/Acme/App/discussions/482", { kind: "Discussion" }],
      ["https://github.com/Acme/App/commit/0123456789abcdef", { kind: "Commit", number: null }],
      ["https://github.com/Acme/App/releases", { kind: "Release", number: null }],
      ["https://github.com/acme/app/pull/482", {}],
      [GITHUB_NOTIFICATIONS_URL, {}],
    ] as const) {
      expect(urlFor(url, patch)).toBe(url);
    }
  });

  it("sends every other link to the notifications page", () => {
    for (const url of [
      undefined,
      "",
      "/Acme/App/pull/482",
      "javascript:alert(1)",
      "data:text/html,hi",
      "http://github.com/Acme/App/pull/482",
      "https://github.com.evil.test/Acme/App/pull/482",
      "https://gist.github.com/Acme/App/pull/482",
      "https://evil.test/Acme/App/pull/482",
      "https://github.com@evil.test/Acme/App/pull/482",
      "https://user:pass@github.com/Acme/App/pull/482",
      "https://github.com:443/Acme/App/pull/482",
      "https://github.com:8443/Acme/App/pull/482",
      "https://github.com\\Acme/App/pull/482",
      " https://github.com/Acme/App/pull/482",
      "https://github.com/x/../Acme/App/pull/482",
      "https://github.com/Acme/App/pull/482?next=https://evil.test",
      "https://github.com/Acme/App/pull/482#x",
      "https://github.com/Acme/App/pull/482/files",
      "https://github.com/Acme/App/pull/483",
      "https://github.com/Other/App/pull/482",
      "https://github.com/login/oauth/authorize",
    ]) {
      expect(urlFor(url), String(url)).toBe(GITHUB_NOTIFICATIONS_URL);
    }
  });
});

describe("correlateInboxThreads exact links", () => {
  it("matches the exact repository and number", () => {
    const threads = [
      linked("app"),
      thread("site", { githubPrKeys: ["acme/site#482", "acme/site#9"] }),
    ];
    expect(exactKey(threads)).toBe("app");
    expect(exactKey(threads, { item: inboxItem({ repo: "Acme/Site" }) })).toBe("site");
    expect(exactKey(threads, { item: inboxItem({ repo: "Acme/Site", number: 9 }) })).toBe("site");
    for (const number of [48, null, 0, -482, 482.5]) {
      expect(match(threads, { item: inboxItem({ number }) })).toEqual({ kind: "external" });
    }
  });

  it("keeps pull requests and issues apart", () => {
    const pr = linked("pr");
    const issue = thread("issue", { githubIssueKeys: ["acme/app#482"] });
    expect(exactKey([pr, issue])).toBe("pr");
    expect(exactKey([pr, issue], { item: inboxItem({ kind: "Issue" }) })).toBe("issue");
    expect(exactKey([issue])).toBeUndefined();
    expect(exactKey([pr], { item: inboxItem({ kind: "Issue" }) })).toBeUndefined();
    expect(exactKey([pr, issue], { item: inboxItem({ kind: "Discussion" }) })).toBeUndefined();
  });

  it("prefers a working thread, then the newest activity, then the key", () => {
    const working = linked("working", { state: "working", activityAt: NOW - 5_000 });
    const asking = linked("asking", { state: "needsYou", activityAt: NOW });
    const older = linked("older", { activityAt: NOW - 1_000 });
    expect(exactKey([asking, working, older])).toBe("working");
    expect(exactKey([older, asking])).toBe("asking");
    expect(exactKey([linked("b"), linked("a"), linked("c")])).toBe("a");
  });

  it("opens the root of a subagent, and nothing when that root cannot be opened", () => {
    const child = linked("child", {
      parentKey: "middle",
      rootKey: "root",
      githubIssueKeys: ["acme/app#482"],
    });
    for (const item of [inboxItem(), inboxItem({ kind: "Issue" })]) {
      expect(exactKey([child, thread("root")], { item })).toBe("root");
      expect(exactKey([child], { item })).toBeUndefined();
      expect(exactKey([child, thread("root", { state: "settled" })], { item })).toBeUndefined();
      expect(exactKey([child, thread("root", { state: "snoozed" })], { item })).toBeUndefined();
    }
  });

  it("skips settled and snoozed threads, even under a live root", () => {
    const putAway = [
      linked("settled", { state: "settled", rootKey: "root" }),
      linked("snoozed", { state: "snoozed", rootKey: "root" }),
      thread("root"),
    ];
    expect(exactKey(putAway)).toBeUndefined();
    expect(exactKey([...putAway, linked("live", { activityAt: 0 })])).toBe("live");
  });

  it("wins over the repository, and without a project or from another repository", () => {
    const elsewhere = linked("elsewhere", { repo: "other/repo", activityAt: 0 });
    const suggested = thread("suggested", { state: "needsYou", branch: "fix-482" });
    expect(exactKey([elsewhere, suggested], { projects: [project("app")] })).toBe("elsewhere");
    expect(exactKey([elsewhere])).toBe("elsewhere");
  });
});

describe("correlateInboxThreads repositories", () => {
  it("answers for every notification by its id", () => {
    const matches = correlateInboxThreads(
      [
        inboxItem({ id: "exact" }),
        inboxItem({ id: "repo", number: 1 }),
        inboxItem({ id: "external", repo: "other/repo" }),
      ],
      [linked("a")],
      [project("app")],
      [],
    );
    expect([...matches].map(([id, { kind }]) => [id, kind])).toEqual([
      ["exact", "exact"],
      ["repo", "repo"],
      ["external", "external"],
    ]);
  });

  it("matches a repository with the longest names GitHub allows", () => {
    const [owner, name] = ["o".repeat(39), "n".repeat(100)];
    const repositoryIdentity = {
      canonicalKey: `github.com/${owner}/${name}`,
      provider: "github",
      owner,
      name,
    };
    expect(
      match([], {
        item: inboxItem({ repo: `${owner}/${name}` }),
        projects: [project("long", { repositoryIdentity })],
      }),
    ).toMatchObject({ kind: "repo", projectKey: "laptop:long" });
  });

  it("offers a project that has no threads", () => {
    expect(repoMatch([], { projects: [project("app")] })).toEqual({
      projects: ["laptop:app"],
      projectKey: "laptop:app",
      suggestions: [],
      branchMatches: [],
    });
  });

  it("ignores archived, unrelated and unverified projects", () => {
    const identity = (patch: Record<string, unknown>) => ({
      repositoryIdentity: {
        canonicalKey: "github.com/acme/app",
        provider: "github",
        owner: "acme",
        name: "app",
        ...patch,
      },
    });
    const ignored = [
      project("archived", { archivedAt: CHECKED_AT }),
      project("unrelated", identity({ name: "site" })),
      project("gitlab", identity({ provider: "gitlab" })),
      project("enterprise", identity({ canonicalKey: "github.acme.dev/acme/app" })),
      project("unnamed", identity({ name: undefined })),
      project("Acme/App", { repositoryIdentity: null, workspaceRoot: "/repos/Acme/App" }),
    ];
    expect(match([thread("a")], { projects: ignored })).toEqual({ kind: "external" });
    expect(
      repoMatch([], { projects: [...ignored, project("live", { archivedAt: null })] }).projects,
    ).toEqual(["laptop:live"]);
  });

  it("picks the only active project, then the best suggestion's, then the first by key", () => {
    const projects = [
      project("web"),
      project("app", { environmentId: EnvironmentId.make("server") }),
      project("app"),
    ];
    const pick = (active: ReadonlyArray<string>, threads: ReadonlyArray<CombThread> = []) =>
      repoMatch(threads, { projects, active }).projectKey;
    const onServer = thread("busy", {
      state: "needsYou",
      project: { key: "server:app", label: "App" },
    });
    const onWeb = thread("idle", { project: { key: "laptop:web", label: "Web" } });
    const inArchived = thread("best", {
      branch: "fix-482",
      project: { key: "laptop:archived", label: "Archived" },
    });

    expect(repoMatch([], { projects }).projects).toEqual([
      "laptop:app",
      "laptop:web",
      "server:app",
    ]);
    expect(pick(["laptop:web"], [onServer])).toBe("laptop:web");
    expect(pick(["laptop:web", "laptop:app"], [onServer])).toBe("server:app");
    expect(pick(["laptop:other"], [onServer, onWeb])).toBe("server:app");
    // Only the best suggestion counts, so the next one's project is not used instead.
    expect(pick([], [inArchived, onWeb])).toBe("laptop:app");
    expect(pick([])).toBe("laptop:app");
  });

  it("suggests only live root threads of the repository", () => {
    const threads = [
      thread("root", { repo: "ACME/app" }),
      thread("child", { rootKey: "root", parentKey: "root" }),
      thread("settled", { state: "settled" }),
      thread("snoozed", { state: "snoozed" }),
      thread("other", { repo: "acme/site" }),
      thread("unverified", { repo: null, title: "acme/app#482" }),
    ];
    expect(repoMatch(threads, { projects: [project("app")] }).suggestions).toEqual(["root"]);
  });

  it("ranks by branch, state, activity and key, and stops at three", () => {
    const projects = [project("app")];
    const suggest = (threads: ReadonlyArray<CombThread>) =>
      repoMatch(threads, { projects }).suggestions;
    const branch = thread("branch", { branch: "fix-482", activityAt: 0 });
    const asking = thread("asking", { state: "needsYou", activityAt: 1 });
    const failed = thread("failed", { state: "failed", activityAt: 2 });
    const working = thread("working", { state: "working", activityAt: 3 });
    const unread = thread("unread", { state: "unread", activityAt: 4 });
    const quiet = thread("quiet", { state: "quiet", activityAt: 5 });

    expect(suggest([quiet, unread, working, failed, asking, branch])).toEqual([
      "branch",
      "asking",
      "failed",
    ]);
    expect(suggest([unread, quiet, working])).toEqual(["working", "quiet", "unread"]);
    expect(suggest([thread("b"), thread("c"), thread("a")])).toEqual(["a", "b", "c"]);
  });

  it("reads whole numbers in a branch, for pull requests and issues only", () => {
    const projects = [project("app")];
    const isBranchMatch = (branch: string | null, patch: Partial<GithubInboxItem> = {}) =>
      repoMatch([thread("a", { branch })], {
        projects,
        item: inboxItem({ number: 123, ...patch }),
      }).branchMatches.length === 1;

    for (const branch of ["fix-123", "issue/123-cleanup", "123-work", "v2-fix123b"]) {
      expect(isBranchMatch(branch), branch).toBe(true);
      expect(isBranchMatch(branch, { kind: "Issue" }), branch).toBe(true);
    }
    for (const branch of ["fix-1234", "fix-0123", "fix-9123", "fix-12-3", "main", "", null]) {
      expect(isBranchMatch(branch), String(branch)).toBe(false);
    }
    expect(isBranchMatch("fix-123", { kind: "Discussion" })).toBe(false);
    expect(isBranchMatch("fix-null-0", { number: null })).toBe(false);
    expect(isBranchMatch("fix-0", { number: 0 })).toBe(false);
  });
});

describe("isInboxStale", () => {
  const ago = (seconds: number) => new Date(NOW - seconds * 1_000).toISOString();

  it("allows three missed checks, never counting an interval under a minute", () => {
    expect(isInboxStale(ago(180), 60, NOW)).toBe(false);
    expect(isInboxStale(ago(181), 60, NOW)).toBe(true);
    expect(isInboxStale(ago(180), 5, NOW)).toBe(false);
    expect(isInboxStale(ago(900), 300, NOW)).toBe(false);
    expect(isInboxStale(ago(901), 300, NOW)).toBe(true);
    expect(isInboxStale("never", 60, NOW)).toBe(true);
    expect(isInboxStale(null, 60, NOW)).toBe(true);
  });
});

describe("inbox reasons", () => {
  it("keeps only direct items, whatever their kind", () => {
    const items = parse({
      items: [
        "mention",
        "team_mention",
        "review_requested",
        "assign",
        "comment",
        "ci_activity",
        "author",
        "state_change",
        "something_new",
      ].map((reason) => rawItem({ id: reason, reason, kind: "Issue" })),
    })?.items;
    expect(items?.filter(isDirectInboxItem).map(({ id }) => id)).toEqual([
      "mention",
      "team_mention",
      "review_requested",
      "assign",
      "comment",
      "ci_activity",
    ]);
  });

  it("emphasizes requests, and calls unknown reasons routine", () => {
    const classify = (reason: string) =>
      isRoutineInboxReason(reason)
        ? "routine"
        : isEmphasizedInboxReason(reason)
          ? "emphasized"
          : "quiet";
    expect(["mention", "team_mention", "review_requested", "assign"].map(classify)).toEqual([
      "emphasized",
      "emphasized",
      "emphasized",
      "emphasized",
    ]);
    expect(["comment", "ci_activity"].map(classify)).toEqual(["quiet", "quiet"]);
    expect(["author", "state_change", "other", "something_new"].map(classify)).toEqual([
      "routine",
      "routine",
      "routine",
      "routine",
    ]);
  });
});

describe("reasonLabel", () => {
  it("names known reasons and calls the rest activity", () => {
    expect(
      [
        "review_requested",
        "mention",
        "comment",
        "ci_activity",
        "author",
        "assign",
        "state_change",
        "subscribed",
        "something_new",
      ].map(reasonLabel),
    ).toEqual([
      "Review requested",
      "Mention",
      "Comment",
      "CI",
      "Author",
      "Assigned",
      "State",
      "Activity",
      "Activity",
    ]);
  });
});

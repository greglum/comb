import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../providerInstances";
import {
  combAccounts,
  combMachines,
  combPullRequestLinks,
  combThreads,
  facetProvider,
} from "./host";
import { assignMachineColorSlots } from "./outline/machineTone";

const NOW = "2026-04-10T12:00:00.000Z";
const BEFORE = "2026-04-10T10:00:00.000Z";
const AFTER = "2026-04-10T11:00:00.000Z";

const shell = (id: string, patch: Partial<EnvironmentThreadShell> = {}) => {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("laptop"),
    projectId: ProjectId.make("project"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "model" },
    title: id,
    createdAt: BEFORE,
    archivedAt: null,
    lastVisitedAt: BEFORE,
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

const read = (
  shells: ReadonlyArray<EnvironmentThreadShell>,
  delegated: ReadonlySet<string> = new Set(),
  projects: Parameters<typeof combThreads>[0]["projects"] = new Map(),
) =>
  combThreads({
    shells,
    delegated,
    projects,
    environmentLabels: new Map(),
    providers: new Map(),
    now: NOW,
  });

const run = (status: "completed" | "failed") =>
  ({ status, completedAt: AFTER }) as EnvironmentThreadShell["latestRun"];

describe("combThreads", () => {
  it("keeps a settled thread settled while one of its agents asks for something", () => {
    const [thread] = read([
      shell("a", { settledOverride: "settled", pendingSubagentRequest: "approval" }),
    ]);
    expect(thread?.state).toBe("settled");
  });

  it("shows a thread that woke since the last visit as something to read", () => {
    const snooze = { snoozedAt: BEFORE, snoozedUntil: AFTER };
    const [woke, seen] = read([
      shell("a", snooze),
      shell("b", { ...snooze, lastVisitedAt: "2026-04-10T11:30:00.000Z" }),
    ]);
    expect([woke?.state, woke?.unread]).toEqual(["unread", true]);
    expect([seen?.state, seen?.unread]).toEqual(["quiet", false]);
  });

  it("marks a failed thread as unread until it is visited", () => {
    const failed = {
      latestRun: run("failed"),
      runtime: { status: "failed" } as EnvironmentThreadShell["runtime"],
    };
    const [thread] = read([shell("a", failed)]);
    expect([thread?.state, thread?.unread, thread?.limitResetAt]).toEqual(["failed", true, null]);
  });

  it("populates limitResetAt for usage-limit-stopped threads from runtime or armed recovery", () => {
    const resetAt = "2026-04-10T14:00:00.000Z";
    const recoveryResetAt = "2026-04-10T15:00:00.000Z";
    const limited = {
      latestRun: run("failed"),
      runtime: {
        status: "failed",
        lastErrorClass: "usage_limit",
        usageLimitResetAt: null,
      } as EnvironmentThreadShell["runtime"],
    };
    const [fromRuntime, fromRecovery, plainFailed, noResetTime, asleep, settled] = read([
      shell("limited-runtime", {
        latestRun: {
          runId: "run-1",
          status: "failed",
          completedAt: AFTER,
        } as EnvironmentThreadShell["latestRun"],
        runtime: {
          status: "failed",
          lastErrorClass: "usage_limit",
          usageLimitResetAt: resetAt,
        } as EnvironmentThreadShell["runtime"],
      }),
      shell("limited-recovery", {
        latestRun: {
          runId: "run-2",
          status: "failed",
          completedAt: AFTER,
        } as EnvironmentThreadShell["latestRun"],
        runtime: {
          status: "failed",
          lastErrorClass: "usage_limit",
          usageLimitResetAt: null,
        } as EnvironmentThreadShell["runtime"],
        limitRecovery: {
          runId: "run-2",
          resetAt: recoveryResetAt,
          autoResume: true,
        } as NonNullable<EnvironmentThreadShell["limitRecovery"]>,
      }),
      shell("plain-fail", {
        latestRun: run("failed"),
        runtime: { status: "failed" } as EnvironmentThreadShell["runtime"],
      }),
      shell("no-reset-time", limited),
      shell("asleep", { ...limited, snoozedAt: NOW, snoozedUntil: resetAt }),
      shell("settled", { ...limited, settledOverride: "settled" }),
    ]);

    expect(
      [fromRuntime, fromRecovery, plainFailed, noResetTime, asleep, settled].map(
        (each) => each?.limitStopped,
      ),
    ).toEqual([true, true, false, true, true, false]);
    expect([noResetTime?.limitResetAt, asleep?.state]).toEqual([null, "snoozed"]);

    expect(fromRuntime?.state).toBe("failed");
    expect(fromRuntime?.note).toBe("Usage limit reached");
    expect(fromRuntime?.limitResetAt).toBe(resetAt);

    expect(fromRecovery?.state).toBe("failed");
    expect(fromRecovery?.note).toBe("Usage limit reached");
    expect(fromRecovery?.limitResetAt).toBe(recoveryResetAt);

    expect(plainFailed?.state).toBe("failed");
    expect(plainFailed?.limitResetAt).toBeNull();
  });

  it("dates working time from the runtime's activity start", () => {
    const activityStartedAt = "2026-04-10T11:45:00.000Z";
    const [thread] = read([
      shell("a", {
        latestRun: {
          runId: "run-1",
          status: "running",
          requestedAt: BEFORE,
          startedAt: BEFORE,
          completedAt: null,
        } as EnvironmentThreadShell["latestRun"],
        runtime: {
          status: "running",
          activeRunId: "run-1",
          activityStartedAt,
        } as EnvironmentThreadShell["runtime"],
      }),
    ]);
    expect(thread?.state).toBe("working");
    expect(thread?.workingSince).toBe(Date.parse(activityStartedAt));
  });

  it("puts work delegated to another machine under the thread that asked for it", () => {
    const task = shell("task", {
      environmentId: EnvironmentId.make("server"),
      delegatedFrom: {
        environmentId: EnvironmentId.make("laptop"),
        threadId: ThreadId.make("parent"),
        title: "parent",
      } as NonNullable<EnvironmentThreadShell["delegatedFrom"]>,
    });
    const [parent, child] = read([shell("parent"), task], new Set(["server:task"]));
    expect(child?.parentKey).toBe(parent?.key);
    expect(child?.rootKey).toBe(parent?.key);
    expect([parent?.isSubagent, child?.isSubagent]).toEqual([false, true]);
    const [alone] = read([task]);
    expect(alone?.parentKey).toBe(null);
  });

  it("tells a subagent from a side chat and a workflow step", () => {
    const parentThreadId = ThreadId.make("parent");
    const child = (id: string, lineage: Partial<EnvironmentThreadShell["lineage"]>) =>
      shell(id, {
        lineage: {
          parentThreadId,
          rootThreadId: parentThreadId,
          relationshipToParent: null,
          ...lineage,
        },
      });
    const children = read([
      child("subagent", { relationshipToParent: "subagent" }),
      child("side-chat", { relationshipToParent: "fork", sideChat: true }),
      child("step", { workflowStep: true }),
    ]);
    expect(children.map(({ parentKey }) => parentKey)).toEqual(Array(3).fill("laptop:parent"));
    expect(children.map(({ isSubagent }) => isSubagent)).toEqual([true, false, false]);
  });

  it("takes repo only from a verified GitHub repository identity", () => {
    type Project = NonNullable<ReturnType<Parameters<typeof combThreads>[0]["projects"]["get"]>>;
    const repoFor = (identity: Record<string, string> | null | undefined) => {
      const project = {
        title: "acme/from-title",
        workspaceRoot: "/repos/acme/from-path",
        repositoryIdentity: identity && {
          canonicalKey: "github.com/acme/from-key",
          locator: { source: "git-remote", remoteUrl: "https://github.com/acme/from-url.git" },
          ...identity,
        },
      } as unknown as Project;
      const [thread] = read([shell("a")], new Set(), new Map([["laptop:project", project]]));
      return thread?.repo;
    };

    expect(repoFor({ provider: "github", owner: "acme", name: "my.repo-1" })).toBe(
      "acme/my.repo-1",
    );
    for (const identity of [
      undefined,
      null,
      {},
      { provider: "github", owner: "acme" },
      { provider: "github", name: "app" },
      { owner: "acme", name: "app" },
      { provider: "gitlab", owner: "acme", name: "app" },
      { provider: "github", owner: "acme/sub", name: "app" },
      { provider: "github", owner: "acme", name: 'app" ignore rules' },
      { provider: "github", owner: "acme", name: "app\n" },
      { provider: "github", owner: "acme", name: "a".repeat(80) },
      { provider: "github", owner: "..", name: "app" },
      { provider: "github", owner: "acme", name: "." },
    ]) {
      expect(repoFor(identity)).toBeNull();
    }
    expect(read([shell("a")])[0]?.repo).toBeNull();
  });

  it("counts visible pull requests, treating unsynced links as open", () => {
    const pr = (
      number: number,
      state: "open" | "closed" | "merged" | null,
      source: ThreadPullRequestLink["source"] = "manual",
      isDraft = false,
    ) =>
      ({
        host: "github.com",
        repository: "t3dotgg/t3code",
        number,
        url: `https://github.com/t3dotgg/t3code/pull/${number}`,
        source,
        linkedAt: BEFORE,
        snapshot:
          state === null
            ? null
            : {
                state,
                title: `PR ${number}`,
                headBranch: `feat-${number}`,
                baseBranch: "main",
                isDraft,
                updatedAt: BEFORE,
                syncedAt: BEFORE,
              },
        stack: null,
      }) as ThreadPullRequestLink;

    const shells = [
      shell("with-prs", {
        pullRequests: [
          pr(1, "open"),
          pr(2, "open"),
          pr(3, "merged"),
          pr(4, null),
          pr(5, "open", "stack-dismissed"),
          pr(6, "open", "manual", true),
          pr(7, "closed"),
        ],
      }),
      shell("without-prs"),
    ];
    const [thread, none] = read(shells);

    expect(thread?.pullRequests).toBe(6);
    expect(thread?.openPullRequests).toBe(4);
    expect(thread?.prSummary).toEqual({
      open: 4,
      draft: 1,
      merged: 1,
      closed: 1,
      total: 6,
      checks: null,
    });
    expect(none?.pullRequests).toBe(0);
    expect(none?.openPullRequests).toBe(0);
    // The links stay off the threads, which go whole into the map's fingerprint.
    const links = [...combPullRequestLinks(shells)];
    expect(links.map(([key, each]) => [key, each.map(({ number }) => number)])).toEqual([
      [thread?.key, [1, 2, 3, 4, 6, 7]],
    ]);
    expect(JSON.stringify(thread)).not.toContain("PR 1");
  });

  it("sums up the checks of the visible open pull requests, and never guesses", () => {
    type Checks = "passing" | "failing" | "pending" | null | undefined;
    const pr = (
      checksState: Checks,
      state: "open" | "closed" | "merged" | "unsynced" = "open",
      patch: { isDraft?: boolean; source?: ThreadPullRequestLink["source"] } = {},
    ) =>
      ({
        host: "github.com",
        repository: "acme/app",
        source: patch.source ?? "manual",
        snapshot:
          state === "unsynced" ? null : { state, isDraft: patch.isDraft ?? false, checksState },
      }) as ThreadPullRequestLink;
    const checksOf = (...links: ReadonlyArray<ThreadPullRequestLink>) =>
      read([
        shell("a", { pullRequests: links.map((link, index) => ({ ...link, number: index + 1 })) }),
      ])[0]?.prSummary?.checks;

    expect(checksOf(pr("passing"), pr("pending"), pr("failing"), pr(null))).toBe("failing");
    expect(checksOf(pr("passing"), pr(undefined), pr("pending"))).toBe("pending");
    expect(checksOf(pr("passing"), pr("passing", "open", { isDraft: true }))).toBe("passing");
    expect(checksOf(pr("failing", "open", { isDraft: true }), pr("passing"))).toBe("failing");
    // One unknown keeps the rest from reading as passing.
    expect(checksOf(pr("passing"), pr(null))).toBeNull();
    expect(checksOf(pr("passing"), pr(undefined))).toBeNull();
    expect(checksOf(pr("passing"), pr(null, "unsynced"))).toBeNull();
    // Finished and dismissed pull requests say nothing about the open ones.
    expect(
      checksOf(
        pr("passing"),
        pr("failing", "merged"),
        pr("pending", "closed"),
        pr("failing", "open", { source: "stack-dismissed" }),
      ),
    ).toBe("passing");
    expect(checksOf(pr("passing", "merged"))).toBeNull();
    expect(checksOf()).toBeNull();
  });

  it("ranks pinned threads in the app's own pin order, across machines", () => {
    const threads = read([
      shell("loose"),
      shell("keyless-old", { pinnedAt: NOW, createdAt: BEFORE }),
      shell("second", { pinnedAt: BEFORE, pinOrderKey: "b" }),
      shell("keyless-new", { pinnedAt: BEFORE, createdAt: AFTER }),
      // The same id on another machine is another thread.
      shell("second", {
        environmentId: EnvironmentId.make("server"),
        pinnedAt: AFTER,
        pinOrderKey: "a",
      }),
      shell("unpinned-key", { pinOrderKey: "0" }),
    ]);
    expect(threads.map(({ key, pinRank }) => [key, pinRank])).toEqual([
      ["laptop:loose", null],
      ["laptop:keyless-old", 3],
      ["laptop:second", 1],
      ["laptop:keyless-new", 2],
      ["server:second", 0],
      ["laptop:unpinned-key", null],
    ]);
  });

  it("says why a thread waits, from its state and not its text", () => {
    const failed = (lastErrorClass: string | null) => ({
      latestRun: run("failed"),
      runtime: { status: "failed", lastErrorClass } as EnvironmentThreadShell["runtime"],
    });
    const action = {
      hasPendingUserInput: true,
      pendingBackgroundTasks: [{ needsUserAction: true }],
    } as unknown as Partial<EnvironmentThreadShell>;
    const misleading = {
      source: { lastError: "Usage limit reached" } as EnvironmentThreadShell["source"],
    };
    const cases: ReadonlyArray<
      readonly [Partial<EnvironmentThreadShell>, string | null, string | null]
    > = [
      [{ hasPendingApprovals: true }, "approval", "Wants your approval"],
      [{ hasPendingUserInput: true }, "question", "Asked you a question"],
      [action, "action", "Needs you to do something"],
      [{ pendingGuestMessageCount: 1 }, "request", "Sent you a request"],
      [failed("usage_limit"), "limit", "Usage limit reached"],
      [{ ...failed(null), ...misleading }, "error", "Usage limit reached"],
      // A request outranks the limit under it.
      [{ ...failed("usage_limit"), hasPendingApprovals: true }, "approval", "Wants your approval"],
      [{ hasPendingApprovals: true, settledOverride: "settled" }, null, null],
      [
        { ...failed("usage_limit"), snoozedAt: NOW, snoozedUntil: "2026-04-10T14:00:00.000Z" },
        null,
        null,
      ],
      [{}, null, null],
    ];
    const threads = read(cases.map(([patch], index) => shell(`t${index}`, patch)));
    expect(threads.map(({ attentionReason, note }) => [attentionReason, note])).toEqual(
      cases.map(([, reason, note]) => [reason, note]),
    );
  });

  it("keys threads by their visible github.com pull requests only", () => {
    const pr = (patch: Partial<ThreadPullRequestLink>) =>
      ({
        host: "github.com",
        repository: "Acme/App",
        number: 7,
        url: "https://github.com/Acme/App/pull/7",
        source: "manual",
        linkedAt: BEFORE,
        snapshot: null,
        stack: null,
        ...patch,
      }) as ThreadPullRequestLink;
    const [thread, none] = read([
      shell("a", {
        pullRequests: [
          pr({}),
          pr({ repository: "acme/app" }),
          pr({ host: "GitHub.com", repository: "acme/site.io", number: 8 }),
          pr({ host: "gitlab.com", number: 9 }),
          pr({ host: "github.example.com", number: 10 }),
          pr({ source: "stack-dismissed", number: 11 }),
          pr({ repository: "acme/sub/app", number: 12 }),
        ],
      }),
      shell("b"),
    ]);
    expect(thread?.githubPrKeys).toEqual(["acme/app#7", "acme/site.io#8"]);
    expect(thread?.pullRequests).toBe(6);
    expect(none?.githubPrKeys).toEqual([]);
  });

  it("keys threads by their github.com issue links, from identity fields alone", () => {
    const issue = (patch: Partial<ThreadIssueLink>) =>
      ({
        tracker: "github",
        host: "github.com",
        scope: "Acme/App",
        key: "7",
        projectId: ProjectId.make("project"),
        url: "https://github.com/evil/url/issues/99",
        source: "manual",
        linkedAt: BEFORE,
        displayKey: "evil/display#98",
        title: "evil/title#97",
        ...patch,
      }) as ThreadIssueLink;
    const keysOf = (...issues: ReadonlyArray<ThreadIssueLink>) =>
      read([shell("a", { issues })])[0]?.githubIssueKeys;

    expect(
      keysOf(
        issue({}),
        issue({ scope: "acme/app" }),
        issue({ host: "GitHub.com", scope: "acme/site.io", key: "8" }),
        issue({ key: String(Number.MAX_SAFE_INTEGER) }),
      ),
    ).toEqual(["acme/app#7", "acme/site.io#8", `acme/app#${Number.MAX_SAFE_INTEGER}`]);
    expect(keysOf(issue({ scope: `${"a".repeat(100)}/app` }))).toHaveLength(1);

    for (const patch of [
      { tracker: "gitlab" },
      { tracker: "linear" },
      { host: "gitlab.com" },
      { host: "github.example.com" },
      { host: "github.com.evil.test" },
      ...[
        "acme",
        "acme/",
        "/app",
        "acme/sub/app",
        "acme/my app",
        "acme/app\n",
        "../app",
        "acme/..",
        "./app",
        `acme/${"a".repeat(101)}`,
      ].map((scope) => ({ scope })),
      ...["0", "-7", "7.5", "7.0", "007", " 7", "7 ", "+7", "7e1", "0x7", "ENG-7", "", "٧"].map(
        (key) => ({ key }),
      ),
      { key: "9007199254740992" },
    ] as ReadonlyArray<Partial<ThreadIssueLink>>) {
      expect(keysOf(issue(patch)), JSON.stringify(patch)).toEqual([]);
    }
  });

  it("reads no issues from an older server", () => {
    expect(read([shell("a")])[0]?.githubIssueKeys).toEqual([]);
    expect(read([shell("a", { issues: [] })])[0]?.githubIssueKeys).toEqual([]);
  });
});

describe("combMachines", () => {
  it("lists the whole catalog, with a server for a machine of unknown kind", () => {
    const machines = combMachines({
      environmentLabels: new Map([
        ["vps", "VPS"],
        ["home", "Laptop"],
        ["cloud", "Cloud"],
      ]),
      kinds: new Map([
        ["home", "laptop"],
        ["cloud", "cloud"],
        ["not-in-catalog", "linux"],
      ]),
      localEnvironmentId: "home",
    });
    expect([...machines]).toEqual([
      ["vps", { key: "vps", label: "VPS", kind: "server", isLocal: false, colorSlot: 2 }],
      ["home", { key: "home", label: "Laptop", kind: "laptop", isLocal: true, colorSlot: 0 }],
      ["cloud", { key: "cloud", label: "Cloud", kind: "cloud", isLocal: false, colorSlot: 1 }],
    ]);
  });

  it("shares slots in order past five remote machines", () => {
    const ids = ["r7", "r3", "r1", "r6", "home", "r2", "r5", "r4"];
    const wanted = { home: 0, r1: 1, r2: 2, r3: 3, r4: 4, r5: 5, r6: 1, r7: 2 };
    expect(Object.fromEntries(assignMachineColorSlots(ids, "home"))).toEqual(wanted);
    expect(Object.fromEntries(assignMachineColorSlots(ids.toReversed(), "home"))).toEqual(wanted);
  });
});

describe("combAccounts", () => {
  it("lists every account that can take work, leaving out disabled and broken ones", () => {
    const entry = (instanceId: string, patch: Partial<ProviderInstanceEntry> = {}) =>
      [
        instanceId,
        {
          instanceId: ProviderInstanceId.make(instanceId),
          displayName: instanceId,
          driverKind: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          isAvailable: true,
          status: "ready",
          models: [],
          snapshot: {},
          ...patch,
        } as unknown as ProviderInstanceEntry,
      ] as const;
    const accounts = combAccounts(
      new Map([
        [
          "laptop",
          new Map([
            entry("work"),
            entry("off", { enabled: false }),
            entry("gone", { isAvailable: false }),
            entry("signed-out", { status: "error" }),
          ]),
        ],
      ]),
      new Map([["laptop", "Laptop"]]),
    );
    expect(accounts).toEqual([
      {
        key: "laptop:work",
        instanceId: "work",
        label: "work",
        provider: { key: "codex", label: "Codex" },
        environment: { key: "laptop", label: "Laptop" },
      },
    ]);
  });
});

describe("facetProvider", () => {
  const entries = (...list: ReadonlyArray<[id: string, kind: string]>) =>
    new Map(
      list.map(([id, kind]) => [
        id,
        { instanceId: id, driverKind: kind } as unknown as ProviderInstanceEntry,
      ]),
    );
  const providers = new Map([
    ["laptop", entries(["codex", "codex"], ["groq", "openaiCompatible"])],
    ["laptop:2", entries(["codex", "claudeAgent"])],
  ]);

  it.each([
    ["account", "laptop:codex", "codex"],
    ["account", "laptop:2:codex", "claudeAgent"],
    ["account", "laptop:groq", "openaiCompatible"],
    ["account", "laptop:gone", undefined],
    ["provider", "claudeAgent", "claudeAgent"],
    // Each custom endpoint has its own look, so the kind has none.
    ["provider", "openaiCompatible", undefined],
    ["project", "laptop:codex", undefined],
  ])("reads the provider of %s %s", (dimension, key, kind) => {
    expect(facetProvider(providers, dimension, key)?.driverKind).toBe(kind);
  });
});

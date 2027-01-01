import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import type { FleetServerConfig } from "../fleetProviders";
import { resolveNewThreadTarget, type ComposeTriggerSource } from "../newThreadTarget";
import type { CombAccount, CombThread } from "../types";
import type { AccountCapacity } from "./accountCapacity";
import { computeProjectPeerRecommendation } from "./fleetMapPeer";

const PROJECT = "laptop:app";
const LABELS: Readonly<Record<string, string>> = {
  codex: "Codex",
  claudeAgent: "Claude",
  cursor: "Cursor",
};

const project = (env: string, id: string, archivedAt: string | null = null) =>
  ({
    environmentId: EnvironmentId.make(env),
    id: ProjectId.make(id),
    title: id,
    archivedAt,
  }) as unknown as EnvironmentProject;

const PROJECTS = [
  project("laptop", "app"),
  project("laptop", "old", "2026-01-01T00:00:00.000Z"),
  project("server", "app"),
];
const projectsByKey = new Map(PROJECTS.map((each) => [`${each.environmentId}:${each.id}`, each]));

function account(driver: string, instanceId = driver, env = "laptop"): CombAccount {
  return {
    key: `${env}:${instanceId}`,
    label: `${instanceId} on ${env}`,
    provider: { key: driver, label: LABELS[driver]! },
    environment: { key: env, label: env },
    instanceId,
  };
}

let nextId = 0;
function thread(on: CombAccount, patch: Partial<CombThread> = {}): CombThread {
  nextId += 1;
  const id = `t${nextId}`;
  const key = `laptop:${id}`;
  return {
    key,
    ref: { environmentId: EnvironmentId.make("laptop"), threadId: ThreadId.make(id) },
    title: id,
    state: "working",
    unread: false,
    project: { key: PROJECT, label: "app" },
    repo: null,
    environment: on.environment,
    provider: on.provider,
    account: { key: on.key, label: on.label },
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
    activityAt: 0,
    askedAt: 0,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

function entry(
  driver: string,
  slugs: ReadonlyArray<string>,
  patch: Partial<ProviderInstanceEntry> = {},
): ProviderInstanceEntry {
  const instanceId = ProviderInstanceId.make(driver);
  const driverKind = ProviderDriverKind.make(driver);
  const models = slugs.map((slug) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities: { optionDescriptors: [] },
  }));
  const shared = { instanceId, displayName: driver, enabled: true, installed: true, models };
  return {
    ...shared,
    driverKind,
    status: "ready",
    isDefault: true,
    isAvailable: true,
    snapshot: {
      ...shared,
      driver: driverKind,
      status: "ready",
      availability: "available",
      checkedAt: "2026-12-29T00:00:00.000Z",
    } as unknown as ProviderInstanceEntry["snapshot"],
    ...patch,
  };
}

const capacity = (remainingPct: number | null): AccountCapacity => ({
  label: "",
  resetsIn: null,
  tone: "normal",
  remainingPct,
  detail: "",
});

const CODEX = account("codex");
const CLAUDE = account("claudeAgent");
const CURSOR = account("cursor");

function recommend({
  projectKey = PROJECT,
  threads = [thread(CODEX)],
  accounts = [CODEX, CLAUDE, CURSOR],
  left = {},
  entries,
  serverConfig = null,
  unifiedSettings = DEFAULT_UNIFIED_SETTINGS,
}: {
  readonly projectKey?: string;
  readonly threads?: ReadonlyArray<CombThread>;
  readonly accounts?: ReadonlyArray<CombAccount>;
  /** What each account has left, by key. Without one its capacity is unknown. */
  readonly left?: Readonly<Record<string, number | null>>;
  readonly entries?: ReadonlyArray<ProviderInstanceEntry>;
  readonly serverConfig?: FleetServerConfig | null;
  readonly unifiedSettings?: UnifiedSettings;
} = {}) {
  return computeProjectPeerRecommendation({
    projectKey,
    data: {
      threads,
      projectsByKey,
      availableAccounts: accounts,
      providers:
        entries === undefined
          ? new Map()
          : new Map([["laptop", new Map(entries.map((each) => [each.instanceId, each]))]]),
      now: 0,
    },
    capacityOf: ({ key }) => (key in left ? capacity(left[key]!) : null),
    config: { serverConfig, unifiedSettings },
  });
}

const winnerOf = (input: Parameters<typeof recommend>[0]) =>
  recommend(input)?.candidate?.account.key ?? null;

describe("computeProjectPeerRecommendation", () => {
  it("has nothing for a project that is missing or archived", () => {
    expect(recommend({ projectKey: "laptop:gone" })).toBeNull();
    expect(recommend({ projectKey: "laptop:old" })).toBeNull();
  });

  it("counts the live threads of this project only, most first and then by label", () => {
    const gpt = { key: "gpt", label: "GPT" };
    const result = recommend({
      threads: [
        thread(CODEX, { model: gpt }),
        thread(CLAUDE, { state: "needsYou" }),
        thread(CLAUDE, { state: "failed", model: gpt }),
        thread(CURSOR, { state: "unread", unread: true }),
        // Held in place after it was read, so it shows as quiet.
        thread(CURSOR, { state: "unread", unread: false }),
        thread(CURSOR, { state: "quiet" }),
        thread(CURSOR, { state: "snoozed" }),
        thread(CURSOR, { state: "settled" }),
        thread(CURSOR, { project: { key: "server:app", label: "app" } }),
      ],
    });
    expect(result).toMatchObject({
      activeTotal: 4,
      providerMix: [
        { label: "Claude", count: 2 },
        { label: "Codex", count: 1 },
        { label: "Cursor", count: 1 },
      ],
      modelMix: [
        { label: "GPT", count: 2 },
        { label: "Model A", count: 2 },
      ],
    });
  });

  it("picks the dominant provider by count, latest activity, then key", () => {
    // With as much left on both, the account of the provider that is not dominant wins.
    const left = { [CODEX.key]: 50, [CLAUDE.key]: 50 };
    const peer = (...threads: CombThread[]) => winnerOf({ threads, left });
    expect(peer(thread(CODEX), thread(CODEX), thread(CLAUDE, { activityAt: 9 }))).toBe(CLAUDE.key);
    expect(peer(thread(CODEX, { activityAt: 5 }), thread(CLAUDE, { activityAt: 4 }))).toBe(
      CLAUDE.key,
    );
    expect(peer(thread(CODEX), thread(CLAUDE))).toBe(CODEX.key);
    // A quiet thread says nothing while another is live.
    expect(peer(thread(CODEX), thread(CLAUDE, { state: "quiet", activityAt: 9 }))).toBe(CLAUDE.key);
  });

  it("falls back to the latest unsettled thread, however many another provider has", () => {
    const threads = [
      thread(CODEX, { state: "quiet", activityAt: 1 }),
      thread(CODEX, { state: "quiet", activityAt: 2 }),
      thread(CLAUDE, { state: "snoozed", activityAt: 3 }),
      thread(CURSOR, { state: "settled", activityAt: 4 }),
    ];
    expect(recommend({ threads, left: { [CODEX.key]: 50, [CLAUDE.key]: 90 } })).toMatchObject({
      activeTotal: 0,
      providerMix: [],
      modelMix: [],
      candidate: { account: CODEX },
    });
  });

  it("recommends no one where nothing runs that a peer could differ from", () => {
    for (const threads of [[], [thread(CODEX, { state: "settled" })]]) {
      expect(recommend({ threads, left: { [CLAUDE.key]: 90 } })).toMatchObject({
        candidate: null,
      });
    }
  });

  it("skips other accounts of the same provider, and accounts on another machine", () => {
    const sameDriver = account("codex", "codex_work");
    const elsewhere = account("claudeAgent", "claudeAgent", "server");
    const left = { [sameDriver.key]: 100, [elsewhere.key]: 100, [CLAUDE.key]: 5 };
    expect(winnerOf({ accounts: [sameDriver, elsewhere], left })).toBeNull();
    expect(winnerOf({ accounts: [sameDriver, elsewhere, CLAUDE], left })).toBe(CLAUDE.key);
  });

  it("needs a known capacity above zero", () => {
    expect(winnerOf({})).toBeNull();
    for (const remaining of [null, 0, Number.NaN]) {
      expect(winnerOf({ left: { [CLAUDE.key]: remaining } })).toBeNull();
    }
    expect(winnerOf({ left: { [CLAUDE.key]: 1 } })).toBe(CLAUDE.key);
  });

  it("needs a ready provider with a model Comb can start", () => {
    const left = { [CLAUDE.key]: 90, [CURSOR.key]: 10 };
    const cursor = entry("cursor", ["composer-2.5"]);
    const withClaude = (claude?: ProviderInstanceEntry) =>
      winnerOf({ left, entries: claude ? [claude, cursor] : [cursor] });
    expect(withClaude(entry("claudeAgent", ["sonnet"]))).toBe(CLAUDE.key);
    expect(withClaude()).toBe(CURSOR.key);
    expect(withClaude(entry("claudeAgent", []))).toBe(CURSOR.key);
    expect(withClaude(entry("claudeAgent", ["sonnet"], { enabled: false }))).toBe(CURSOR.key);
    expect(withClaude(entry("claudeAgent", ["sonnet"], { isAvailable: false }))).toBe(CURSOR.key);
    // The launch blocks Cursor's pooled model.
    expect(winnerOf({ left, entries: [entry("cursor", ["auto"])] })).toBeNull();
  });

  it("falls back when settings hide every eligible model or disable the account for this project", () => {
    const left = { [CLAUDE.key]: 90, [CURSOR.key]: 40 };
    const claude = entry("claudeAgent", ["sonnet"]);
    const cursor = entry("cursor", ["composer-2.5"]);
    const claudeId = ProviderInstanceId.make("claudeAgent");
    const cursorId = ProviderInstanceId.make("cursor");
    expect(
      winnerOf({
        left,
        entries: [claude, cursor],
        unifiedSettings: {
          ...DEFAULT_UNIFIED_SETTINGS,
          providerModelPreferences: {
            [claudeId]: { hiddenModels: ["sonnet"], modelOrder: [] },
          },
        },
      }),
    ).toBe(CURSOR.key);
    expect(
      winnerOf({
        left,
        entries: [claude, cursor],
        serverConfig: {
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: {
              ...DEFAULT_SERVER_SETTINGS.providerInstances,
              [cursorId]: { driver: ProviderDriverKind.make("cursor"), enabled: true },
            },
            projectSettingsOverrides: {
              [ProjectId.make("app")]: {
                providerInstances: { [claudeId]: { enabled: false } },
              },
            },
          },
        },
      }),
    ).toBe(CURSOR.key);
  });

  it("ranks by what is left, then fewest live threads anywhere, then key", () => {
    const work = account("claudeAgent", "claudeAgent_work");
    const accounts = [CODEX, work, CURSOR, CLAUDE];
    const even = { [work.key]: 40, [CURSOR.key]: 40, [CLAUDE.key]: 40 };
    expect(winnerOf({ accounts, left: { ...even, [CURSOR.key]: 41 } })).toBe(CURSOR.key);
    expect(winnerOf({ accounts, left: even })).toBe(CLAUDE.key);
    const other = { key: "laptop:other", label: "other" };
    const threads = [
      thread(CODEX),
      thread(CLAUDE, { project: other }),
      thread(work, { project: other, state: "quiet" }),
      thread(CURSOR, { project: other }),
    ];
    expect(recommend({ accounts, threads, left: even })?.candidate).toEqual({
      account: work,
      remainingPct: 40,
      activeCount: 0,
    });
  });
});

describe("a peer's new thread target", () => {
  const server = account("codex", "codex", "server");
  const resolve = (source: ComposeTriggerSource) =>
    resolveNewThreadTarget({
      source,
      cut: { filters: [{ dimension: "account", keys: [server.key] }] },
      defaultProjectRef: null,
      data: {
        threads: [],
        projects: PROJECTS,
        projectsByKey,
        providers: new Map(),
        availableAccounts: [CODEX, CLAUDE, server],
      },
    });
  const source = {
    kind: "explicit-project",
    projectKey: PROJECT,
    manualEnvironment: true,
  } as const;

  it("uses the pinned account over the account the queue is filtered to", () => {
    expect(resolve(source).kind).toBe("unavailable");
    expect(resolve({ ...source, accountKey: CLAUDE.key })).toMatchObject({
      kind: "direct",
      projectRef: { environmentId: "laptop", projectId: "app" },
      account: CLAUDE,
      manualEnvironment: true,
    });
  });

  it("refuses a pinned account on another machine", () => {
    expect(resolve({ ...source, accountKey: server.key })).toMatchObject({
      kind: "unavailable",
      reason: "codex on server is not in the environment with app",
    });
  });
});

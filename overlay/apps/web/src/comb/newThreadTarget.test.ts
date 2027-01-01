import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../providerInstances";
import {
  accountProjectTarget,
  resolveAccountModelSelection,
  resolveNewThreadTarget,
  type ComposeTriggerSource,
  type ResolveNewThreadTargetInput,
} from "./newThreadTarget";
import type { OutlineRow } from "./outline/rows";
import {
  PINNED_GROUP_KEY,
  type CombAccount,
  type CombDimension,
  type CombFilter,
  type CombGroup,
  type CombThread,
} from "./types";

const project = (env: string, id: string, patch: Partial<EnvironmentProject> = {}) =>
  ({
    environmentId: EnvironmentId.make(env),
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/repos/${id}`,
    archivedAt: null,
    ...patch,
  }) as unknown as EnvironmentProject;

const ref = (env: string, id: string) => ({
  environmentId: EnvironmentId.make(env),
  projectId: ProjectId.make(id),
});

function thread(env: string, projectId: string, patch: Partial<CombThread> = {}): CombThread {
  const key = patch.key ?? `${env}:thread-${projectId}`;
  return {
    key,
    ref: { environmentId: EnvironmentId.make(env), threadId: ThreadId.make(key) },
    title: key,
    state: "quiet",
    project: { key: `${env}:${projectId}`, label: projectId },
    repo: null,
    environment: { key: env, label: env },
    provider: { key: "codex", label: "Codex" },
    account: { key: `${env}:codex`, label: "Codex" },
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
    activityAt: 0,
    askedAt: 0,
    workingSince: null,
    snoozedUntil: null,
    limitResetAt: null,
    note: null,
    ...patch,
  };
}

const group = (
  dimension: CombDimension,
  key: string,
  threads: ReadonlyArray<CombThread>,
  label = key,
) => ({ key, label, dimension, threads, sample: threads[0]! }) as CombGroup;

const groupRow = (each: CombGroup): OutlineRow => ({
  kind: "group",
  key: each.key,
  level: 1,
  position: 1,
  siblings: 1,
  framePosition: null,
  group: each,
  open: true,
});
const threadRow = (each: CombThread): OutlineRow => ({
  kind: "thread",
  key: each.key,
  level: 1,
  position: 1,
  siblings: 1,
  framePosition: null,
  thread: each,
  parent: null,
});

const account = (env: string, instanceId = "codex"): CombAccount => ({
  key: `${env}:${instanceId}`,
  label: `Codex ${env}`,
  provider: { key: "codex", label: "Codex" },
  environment: { key: env, label: env },
  instanceId,
});

const model = (slug: string, patch: Partial<ServerProviderModel> = {}): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: { optionDescriptors: [] },
  ...patch,
});

function entry(
  instance: string,
  models: ReadonlyArray<ServerProviderModel>,
  patch: Partial<ProviderInstanceEntry> = {},
): ProviderInstanceEntry {
  const instanceId = ProviderInstanceId.make(instance);
  const driverKind = ProviderDriverKind.make(instance.split("_")[0]!);
  const shared = { instanceId, displayName: instance, enabled: true, installed: true, models };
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

const providersOn = (env: string, entries: ReadonlyArray<ProviderInstanceEntry>) =>
  new Map([[env, new Map(entries.map((each) => [each.instanceId as string, each]))]]);

// "app" is on both machines. The server has only that one, and "old" is archived.
const PROJECTS = [
  project("laptop", "zeta"),
  project("laptop", "app"),
  project("laptop", "empty"),
  project("laptop", "old", { archivedAt: "2026-01-01T00:00:00.000Z" }),
  project("server", "app"),
];

const contextual = (
  patch: Partial<Extract<ComposeTriggerSource, { kind: "contextual" }>> = {},
): ComposeTriggerSource => ({
  kind: "contextual",
  outlineOwnsFocus: false,
  cursorRow: null,
  openThread: null,
  ...patch,
});

function resolve(
  source: ComposeTriggerSource,
  {
    filters = [],
    projects = PROJECTS,
    data = {},
    ...rest
  }: {
    filters?: ReadonlyArray<CombFilter>;
    projects?: ReadonlyArray<EnvironmentProject>;
    data?: Partial<ResolveNewThreadTargetInput["data"]>;
    defaultProjectRef?: ResolveNewThreadTargetInput["defaultProjectRef"];
    openThread?: CombThread | null;
  } = {},
) {
  return resolveNewThreadTarget({
    source,
    cut: { filters },
    defaultProjectRef: null,
    data: {
      threads: [],
      projects,
      projectsByKey: new Map(projects.map((each) => [`${each.environmentId}:${each.id}`, each])),
      providers: new Map(),
      availableAccounts: [account("laptop"), account("server"), account("tablet")],
      ...data,
    },
    ...rest,
  });
}

const only = (dimension: CombDimension, ...keys: string[]): CombFilter => ({ dimension, keys });

describe("resolveNewThreadTarget", () => {
  const onApp = threadRow(thread("laptop", "app"));
  const openThread = thread("laptop", "empty");
  const filters = [only("project", "laptop:zeta")];
  const defaultProjectRef = ref("server", "app");

  it("takes a contextual project from the cursor, filter, open thread, then default", () => {
    const cursor = { cursorRow: onApp, outlineOwnsFocus: true, openThread };
    const at = (source: ComposeTriggerSource, options: Parameters<typeof resolve>[1]) => {
      const target = resolve(source, options);
      return target.kind === "direct" ? target.projectRef : target.kind;
    };
    const all = { filters, defaultProjectRef };
    expect(at(contextual(cursor), all)).toEqual(ref("laptop", "app"));
    expect(
      at(
        contextual({
          ...cursor,
          cursorRow: groupRow(group("project", "laptop:app", [thread("laptop", "app")])),
        }),
        all,
      ),
    ).toEqual(ref("laptop", "app"));
    // A stale cursor never outranks what is on screen.
    expect(at(contextual({ ...cursor, outlineOwnsFocus: false }), all)).toEqual(
      ref("laptop", "zeta"),
    );
    expect(at(contextual({ ...cursor, outlineOwnsFocus: false }), { defaultProjectRef })).toEqual(
      ref("laptop", "empty"),
    );
    const several = [only("project", "laptop:zeta", "laptop:app")];
    expect(at(contextual({ openThread }), { filters: several, defaultProjectRef })).toEqual(
      ref("laptop", "empty"),
    );
    expect(at(contextual(), { defaultProjectRef })).toEqual(ref("server", "app"));
    expect(resolve(contextual())).toEqual({ kind: "palette", tooltip: "New thread… (N)" });
  });

  it.each(["state", "project", "account"] as const)(
    "looks past the Pinned heading by %s, but takes a pinned thread's own project",
    (dimension) => {
      const pin = thread("laptop", "app", { pinned: true });
      const heading = groupRow(group(dimension, PINNED_GROUP_KEY, [pin], "Pinned"));
      const at = { outlineOwnsFocus: true, openThread };
      const onHeading = contextual({ ...at, cursorRow: heading });
      const noThread = contextual({ outlineOwnsFocus: true, cursorRow: heading });
      expect(resolve(onHeading, { filters })).toMatchObject({ projectRef: ref("laptop", "zeta") });
      expect(resolve(onHeading, { defaultProjectRef })).toMatchObject({
        projectRef: ref("laptop", "empty"),
      });
      expect(resolve(noThread, { defaultProjectRef })).toMatchObject({
        projectRef: defaultProjectRef,
      });
      expect(resolve(noThread).kind).toBe("palette");
      expect(resolve(contextual({ ...at, cursorRow: threadRow(pin) }), { filters })).toMatchObject({
        projectRef: ref("laptop", "app"),
      });
    },
  );

  it("opens the named project on its own machine, whatever the context says", () => {
    for (const env of ["laptop", "server"]) {
      const source = { kind: "explicit-project", projectKey: `${env}:app` } as const;
      expect(resolve(source, { filters, openThread, defaultProjectRef })).toEqual({
        kind: "direct",
        projectRef: ref(env, "app"),
        projectLabel: "app",
        manualEnvironment: false,
        tooltip: "New thread in app (N)",
      });
      expect(resolve({ ...source, manualEnvironment: true })).toMatchObject({
        manualEnvironment: true,
      });
    }
    expect(
      resolve({ kind: "explicit-thread", thread: thread("server", "app") }, { filters }),
    ).toMatchObject({ kind: "direct", projectRef: ref("server", "app") });
  });

  it("skips an archived project in context, and refuses one that was named", () => {
    expect(
      resolve(contextual({ openThread: thread("laptop", "old") }), { defaultProjectRef }),
    ).toMatchObject({ projectRef: defaultProjectRef });
    expect(
      resolve({ kind: "explicit-project", projectKey: "laptop:old" }, { defaultProjectRef }).kind,
    ).toBe("unavailable");
  });

  it("opens a named group in one of its projects, and never the threads in no group", () => {
    const facet = { key: "laptop:g1", label: "Launch" };
    const members = [
      thread("laptop", "old", { group: facet }),
      thread("laptop", "app", { group: facet }),
      thread("laptop", "zeta", { group: facet }),
    ];
    const source = {
      kind: "explicit-group",
      group: group("group", facet.key, members, "Launch · laptop"),
    } as const;
    expect(resolve(source)).toMatchObject({
      projectRef: ref("laptop", "app"),
      group: { id: "g1", name: "Launch" },
      tooltip: "New thread in Launch (app)",
    });
    expect(resolve(source, { filters })).toMatchObject({ projectRef: ref("laptop", "zeta") });
    const none = group("group", "~none", [thread("laptop", "app")]);
    expect(resolve({ kind: "explicit-group", group: none }).kind).toBe("unavailable");
  });

  it("opens a family's project only when every member shares it", () => {
    const root = thread("laptop", "app", { key: "root" });
    const family = group("agent", "root", [root]);
    const source = { kind: "explicit-family", group: family } as const;
    expect(resolve(source)).toMatchObject({ tooltip: "New thread in app (N)" });
    // The filters hide this one from the group.
    const elsewhere = thread("laptop", "zeta", { key: "child", rootKey: "root" });
    expect(resolve(source, { data: { threads: [root, elsewhere] } }).kind).toBe("unavailable");
    expect(resolve({ kind: "explicit-family", group: group("agent", "~none", [root]) }).kind).toBe(
      "unavailable",
    );
  });

  describe("for an account", () => {
    const onServer = { kind: "explicit-account", accountKey: "server:codex" } as const;
    const onLaptop = { kind: "explicit-account", accountKey: "laptop:codex" } as const;

    it("goes straight to the only project on its machine", () => {
      const direct = {
        kind: "direct",
        projectRef: ref("server", "app"),
        account: account("server"),
        manualEnvironment: true,
        tooltip: "New thread in app · Codex server (N)",
      };
      expect(resolve(onServer, { openThread, filters })).toMatchObject(direct);
      const header = groupRow(group("account", "server:codex", [thread("server", "app")]));
      expect(resolve(contextual({ cursorRow: header, outlineOwnsFocus: true }))).toMatchObject(
        direct,
      );
      expect(resolve(contextual({ cursorRow: header })).kind).toBe("palette");
      expect(
        resolve(contextual({ openThread }), { filters: [only("account", "server:codex")] }),
      ).toMatchObject(direct);
    });

    it("asks when there are several, with the current and default projects first", () => {
      const titles = (target: ReturnType<typeof resolve>) =>
        target.kind === "pick-project-for-account"
          ? target.projects.map((each) => each.title)
          : target.kind;
      const target = resolve(onLaptop);
      expect(target).toMatchObject({ tooltip: "New thread using Codex laptop…" });
      expect(titles(target)).toEqual(["app", "empty", "zeta"]);
      expect(
        titles(
          resolve(onLaptop, {
            openThread: thread("laptop", "zeta"),
            defaultProjectRef: ref("laptop", "empty"),
          }),
        ),
      ).toEqual(["zeta", "empty", "app"]);
      // The header's own threads say nothing about where the next one goes.
      const header = groupRow(group("account", "laptop:codex", [thread("laptop", "zeta")]));
      expect(titles(resolve(contextual({ cursorRow: header, outlineOwnsFocus: true })))).toEqual([
        "app",
        "empty",
        "zeta",
      ]);
    });

    it("follows one filtered project on its machine, and ignores one on another", () => {
      expect(resolve(onLaptop, { filters })).toEqual(
        accountProjectTarget(account("laptop"), PROJECTS[0]!),
      );
      expect(resolve(onLaptop, { filters: [only("project", "server:app")] }).kind).toBe(
        "pick-project-for-account",
      );
    });

    it("takes the project under the cursor while the list is filtered to the account", () => {
      const source = contextual({ cursorRow: onApp, outlineOwnsFocus: true, openThread });
      expect(resolve(source, { filters: [only("account", "laptop:codex")] })).toEqual(
        accountProjectTarget(account("laptop"), PROJECTS[1]!),
      );
    });

    it("never drops the account or leaves its machine", () => {
      expect(
        resolve({ kind: "explicit-account", accountKey: "tablet:codex" }, { defaultProjectRef }),
      ).toMatchObject({ kind: "unavailable", reason: "No projects in this environment" });
      expect(
        resolve(
          { kind: "explicit-project", projectKey: "laptop:app" },
          { filters: [only("account", "server:codex")] },
        ).kind,
      ).toBe("unavailable");
    });

    it("builds an account that is not listed only while its provider is ready", () => {
      const at = (patch: Partial<ProviderInstanceEntry>) =>
        resolve(onServer, {
          data: {
            availableAccounts: [],
            providers: providersOn("server", [entry("codex", [model("a")], patch)]),
          },
        });
      expect(at({})).toMatchObject({ kind: "direct", account: { instanceId: "codex" } });
      expect(at({ enabled: false }).kind).toBe("unavailable");
      expect(resolve(onServer, { data: { availableAccounts: [] } }).kind).toBe("unavailable");
    });
  });
});

describe("resolveAccountModelSelection", () => {
  const select = (instanceId: string, entries: ReadonlyArray<ProviderInstanceEntry>) =>
    resolveAccountModelSelection(account("laptop", instanceId), ProjectId.make("app"), {
      providers: providersOn("laptop", entries),
      now: 0,
    });
  const codex = entry("codex", [model("gpt-a"), model("gpt-b", { isDefault: true })]);

  it("starts with the account's default model, or an allowed one when Cursor's is not", () => {
    expect(select("codex", [codex])).toEqual({
      selection: { instanceId: "codex", model: "gpt-b" },
    });
    const cursor = entry("cursor", [model("auto", { isDefault: true }), model("composer-2.5")]);
    expect(select("cursor", [codex, cursor])).toEqual({
      selection: { instanceId: "cursor", model: "composer-2.5" },
    });
  });

  it("fails instead of using another provider", () => {
    expect(select("cursor", [codex, entry("cursor", [model("auto")])])).toHaveProperty("error");
    expect(select("cursor", [codex])).toHaveProperty("error");
    expect(
      select("codex_work", [codex, entry("codex_work", [model("gpt-a")], { enabled: false })]),
    ).toHaveProperty("error");
  });
});

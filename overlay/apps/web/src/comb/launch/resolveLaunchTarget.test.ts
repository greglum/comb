import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import type { CombData } from "../host";
import {
  resolveLaunchTarget,
  type LaunchChoice,
  type LaunchServerConfig,
  type LaunchWorkspace,
  type ResolveLaunchTargetInput,
} from "./resolveLaunchTarget";
import { resolveGitRepoStatus } from "./useLaunchWorkspace";

const ENV = EnvironmentId.make("env-1");
const APP = ProjectId.make("app");
const CODEX = ProviderInstanceId.make("codex");
const CURSOR = ProviderInstanceId.make("cursor");
const REF = { environmentId: ENV, projectId: APP };

const project = (id: string, patch: Partial<EnvironmentProject> = {}) =>
  ({
    environmentId: ENV,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/repos/${id}`,
    archivedAt: null,
    ...patch,
  }) as EnvironmentProject;

const provider = (
  driver: string,
  slugs: ReadonlyArray<string>,
  patch: Partial<ServerProvider> = {},
) =>
  ({
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-30T00:00:00.000Z",
    models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    slashCommands: [],
    skills: [],
    showInteractionModeToggle: true,
    ...patch,
  }) as ServerProvider;

const PROVIDERS = [provider("codex", ["gpt-x"]), provider("cursor", ["grok-4.7", "gpt-pooled"])];

function resolve(
  input: {
    readonly choice?: LaunchChoice;
    readonly settings?: Partial<ServerSettings>;
    readonly providers?: ReadonlyArray<ServerProvider>;
    readonly config?: Partial<LaunchServerConfig>;
    readonly workspace?: Partial<LaunchWorkspace>;
    readonly projects?: ReadonlyArray<EnvironmentProject>;
  } & Partial<Pick<ResolveLaunchTargetInput, "filters" | "defaultProjectRef">> = {},
) {
  const providers = input.providers ?? PROVIDERS;
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    defaultThreadEnvMode: "local",
    defaultModelSelection: { instanceId: CODEX, model: "gpt-x" },
    // Cursor is off until a machine turns it on.
    providerInstances: { [CURSOR]: { driver: ProviderDriverKind.make("cursor"), enabled: true } },
    ...input.settings,
  };
  const projects = input.projects ?? [project("app")];
  const data: CombData = {
    threads: [],
    projects,
    projectsByKey: new Map(projects.map((each) => [`${each.environmentId}:${each.id}`, each])),
    providers: new Map([
      [ENV, new Map(deriveProviderInstanceEntries(providers).map((e) => [e.instanceId, e]))],
    ]),
    ready: true,
    now: Date.parse("2026-12-30T00:00:00.000Z"),
  };
  return resolveLaunchTarget({
    choice: input.choice ?? {},
    filters: input.filters ?? [],
    defaultProjectRef: input.defaultProjectRef === undefined ? REF : input.defaultProjectRef,
    data,
    workspace: {
      projectKey: `${ENV}:${APP}`,
      connected: true,
      canOperate: true,
      permissionPending: false,
      serverConfig: { settings, ...input.config },
      unifiedSettings: mergeEnvironmentSettings(settings, DEFAULT_CLIENT_SETTINGS),
      projectFile: null,
      projectFileLoading: false,
      projectHasThreads: true,
      isGitRepo: true,
      gitStatusPending: false,
      currentBranch: "feature",
      defaultBaseBranch: "main",
      branchesLoading: false,
      plainProjectBaseBranch: "",
      repositoryChoices: [],
      tracksGitRepositories: false,
      rememberedRepositoryPaths: undefined,
      runtimeModeLimits: [],
      ...input.workspace,
    },
  });
}

describe("resolveLaunchTarget workspace", () => {
  it("waits for a cold t3.json, then follows it into a worktree", () => {
    const settings = { defaultThreadEnvMode: null };
    expect(resolve({ settings, workspace: { projectFileLoading: true } })).toMatchObject({
      status: "resolving",
    });
    expect(
      resolve({
        settings: { ...settings, newWorktreesStartFromOrigin: true },
        workspace: { projectFile: { defaultThreadEnvMode: "worktree" } },
      }),
    ).toMatchObject({
      status: "ready",
      target: { envMode: "worktree", branch: "main", startFromOrigin: true },
    });
  });

  it("does not wait for t3.json once the user chose the workspace", () => {
    expect(
      resolve({
        choice: { envMode: "local" },
        settings: { defaultThreadEnvMode: null },
        workspace: { projectFileLoading: true },
      }),
    ).toMatchObject({
      status: "ready",
      target: { envMode: "local", branch: "feature", startFromOrigin: false },
    });
  });

  it("never turns a worktree into the project folder, chosen or by default, until Local is picked", () => {
    const workspace = { isGitRepo: false, defaultBaseBranch: null };
    const refused = {
      status: "blocked",
      code: "worktree-unavailable",
      reason: expect.stringContaining("Choose Local"),
    };
    const settings = { defaultThreadEnvMode: "worktree" as const };
    expect(resolve({ choice: { envMode: "worktree" }, workspace })).toMatchObject(refused);
    expect(resolve({ settings, workspace })).toMatchObject(refused);
    expect(resolve({ settings, projects: [project("app", { isScratch: true })] })).toMatchObject(
      refused,
    );
    expect(resolve({ choice: { envMode: "local" }, settings, workspace })).toMatchObject({
      status: "ready",
      target: { envMode: "local" },
    });
  });

  it("waits for a cold repository check", () => {
    const pending = { isGitRepo: undefined, gitStatusPending: true, defaultBaseBranch: null };
    const settings = { defaultThreadEnvMode: "worktree" as const };
    expect(resolve({ settings, workspace: pending }).status).toBe("resolving");
    expect(resolve({ choice: { envMode: "worktree" }, workspace: pending }).status).toBe(
      "resolving",
    );
    expect(resolve({ choice: { envMode: "local" }, workspace: pending }).status).toBe("ready");
  });

  it("blocks a worktree, but not Local, when the repository check failed", () => {
    // Even with a base branch or tracked repositories, which do not say that the folder has Git.
    const unread = { isGitRepo: undefined, gitStatusPending: false, tracksGitRepositories: true };
    const refused = {
      status: "blocked",
      code: "worktree-unavailable",
      reason: expect.stringMatching(/Could not confirm .* Choose Local .* try again/),
    };
    const settings = { defaultThreadEnvMode: "worktree" as const };
    expect(resolve({ settings, workspace: unread })).toMatchObject(refused);
    expect(
      resolve({ choice: { envMode: "worktree", baseBranch: "release" }, workspace: unread }),
    ).toMatchObject(refused);
    expect(resolve({ choice: { envMode: "local" }, settings, workspace: unread })).toMatchObject({
      status: "ready",
      target: { envMode: "local" },
    });
  });

  it("needs a base branch", () => {
    const choice: LaunchChoice = { envMode: "worktree" };
    const noBase = { defaultBaseBranch: null };
    expect(resolve({ choice, workspace: { ...noBase, branchesLoading: true } }).status).toBe(
      "resolving",
    );
    expect(resolve({ choice, workspace: noBase })).toMatchObject({ code: "missing-base-branch" });
    expect(
      resolve({ choice: { ...choice, baseBranch: "release" }, workspace: noBase }),
    ).toMatchObject({ target: { branch: "release" } });
  });

  it("takes the remembered repositories of a plain folder", () => {
    expect(
      resolve({
        choice: { envMode: "worktree" },
        workspace: {
          isGitRepo: false,
          tracksGitRepositories: true,
          plainProjectBaseBranch: "develop",
          rememberedRepositoryPaths: ["/repos/app/api"],
          repositoryChoices: [
            { repositoryPath: "/repos/app/api", name: "api" },
            { repositoryPath: "/repos/app/web", name: "web" },
          ],
        },
      }),
    ).toMatchObject({
      status: "ready",
      target: {
        branch: null,
        plainProjectBaseBranch: "develop",
        repositories: [{ path: "/repos/app/api" }],
      },
    });
  });
});

describe("resolveLaunchTarget project and machine", () => {
  it("takes the choice, then a single filter, then the default, and only live projects", () => {
    const projects = [project("app"), project("web"), project("old", { archivedAt: "2026-01-01" })];
    const at = (id: string) => ({ workspace: { projectKey: `${ENV}:${id}` }, projects });
    const filters = (...ids: string[]) => [
      { dimension: "project" as const, keys: ids.map((id) => `${ENV}:${id}`) },
    ];
    const web = { target: { projectId: "web" } };
    expect(resolve({ ...at("web"), filters: filters("web") })).toMatchObject(web);
    expect(resolve({ ...at("app"), filters: filters("web", "app") })).toMatchObject({
      target: { projectId: "app" },
    });
    expect(resolve({ ...at("app"), filters: filters("old") })).toMatchObject({
      target: { projectId: "app" },
    });
    expect(
      resolve({
        ...at("web"),
        choice: { projectRef: { environmentId: ENV, projectId: ProjectId.make("web") } },
        filters: filters("app"),
      }),
    ).toMatchObject(web);
    expect(
      resolve({
        projects,
        choice: { projectRef: { environmentId: ENV, projectId: ProjectId.make("old") } },
      }),
    ).toMatchObject({ code: "no-project" });
    expect(resolve({ defaultProjectRef: null })).toMatchObject({ code: "no-project" });
  });

  it("ignores state that was read for another project", () => {
    expect(resolve({ workspace: { projectKey: `${ENV}:web` } }).status).toBe("resolving");
  });

  it("blocks an offline machine and a revoked operate scope", () => {
    expect(resolve({ workspace: { connected: false } })).toMatchObject({ code: "offline" });
    expect(resolve({ workspace: { canOperate: false } })).toMatchObject({ code: "no-permission" });
  });

  it("does not guess permissions before the machine's settings load", () => {
    expect(resolve({ workspace: { serverConfig: null } }).status).toBe("resolving");
  });
});

describe("resolveLaunchTarget model and permissions", () => {
  it("keeps the options of an allowed model", () => {
    const modelSelection = {
      instanceId: CURSOR,
      model: "grok-4.7",
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    expect(resolve({ choice: { modelSelection } })).toMatchObject({ target: { modelSelection } });
  });

  it("blocks a Cursor model off the allowlist, chosen or saved as the default", () => {
    const pooled = { instanceId: CURSOR, model: "gpt-pooled" };
    const refused = {
      code: "no-provider",
      reason: expect.stringMatching(/gpt-pooled .* is not available to Comb/),
    };
    expect(resolve({ choice: { modelSelection: pooled } })).toMatchObject(refused);
    expect(resolve({ settings: { defaultModelSelection: pooled } })).toMatchObject(refused);
  });

  it("blocks an unavailable provider without moving to another account", () => {
    const codex = provider("codex", ["gpt-x"], { availability: "unavailable" });
    expect(resolve({ providers: [codex, PROVIDERS[1]!] })).toMatchObject({ code: "no-provider" });
  });

  it("blocks a mode the provider lacks, even when the only other one is broader", () => {
    expect(
      resolve({
        settings: { defaultRuntimeMode: "approval-required" },
        providers: [provider("codex", ["gpt-x"], { supportedRuntimeModes: ["full-access"] })],
      }),
    ).toMatchObject({ code: "runtime-blocked" });
  });

  it("blocks a mode above the policy ceiling or turned off in this folder", () => {
    expect(
      resolve({
        settings: { defaultRuntimeMode: "full-access" },
        config: {
          managedPolicy: {
            organization: "Example",
            lockedSettings: [],
            limits: { maxRuntimeMode: "auto-accept-edits" },
          },
        },
      }),
    ).toMatchObject({ code: "runtime-blocked", reason: expect.stringContaining("Example") });
    expect(
      resolve({
        settings: { defaultRuntimeMode: "auto" },
        workspace: { runtimeModeLimits: [{ mode: "auto", reason: "user-settings" }] },
      }),
    ).toMatchObject({ code: "runtime-blocked" });
  });

  it("plans only with a provider that can", () => {
    const choice: LaunchChoice = { interactionMode: "plan" };
    expect(resolve({ choice })).toMatchObject({
      target: { interactionMode: "plan", providerSupportsPlan: true },
    });
    expect(
      resolve({
        choice,
        providers: [provider("codex", ["gpt-x"], { showInteractionModeToggle: false })],
      }),
    ).toMatchObject({ code: "runtime-blocked" });
  });
});

describe("resolveGitRepoStatus", () => {
  const queryView = <T extends { readonly isRepo: boolean }>(
    result: AsyncResult.AsyncResult<T, Error>,
  ) => ({
    data: AsyncResult.getOrElse(result, () => null),
    error: result._tag === "Failure" ? "The environment request failed." : null,
    isPending: result.waiting,
    isSuccess: result._tag === "Success",
  });

  it("drops stale isRepo: true when a status refresh fails after an earlier success", () => {
    const loaded = AsyncResult.success({ isRepo: true }, { timestamp: 1 });
    const settled = resolveGitRepoStatus("/repos/app", queryView(loaded));
    expect(settled).toEqual({
      isGitRepo: true,
      gitStatusPending: false,
      settledStatus: { isRepo: true },
    });
    expect(resolve({ choice: { envMode: "worktree" }, workspace: settled }).status).toBe("ready");

    // A refresh in flight after success waits instead of trusting stale data.
    const refreshing = resolveGitRepoStatus("/repos/app", queryView(AsyncResult.waiting(loaded)));
    expect(refreshing).toEqual({
      isGitRepo: undefined,
      gitStatusPending: true,
      settledStatus: null,
    });
    expect(resolve({ choice: { envMode: "worktree" }, workspace: refreshing }).status).toBe(
      "resolving",
    );

    // AsyncResult.getOrElse still returns the previous success on failure, so data.isRepo is true.
    const failed = AsyncResult.failure(Cause.fail(new Error("refresh failed")), {
      previousSuccess: Option.some(loaded),
    });
    const failedView = queryView(failed);
    expect(failedView.data?.isRepo).toBe(true);

    const afterFailure = resolveGitRepoStatus("/repos/app", failedView);
    expect(afterFailure).toEqual({
      isGitRepo: undefined,
      gitStatusPending: false,
      settledStatus: null,
    });
    expect(resolve({ choice: { envMode: "worktree" }, workspace: afterFailure })).toMatchObject({
      status: "blocked",
      code: "worktree-unavailable",
    });
    expect(resolve({ choice: { envMode: "local" }, workspace: afterFailure })).toMatchObject({
      status: "ready",
      target: { envMode: "local" },
    });

    // Retrying after a failed refresh stays resolving until settled.
    const retrying = resolveGitRepoStatus("/repos/app", queryView(AsyncResult.waiting(failed)));
    expect(retrying).toEqual({
      isGitRepo: undefined,
      gitStatusPending: true,
      settledStatus: null,
    });
    expect(resolve({ choice: { envMode: "worktree" }, workspace: retrying }).status).toBe(
      "resolving",
    );
  });

  it("treats null cwd as not pending and initial state as pending", () => {
    const initial = AsyncResult.initial<{ readonly isRepo: boolean }, Error>(false);
    expect(resolveGitRepoStatus(null, queryView(initial))).toEqual({
      isGitRepo: undefined,
      gitStatusPending: false,
      settledStatus: null,
    });
    expect(resolveGitRepoStatus("/repos/app", queryView(initial))).toEqual({
      isGitRepo: undefined,
      gitStatusPending: true,
      settledStatus: null,
    });
  });
});

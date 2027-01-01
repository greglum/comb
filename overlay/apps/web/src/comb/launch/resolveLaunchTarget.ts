/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
/**
 * Decides where a Comb thread launches, with what model and permissions, from what is passed in.
 * A choice that cannot be honored blocks: it never turns into another project, account, wider
 * permission or the project's own checkout.
 */
import { providerRuntimeModeLimitMessage } from "@t3tools/client-runtime/contract-labels";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  resolveWorktreeRepositorySelection,
  type WorktreeRepositoryChoice,
} from "@t3tools/client-runtime/state/thread-repositories";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ProviderRuntimeModeLimit, ServerConfig } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import type { T3ProjectFile } from "@t3tools/contracts/t3ProjectFile";
import { resolveSelectableModel } from "@t3tools/shared/model";
import {
  resolveNewThreadEnvMode,
  resolveProjectSettings,
  resolveSendEnvMode,
} from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";

import {
  resolveCompatibleRuntimeMode,
  resolveRuntimeModeOption,
  runtimeModeDenial,
} from "../../components/chat/runtimeModeConfig";
import { resolveNewDraftStartFromOrigin } from "../../lib/chatThreadActions";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { resolveReadyProviders } from "../fleetProviders";
import type { CombData } from "../host";
import type { CombFilter } from "../types";

export type LaunchEnvMode = "local" | "worktree";
export type LaunchInteractionMode = "default" | "plan";

export interface ResolvedLaunchTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** `${environmentId}:${projectId}`, as in `CombThread.project`. */
  readonly projectKey: string;
  readonly projectTitle: string;
  readonly workspaceRoot: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: LaunchInteractionMode;
  readonly envMode: LaunchEnvMode;
  readonly startFromOrigin: boolean;
  /** Local: the current checkout, recorded only. Worktree: the base branch. */
  readonly branch: string | null;
  /** The branch the tracked repositories of a plain folder start from. */
  readonly plainProjectBaseBranch?: string;
  /** Absent leaves the choice to the server. */
  readonly repositories?: ReadonlyArray<{ readonly path: string }>;
  /** Undefined only for Local, when no status could be read. */
  readonly isGitRepo: boolean | undefined;
  readonly isScratchProject: boolean;
  readonly providerSupportsPlan: boolean;
}

export type LaunchBlockCode =
  | "no-project"
  | "no-permission"
  | "offline"
  | "no-provider"
  | "worktree-unavailable"
  | "missing-base-branch"
  | "runtime-blocked";

type LaunchBlocked = {
  readonly status: "blocked";
  readonly reason: string;
  readonly code: LaunchBlockCode;
};
type LaunchResolving = { readonly status: "resolving"; readonly reason: string };

export type LaunchTargetResolution =
  | {
      readonly status: "ready";
      readonly target: ResolvedLaunchTarget;
      readonly workspaceWarning?: string;
    }
  | LaunchResolving
  | LaunchBlocked;

/** What the user picked. An absent field takes the project's default. */
export interface LaunchChoice {
  readonly projectRef?: ScopedProjectRef | null;
  readonly modelSelection?: ModelSelection | null;
  readonly interactionMode?: LaunchInteractionMode;
  readonly envMode?: LaunchEnvMode | null;
  readonly baseBranch?: string | null;
}

export type LaunchServerConfig = Pick<
  ServerConfig,
  "settings" | "managedPolicy" | "newProjectsRoot" | "scratchWorkspaceRoot"
>;

/** The live state of one project and its machine, as `useLaunchWorkspace` reads it. */
export interface LaunchWorkspace {
  /** The project all of this was read for. */
  readonly projectKey: string;
  readonly connected: boolean;
  readonly canOperate: boolean;
  /** The machine has not said yet what this connection may do. */
  readonly permissionPending: boolean;
  readonly serverConfig: LaunchServerConfig | null;
  /** This machine's settings merged with the client's. */
  readonly unifiedSettings: UnifiedSettings;
  readonly projectFile: T3ProjectFile | null;
  /** The project's `t3.json` can decide the workspace and has not been read. */
  readonly projectFileLoading: boolean;
  readonly projectHasThreads: boolean;
  /** Undefined until a status arrives, and when none can be read. */
  readonly isGitRepo: boolean | undefined;
  readonly gitStatusPending: boolean;
  readonly currentBranch: string | null;
  readonly defaultBaseBranch: string | null;
  readonly branchesLoading: boolean;
  readonly plainProjectBaseBranch: string;
  readonly repositoryChoices: ReadonlyArray<WorktreeRepositoryChoice> | null;
  readonly tracksGitRepositories: boolean;
  readonly rememberedRepositoryPaths: ReadonlyArray<string> | undefined;
  readonly runtimeModeLimits: ReadonlyArray<ProviderRuntimeModeLimit>;
}

const blocked = (code: LaunchBlockCode, reason: string): LaunchBlocked => ({
  status: "blocked",
  code,
  reason,
});
const resolving = (reason: string): LaunchResolving => ({ status: "resolving", reason });

export const launchProjectKey = (project: Pick<EnvironmentProject, "environmentId" | "id">) =>
  `${project.environmentId}:${project.id}`;

export interface ResolveLaunchProjectInput {
  readonly chosen: ScopedProjectRef | null | undefined;
  readonly filters: ReadonlyArray<CombFilter>;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly data: Pick<CombData, "projectsByKey" | "ready">;
}

/** The chosen project, else the only one filtered to, else the default. */
export function resolveLaunchProject(
  input: ResolveLaunchProjectInput,
):
  | { readonly status: "ready"; readonly project: EnvironmentProject }
  | LaunchResolving
  | LaunchBlocked {
  const { chosen, filters, defaultProjectRef, data } = input;
  const live = (key: string | undefined) => {
    const project = key === undefined ? undefined : data.projectsByKey.get(key);
    return project !== undefined && project.archivedAt == null ? project : undefined;
  };
  const byRef = (ref: ScopedProjectRef | null) =>
    ref === null ? undefined : live(`${ref.environmentId}:${ref.projectId}`);
  const missing = (reason: string) =>
    data.ready ? blocked("no-project", reason) : resolving("Loading projects…");

  if (chosen) {
    const project = byRef(chosen);
    return project ? { status: "ready", project } : missing("This project is not available.");
  }
  const active = filters.filter(
    (filter) => filter.dimension === "project" && filter.keys.length > 0,
  );
  const filtered =
    active.length === 1 && active[0]!.keys.length === 1 ? live(active[0]!.keys[0]) : undefined;
  const project = filtered ?? byRef(defaultProjectRef);
  return project ? { status: "ready", project } : missing("Choose a project first.");
}

/**
 * The chosen model, else the project's default, when Comb may use it on this machine and project.
 * One that it may not use is an error, never another account or model.
 */
export function resolveLaunchModel(input: {
  readonly data: CombData;
  readonly project: Pick<EnvironmentProject, "environmentId" | "id" | "defaultModelSelection">;
  readonly serverConfig: LaunchServerConfig;
  readonly unifiedSettings: UnifiedSettings;
  readonly chosen: ModelSelection | null | undefined;
}): { readonly selection: ModelSelection } | { readonly error: string } {
  const { data, project, serverConfig, unifiedSettings, chosen } = input;
  const { settings } = serverConfig;
  const entries = data.providers.get(project.environmentId);
  const providers = [...(entries?.values() ?? [])].map((entry) => entry.snapshot);
  const { selection } = resolveNewThreadModelSelection({
    explicitSelection: chosen ?? null,
    defaultSelection:
      resolveProjectSettings(settings, project.id, project).settings.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now: data.now,
  });
  if (selection === null) return { error: "No provider is ready in this environment." };
  const provider = resolveReadyProviders({
    data,
    environmentId: project.environmentId,
    serverConfig,
    unifiedSettings,
    projectId: project.id,
  }).find((each) => each.instanceId === selection.instanceId);
  if (provider === undefined) {
    return { error: `${selection.instanceId} is not available in this project. Pick a model.` };
  }
  // A saved default can name a model by an alias.
  const models = entries?.get(selection.instanceId)?.models ?? [];
  const slug = resolveSelectableModel(provider.driverKind, selection.model, models);
  return slug !== null && provider.models.some((model) => model.slug === slug)
    ? { selection: { ...selection, model: slug } }
    : {
        error: `${selection.model} on ${provider.displayName} is not available to Comb. Pick a model.`,
      };
}

type LaunchWorkspacePlan = Pick<
  ResolvedLaunchTarget,
  | "envMode"
  | "startFromOrigin"
  | "branch"
  | "plainProjectBaseBranch"
  | "repositories"
  | "isGitRepo"
  | "isScratchProject"
>;

function resolveWorkspacePlan(
  choice: LaunchChoice,
  project: EnvironmentProject,
  workspace: LaunchWorkspace,
  serverConfig: LaunchServerConfig,
):
  | { readonly status: "ready"; readonly plan: LaunchWorkspacePlan; readonly warning?: string }
  | LaunchResolving
  | LaunchBlocked {
  const { settings } = serverConfig;
  const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
  if (
    !choice.envMode &&
    projectSettings.defaultThreadEnvMode === null &&
    workspace.projectFileLoading
  ) {
    return resolving("Reading the project's t3.json…");
  }
  const requested =
    choice.envMode ??
    resolveNewThreadEnvMode({
      projectSettings: resolveProjectSettings(settings, project.id, project, workspace.projectFile),
      workspaceRoot: project.workspaceRoot,
      newProjectsRoot: serverConfig.newProjectsRoot,
      projectHasThreads: workspace.projectHasThreads,
    });
  const isScratch = isScratchProject(project, serverConfig.scratchWorkspaceRoot);
  if (requested === "local") {
    return {
      status: "ready",
      plan: {
        envMode: "local",
        startFromOrigin: false,
        branch: workspace.currentBranch,
        isGitRepo: workspace.isGitRepo,
        isScratchProject: isScratch,
      },
    };
  }

  const { isGitRepo } = workspace;
  // The server runs a folder without Git in the project itself, so an unread status never launches.
  if (!isScratch && isGitRepo === undefined) {
    return workspace.gitStatusPending
      ? resolving("Checking the project's repository…")
      : blocked(
          "worktree-unavailable",
          `Could not confirm that ${project.title} has a Git repository for a new worktree. Choose Local to run in the project folder, or try again.`,
        );
  }
  const sendEnvMode =
    isScratch || isGitRepo === undefined
      ? "local"
      : resolveSendEnvMode({
          requestedEnvMode: requested,
          isGitRepo,
          tracksGitRepositories: workspace.tracksGitRepositories,
        });
  // A default counts as much as a choice: only the user moves a launch into the project folder.
  if (sendEnvMode === "local") {
    return blocked(
      "worktree-unavailable",
      `${project.title} has no Git repository for a new worktree. Choose Local to run in the project folder.`,
    );
  }

  const chosenBase = choice.baseBranch?.trim() || null;
  const branch = isGitRepo === false ? null : (chosenBase ?? workspace.defaultBaseBranch);
  if (isGitRepo !== false && branch === null) {
    return workspace.branchesLoading
      ? resolving("Loading branches…")
      : blocked("missing-base-branch", "Choose a base branch for the new worktree.");
  }
  const plainProjectBaseBranch =
    (isGitRepo === false ? chosenBase : null) ?? workspace.plainProjectBaseBranch;
  const repositories = resolveWorktreeRepositorySelection({
    choices: workspace.repositoryChoices,
    chosen: workspace.rememberedRepositoryPaths,
  });
  const warning = repositories.needsChoice
    ? "This project tracks many repositories. Choose which ones get a worktree."
    : undefined;
  return {
    status: "ready",
    plan: {
      envMode: "worktree",
      startFromOrigin: resolveNewDraftStartFromOrigin({
        envMode: "worktree",
        newWorktreesStartFromOrigin: projectSettings.newWorktreesStartFromOrigin,
      }),
      branch,
      ...(plainProjectBaseBranch ? { plainProjectBaseBranch } : {}),
      ...(repositories.strategyRepositories
        ? { repositories: repositories.strategyRepositories }
        : {}),
      isGitRepo,
      isScratchProject: isScratch,
    },
    ...(warning === undefined ? {} : { warning }),
  };
}

export interface ResolveLaunchTargetInput {
  readonly choice: LaunchChoice;
  readonly filters: ReadonlyArray<CombFilter>;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly data: CombData;
  /** Null, or read for another project, while the resolved project's state is not here yet. */
  readonly workspace: LaunchWorkspace | null;
}

export function resolveLaunchTarget(input: ResolveLaunchTargetInput): LaunchTargetResolution {
  const { choice, data, workspace } = input;
  const resolvedProject = resolveLaunchProject({ ...input, chosen: choice.projectRef });
  if (resolvedProject.status !== "ready") return resolvedProject;
  const { project } = resolvedProject;
  const projectKey = launchProjectKey(project);
  if (workspace === null || workspace.projectKey !== projectKey) {
    return resolving("Loading the project…");
  }
  if (!workspace.connected) {
    return blocked("offline", `The environment with ${project.title} is offline.`);
  }
  if (!workspace.canOperate) {
    return workspace.permissionPending
      ? resolving("Checking what this connection may do…")
      : blocked("no-permission", "This connection cannot start threads in this environment.");
  }
  const { serverConfig } = workspace;
  // Not the built-in defaults: they allow full access and know of no policy.
  const entries = data.providers.get(project.environmentId);
  if (serverConfig === null || entries === undefined) {
    return resolving("Loading the environment's settings…");
  }

  const model = resolveLaunchModel({
    data,
    project,
    serverConfig,
    unifiedSettings: workspace.unifiedSettings,
    chosen: choice.modelSelection,
  });
  if ("error" in model) return blocked("no-provider", model.error);
  const provider = entries.get(model.selection.instanceId)?.snapshot;

  const runtimeMode = resolveProjectSettings(serverConfig.settings, project.id, project).settings
    .defaultRuntimeMode;
  // Only the list: the mode this falls back to can grant more than was asked for.
  const { modes } = resolveCompatibleRuntimeMode(runtimeMode, provider?.supportedRuntimeModes);
  const runtimeDenial = modes.includes(runtimeMode)
    ? (runtimeModeDenial(serverConfig.managedPolicy, runtimeMode) ??
      providerRuntimeModeLimitMessage(workspace.runtimeModeLimits, runtimeMode))
    : `This provider does not support ${resolveRuntimeModeOption(runtimeMode).label}. Pick another permission mode.`;
  if (runtimeDenial !== undefined) return blocked("runtime-blocked", runtimeDenial);

  const providerSupportsPlan = provider?.showInteractionModeToggle === true;
  const interactionMode = choice.interactionMode ?? "default";
  // Sending it as an ordinary turn would let the agent edit when only a plan was asked for.
  if (interactionMode === "plan" && !providerSupportsPlan) {
    return blocked("runtime-blocked", "This provider has no plan mode. Turn it off to send.");
  }

  const resolvedWorkspace = resolveWorkspacePlan(choice, project, workspace, serverConfig);
  if (resolvedWorkspace.status !== "ready") return resolvedWorkspace;
  const { plan, warning } = resolvedWorkspace;
  return {
    status: "ready",
    target: {
      environmentId: project.environmentId,
      projectId: project.id,
      projectKey,
      projectTitle: project.title,
      workspaceRoot: project.workspaceRoot,
      modelSelection: model.selection,
      runtimeMode,
      interactionMode,
      ...plan,
      providerSupportsPlan,
    },
    ...(warning === undefined ? {} : { workspaceWarning: warning }),
  };
}

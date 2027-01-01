import { useAtomValue } from "@effect/atom-react";
import { resolveCheckoutBranch } from "@t3tools/client-runtime/checkout-branch";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { resolveDefaultWorktreeBaseBranch } from "@t3tools/client-runtime/state/vcs";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { VcsRef } from "@t3tools/contracts/git";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import * as Atom from "effect/reactivity/Atom";

import { getProjectFileQueryAtom } from "../../components/files/projectFilesQueryState";
import { useMergedSettings } from "../../hooks/useSettings";
import { useWorktreeRepositoryChoices } from "../../hooks/useWorktreeRepositoryChoices";
import { useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { useEnvironmentConnected } from "../../state/environments";
import { usePaginatedBranches } from "../../state/queries";
import { useEnvironmentQuery, type EnvironmentQueryView } from "../../state/query";
import {
  runtimeModeLimitsTarget,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { olderSettledThreads } from "../../state/threads";
import { vcsEnvironment } from "../../state/vcs";
import {
  useRememberedWorktreeRepositories,
  useWorktreeBaseBranch,
} from "../../worktreeRepositoryChoiceStore";
import type { CombData } from "../host";
import { launchProjectKey, resolveLaunchModel, type LaunchWorkspace } from "./resolveLaunchTarget";

const NO_OLDER_SETTLED_ATOM = Atom.make<null>(null);

// Outside the hook, where React Compiler does not take a Git ref's `current` for a React ref's.
const checkedOutRef = (refs: ReadonlyArray<VcsRef>) =>
  refs.find((ref) => ref.current)?.name ?? null;

/**
 * Trust `isRepo` only from a settled, successful status read. `useEnvironmentQuery` keeps
 * `previousSuccess` in `data` across a failed refresh, so reading `status.data?.isRepo`
 * directly would let a stale `true` permit a worktree launch after a refresh failure.
 */
export function resolveGitRepoStatus<T extends { readonly isRepo: boolean }>(
  cwd: string | null,
  status: Pick<EnvironmentQueryView<T>, "data" | "error" | "isPending" | "isSuccess">,
): {
  readonly isGitRepo: boolean | undefined;
  readonly gitStatusPending: boolean;
  readonly settledStatus: T | null;
} {
  if (cwd === null) {
    return { isGitRepo: undefined, gitStatusPending: false, settledStatus: null };
  }
  if (status.isSuccess && !status.isPending && status.error === null && status.data !== null) {
    return {
      isGitRepo: status.data.isRepo,
      gitStatusPending: false,
      settledStatus: status.data,
    };
  }
  const gitStatusPending = status.isPending || (!status.isSuccess && status.error === null);
  return { isGitRepo: undefined, gitStatusPending, settledStatus: null };
}

export interface LiveLaunchWorkspace extends LaunchWorkspace {
  /** Where to list the refs a new worktree can start from. Null while there is nowhere to ask. */
  readonly branchesTarget: { readonly environmentId: EnvironmentId; readonly cwd: string } | null;
}

/** The live state `resolveLaunchTarget` needs for `project`. Null without a project. */
export function useLaunchWorkspace(input: {
  readonly data: CombData;
  /** From `resolveLaunchProject`. */
  readonly project: EnvironmentProject | null;
  /** The model the user picked, whose limits in this folder apply. */
  readonly modelSelection?: ModelSelection | null;
}): LiveLaunchWorkspace | null {
  const { data, project } = input;
  const environmentId = project?.environmentId ?? null;
  const connected = useEnvironmentConnected(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const operateDenied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const serverConfigs = useServerConfigs();
  const serverConfig = environmentId === null ? null : (serverConfigs.get(environmentId) ?? null);
  const unifiedSettings = useMergedSettings(serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS);
  const cwd = connected && project !== null ? project.workspaceRoot : null;

  const consultsProjectFile =
    cwd !== null &&
    project !== null &&
    serverConfig !== null &&
    resolveProjectSettings(serverConfig.settings, project.id, project).settings
      .defaultThreadEnvMode === null;
  // The query `readT3ProjectFile` runs, read here so that its answer re-renders.
  const projectFileQuery = useEnvironmentQuery(
    consultsProjectFile
      ? getProjectFileQueryAtom(project.environmentId, project.workspaceRoot, T3_PROJECT_FILE_NAME)
      : null,
  );
  const projectFileData = projectFileQuery.data;
  // A refresh keeps the last answer, and a failed read settles as no file.
  const projectFileLoading =
    consultsProjectFile &&
    projectFileData === null &&
    (projectFileQuery.isPending || projectFileQuery.error === null);
  const projectFile =
    consultsProjectFile &&
    projectFileData !== null &&
    projectFileData.exists !== false &&
    !projectFileData.truncated
      ? parseT3ProjectFile(projectFileData.contents)
      : null;

  const shells = useQuietThreadShells();
  const olderSettled = useAtomValue(
    environmentId === null
      ? NO_OLDER_SETTLED_ATOM
      : olderSettledThreads.olderSettledAtom(environmentId),
  );
  const status = useEnvironmentQuery(
    environmentId !== null && cwd !== null
      ? vcsEnvironment.status({ environmentId, input: { cwd } })
      : null,
  );
  const { isGitRepo, gitStatusPending, settledStatus } = resolveGitRepoStatus(cwd, status);
  const branches = usePaginatedBranches({
    environmentId,
    cwd: isGitRepo === false ? null : cwd,
  });
  const repositories = useWorktreeRepositoryChoices(connected ? project : null, {
    revalidateOnReturn: true,
  });
  const rememberedRepositoryPaths = useRememberedWorktreeRepositories(project);
  const plainProjectBaseBranch = useWorktreeBaseBranch(project);

  const model =
    project === null || serverConfig === null
      ? null
      : resolveLaunchModel({
          data,
          project,
          serverConfig,
          unifiedSettings,
          chosen: input.modelSelection,
        });
  const runtimeModeLimits = useProviderRuntimeModeLimits(
    runtimeModeLimitsTarget(
      environmentId,
      model !== null && "selection" in model ? model.selection.instanceId : undefined,
      cwd,
    ),
  );

  if (project === null) return null;
  return {
    projectKey: launchProjectKey(project),
    connected,
    canOperate,
    permissionPending: !canOperate && !operateDenied,
    serverConfig,
    unifiedSettings,
    projectFile,
    projectFileLoading,
    projectHasThreads:
      shells.some(
        (shell) => shell.environmentId === project.environmentId && shell.projectId === project.id,
      ) || (olderSettled?.counts.get(project.id) ?? 0) > 0,
    isGitRepo,
    gitStatusPending,
    currentBranch: resolveCheckoutBranch(settledStatus, checkedOutRef(branches.refs)),
    defaultBaseBranch: resolveDefaultWorktreeBaseBranch(branches.refs),
    branchesLoading:
      cwd !== null && isGitRepo !== false && branches.data === null && branches.error === null,
    branchesTarget:
      cwd === null || isGitRepo === false ? null : { environmentId: project.environmentId, cwd },
    plainProjectBaseBranch,
    repositoryChoices: repositories.choices,
    tracksGitRepositories: repositories.tracksGitRepositories,
    rememberedRepositoryPaths,
    runtimeModeLimits,
  };
}

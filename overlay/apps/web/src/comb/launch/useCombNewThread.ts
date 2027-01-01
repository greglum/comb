/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import {
  parseScopedProjectKey,
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { getClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { newThreadId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readProject, readThreadShell, useServerConfigs } from "../../state/entities";
import { readEnvironment } from "../../state/environments";
import { runtimeModeLimitsTarget } from "../../state/runtimeModeLimits";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { startComposerTurn } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { accountCapacity, type ModelCapacityOf } from "../detail/accountCapacity";
import { type FleetProvider, resolveReadyProviders } from "../fleetProviders";
import type { CombData } from "../host";
import type { CombFilter } from "../types";
import type { CombActions } from "../useCombActions";
import {
  launchCombNewThread,
  launchIdentity,
  type LaunchCombNewThreadInput,
} from "./launchCombNewThread";
import {
  chosenModel,
  clearNewThreadText,
  editNewThreadText,
  isSameMessage,
  launchChoice,
  type LiveLaunchState,
  type NewThreadDraftState,
  prefillNewThreadDraft,
  readNewThreadDraft,
  releaseNewThreadDispatch,
  replaceNewThreadText,
  restoreNewThreadDraft,
  revalidateNewThreadLaunch,
  selectNewThreadBaseBranch,
  selectNewThreadEnvMode,
  selectNewThreadProject,
  settleSentLaunch,
  tryAcquireNewThreadDispatch,
  uncertainThreadKey,
  updateNewThreadDraft,
  useNewThreadDispatching,
  useNewThreadDraft,
} from "./newThreadDrafts";
import {
  launchProjectKey,
  resolveLaunchProject,
  resolveLaunchTarget,
  type LaunchEnvMode,
  type LaunchInteractionMode,
  type LaunchTargetResolution,
  type LaunchWorkspace,
} from "./resolveLaunchTarget";
import { type LiveLaunchWorkspace, useLaunchWorkspace } from "./useLaunchWorkspace";

/** One message for the window. The primary environment arrives late, and would swap it for another. */
const HOME_SCOPE = "default";

export type NewThreadLaunchMode = "foreground" | "background";

function readLiveLaunchState(ref: ScopedProjectRef): LiveLaunchState {
  const { environmentId } = ref;
  const project = readProject(ref);
  return {
    project,
    canOperate: readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
    connected: readEnvironment(environmentId)?.connection.phase === "connected",
    serverConfig: appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId) ?? null,
    clientSettings: getClientSettings(),
    runtimeModeLimits: (instanceId) => {
      const target = runtimeModeLimitsTarget(
        environmentId,
        instanceId,
        project?.workspaceRoot ?? null,
      );
      if (target === null) return null;
      const { cwd } = target;
      const limits = serverEnvironment.providerRuntimeModeLimits({
        environmentId,
        input: { instanceId, cwd },
      });
      return AsyncResult.getOrElse(appAtomRegistry.get(limits), () => null)?.limits ?? null;
    },
    now: Date.now(),
  };
}

const warn = (title: string, description?: string) => {
  toastManager.add(
    stackedThreadToast({
      type: "warning",
      title,
      ...(description === undefined ? {} : { description }),
    }),
  );
};

export interface LaunchNewThreadDraftInput extends Pick<
  LaunchCombNewThreadInput,
  "messages" | "startTurn"
> {
  readonly mode: NewThreadLaunchMode;
  readonly scopeKey: string;
  readonly resolution: LaunchTargetResolution;
  readonly workspace: LaunchWorkspace | null;
  /** The workspace as it is now, since an approval dialog can outlast the render that sent. */
  readonly readWorkspace: () => LaunchWorkspace | null;
  readonly isStillOnHome: () => boolean;
  readonly onOpenLaunchedThread: (threadKey: string) => void;
  readonly onRefocusComposer: () => void;
  readonly launchThread?: typeof launchCombNewThread;
  readonly readLive?: (ref: ScopedProjectRef) => LiveLaunchState;
}

function isHeldBack(draft: NewThreadDraftState): boolean {
  if (uncertainThreadKey(draft) === null) return false;
  warn("The last thread may have started", "Open or dismiss it before you send again.");
  return true;
}

/** Sends the stored draft once. True when the thread started. Outside the hook for its `finally`. */
export async function launchNewThreadDraft(input: LaunchNewThreadDraftInput): Promise<boolean> {
  const { scopeKey, resolution, workspace, onOpenLaunchedThread } = input;
  const { launchThread = launchCombNewThread, readLive = readLiveLaunchState } = input;
  // From the store: the render this was called from can be older than the last key press.
  const draft = readNewThreadDraft(scopeKey);
  const { text } = draft;
  if (isHeldBack(draft)) return false;
  if (resolution.status !== "ready" || workspace === null || text.trim().length === 0) return false;
  if (!tryAcquireNewThreadDispatch(scopeKey)) return false;
  const { target } = resolution;
  const { environmentId } = target;
  const { sent } = draft;
  const choices = launchIdentity(target);
  const isRetry = sent !== null && sent.choices === choices && isSameMessage(sent.text, text);
  const threadId =
    (isRetry ? parseScopedThreadKey(sent.threadKey) : null)?.threadId ?? newThreadId();
  const threadKey = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  try {
    const result = await launchThread({
      target,
      prompt: text,
      threadId,
      onSent: () =>
        updateNewThreadDraft(scopeKey, (current) => ({
          ...current,
          sent: { threadKey, text, choices, dismissed: false },
        })),
      messages: input.messages,
      startTurn: input.startTurn,
      revalidate: () => {
        const latest = input.readWorkspace();
        // The list moved to another project, so nothing here is current for this one anymore.
        if (latest?.projectKey !== target.projectKey) {
          return { status: "stale", reason: "The project changed. Review it and send again." };
        }
        return revalidateNewThreadLaunch({
          draft: readNewThreadDraft(scopeKey),
          text,
          target,
          workspace: latest,
          live: readLive(target),
        });
      },
    });
    if (result.ok) {
      updateNewThreadDraft(scopeKey, (current) => settleSentLaunch(current, text));
      if (input.isStillOnHome()) {
        if (input.mode === "foreground") {
          onOpenLaunchedThread(threadKey);
          return true;
        }
        input.onRefocusComposer();
      }
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "success",
          title: `Started in ${target.projectTitle}`,
          actionProps: {
            children: "Open",
            onClick: () => {
              toastManager.close(toastId);
              onOpenLaunchedThread(threadKey);
            },
          },
        }),
      );
      return true;
    }
    switch (result.kind) {
      case "cancelled":
        break;
      case "uncertain":
        warn("The thread may have started", result.reason);
        break;
      case "failed":
        // A refusal. One from before this message left says nothing about an earlier one.
        updateNewThreadDraft(scopeKey, (current) =>
          uncertainThreadKey(current) === null ? current : { ...current, sent: null },
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not start the thread",
            description: result.reason,
          }),
        );
        break;
      case "blocked":
      case "stale":
        warn("The thread was not started", result.reason);
        break;
    }
    return false;
  } finally {
    releaseNewThreadDispatch(scopeKey);
  }
}

/** Moves the stored draft to the app's own composer, also when Comb itself cannot launch it. */
export async function handoffNewThreadDraft(input: {
  readonly scopeKey: string;
  readonly project: ReturnType<typeof resolveLaunchProject>;
  readonly resolution: LaunchTargetResolution;
  readonly actions: Pick<CombActions, "openFullDraft" | "openProjectPicker">;
}): Promise<boolean> {
  const { scopeKey, project: resolved, resolution, actions } = input;
  const draft = readNewThreadDraft(scopeKey);
  if (resolved.status !== "ready") {
    if (resolved.status === "blocked" && draft.projectKey === null) actions.openProjectPicker();
    else warn("Could not open the full draft", resolved.reason);
    return false;
  }
  if (isHeldBack(draft)) return false;
  // The launch lock too, so one message is not both sent and moved.
  if (!tryAcquireNewThreadDispatch(scopeKey)) return false;
  const { project } = resolved;
  const target = resolution.status === "ready" ? resolution.target : null;
  const envMode = target?.envMode ?? draft.envMode;
  const branch = target === null ? draft.baseBranch : target.branch;
  try {
    const result = await actions.openFullDraft({
      projectRef: { environmentId: project.environmentId, projectId: project.id },
      modelSelection: target?.modelSelection ?? chosenModel(draft),
      ...(envMode === null ? {} : { envMode }),
      ...(target === null && branch === null ? {} : { branch }),
      ...(target === null ? {} : { startFromOrigin: target.startFromOrigin }),
      interactionMode: draft.interactionMode,
      prompt: draft.text,
    });
    if (!result.ok) {
      warn("Could not move the message", result.reason);
      return false;
    }
    updateNewThreadDraft(scopeKey, (current) => clearNewThreadText(current, draft.text));
    if (result.planNotice !== undefined) {
      toastManager.add(stackedThreadToast({ type: "info", title: result.planNotice }));
    }
    return true;
  } finally {
    releaseNewThreadDispatch(scopeKey);
  }
}

/** Drafts a prompt for one project and never sends it. Anything but "drafted" changes nothing. */
export function prefillNewThread(input: {
  readonly scopeKey: string;
  readonly projectKey: string;
  readonly prompt: string;
  readonly data: Pick<CombData, "projectsByKey" | "ready">;
  readonly readLive?: (ref: ScopedProjectRef) => LiveLaunchState;
}): "drafted" | "occupied" | "unavailable" {
  const { scopeKey, projectKey, prompt, data, readLive = readLiveLaunchState } = input;
  const chosen = parseScopedProjectKey(projectKey);
  if (
    chosen === null ||
    resolveLaunchProject({ chosen, filters: [], defaultProjectRef: null, data }).status !== "ready"
  ) {
    return "unavailable";
  }
  // The project can have gone, or its machine dropped, since the render this was called from.
  const live = readLive(chosen);
  if (
    live.project === null ||
    live.project.archivedAt != null ||
    !live.connected ||
    !live.canOperate
  ) {
    return "unavailable";
  }
  return prefillNewThreadDraft(scopeKey, { projectKey, prompt }) ? "drafted" : "occupied";
}

export interface CombNewThreadState {
  readonly draft: NewThreadDraftState;
  readonly setText: (text: string) => void;
  /** Puts a suggestion in place of the text, which `restoreDraft` brings back. */
  readonly replaceText: (prompt: string) => void;
  /** Drafts a prompt for one project, only while there is no other message to lose. */
  readonly prefill: (projectKey: string, prompt: string) => "drafted" | "occupied" | "unavailable";
  readonly restoreDraft: () => void;
  /** Null follows the filter or the default project again. */
  readonly selectProject: (projectKey: string | null) => void;
  readonly selectModel: (instanceId: string, model: string) => void;
  readonly selectEnvMode: (envMode: LaunchEnvMode | null) => void;
  readonly selectBaseBranch: (branch: string | null) => void;
  readonly selectInteractionMode: (mode: LaunchInteractionMode) => void;
  readonly project: EnvironmentProject | null;
  readonly workspace: LiveLaunchWorkspace | null;
  /** Where a send goes now, or the reason to show for why it cannot. */
  readonly resolution: LaunchTargetResolution;
  readonly providers: ReadonlyArray<FleetProvider>;
  readonly capacityOf: ModelCapacityOf;
  readonly dispatching: boolean;
  /** A thread that may have started. Sends wait until it is opened or dismissed. */
  readonly uncertainThreadKey: string | null;
  readonly openUncertainThread: () => void;
  readonly dismissUncertainThread: () => void;
  readonly launch: (mode: NewThreadLaunchMode) => Promise<boolean>;
  readonly handoffToFullDraft: () => Promise<boolean>;
}

export function useCombNewThread(input: {
  readonly data: CombData;
  /** The one project the list is filtered to. */
  readonly activeProjectKey: string | null;
  readonly defaultProjectRef: ScopedProjectRef | null;
  readonly actions: CombActions;
  /** Read when a launch ends, so it must not answer from an old render. */
  readonly isStillOnHome: () => boolean;
  readonly onOpenLaunchedThread: (threadKey: string) => void;
  readonly onRefocusComposer: () => void;
}): CombNewThreadState {
  const { data, activeProjectKey, defaultProjectRef, actions } = input;
  const messages = useMessages();
  const scopeKey = HOME_SCOPE;
  const draft = useNewThreadDraft(scopeKey);
  const dispatching = useNewThreadDispatching(scopeKey);
  const startTurn = useOrchestrationCommand(startComposerTurn, { reportFailure: false });
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const serverConfigs = useServerConfigs();

  const choice = launchChoice(draft);
  const filters: ReadonlyArray<CombFilter> =
    activeProjectKey === null ? [] : [{ dimension: "project", keys: [activeProjectKey] }];
  const resolvedProject = resolveLaunchProject({
    chosen: choice.projectRef,
    filters,
    defaultProjectRef,
    data,
  });
  const project = resolvedProject.status === "ready" ? resolvedProject.project : null;
  const workspace = useLaunchWorkspace({
    data,
    project,
    modelSelection: choice.modelSelection ?? null,
  });
  const readWorkspace = useStableCallback(() => workspace);
  const resolution = resolveLaunchTarget({ choice, filters, defaultProjectRef, data, workspace });

  const environmentId = project?.environmentId ?? null;
  const providers =
    workspace === null
      ? []
      : resolveReadyProviders({
          data,
          environmentId,
          serverConfig: workspace.serverConfig,
          unifiedSettings: workspace.unifiedSettings,
          projectId: project?.id ?? null,
        });
  const entries = environmentId === null ? undefined : data.providers.get(environmentId);
  const snapshots = [...(entries?.values() ?? [])].map((entry) => entry.snapshot);
  const sources =
    environmentId === null ? [] : (serverConfigs.get(environmentId)?.usageLimitSources ?? []);

  const update = (change: (current: NewThreadDraftState) => NewThreadDraftState) =>
    updateNewThreadDraft(scopeKey, change);
  /** A workspace is picked for the project on screen, so a later filter must not carry it over. */
  const updateWorkspace = (change: (current: NewThreadDraftState) => NewThreadDraftState) =>
    update((current) =>
      change(
        project === null ? current : selectNewThreadProject(current, launchProjectKey(project)),
      ),
    );
  // While projects load, the one on screen can be a stand-in for the one the list is filtered to.
  const shownProjectKey = project !== null && data.ready ? launchProjectKey(project) : null;
  // While the launch runs, its thread is only late.
  const heldThreadKey = dispatching ? null : uncertainThreadKey(draft);

  return {
    draft,
    setText: (text) => update((current) => editNewThreadText(current, text, shownProjectKey)),
    replaceText: (prompt) =>
      update((current) => replaceNewThreadText(current, prompt, shownProjectKey)),
    prefill: (projectKey, prompt) => prefillNewThread({ scopeKey, projectKey, prompt, data }),
    restoreDraft: () => update(restoreNewThreadDraft),
    selectProject: (key) => update((current) => selectNewThreadProject(current, key)),
    selectModel: (instanceId, model) =>
      update((current) => ({ ...current, model: { instanceId, model } })),
    selectEnvMode: (mode) => updateWorkspace((current) => selectNewThreadEnvMode(current, mode)),
    selectBaseBranch: (branch) =>
      updateWorkspace((current) => selectNewThreadBaseBranch(current, branch)),
    selectInteractionMode: (interactionMode) =>
      update((current) => ({ ...current, interactionMode })),
    project,
    workspace,
    resolution,
    providers,
    capacityOf: (instanceId, modelSlug) =>
      accountCapacity({
        instanceId,
        modelSlug,
        providers: snapshots,
        sources,
        now: data.now,
        showUsed,
      }),
    dispatching,
    uncertainThreadKey: heldThreadKey,
    openUncertainThread: () => {
      if (heldThreadKey === null) return;
      const ref = parseScopedThreadKey(heldThreadKey);
      // Until the thread is seen, the composer may still hold the only copy of its message.
      if (ref !== null && readThreadShell(ref) !== null) {
        update((current) => settleSentLaunch(current, current.sent?.text ?? ""));
      }
      input.onOpenLaunchedThread(heldThreadKey);
    },
    dismissUncertainThread: () =>
      update((current) =>
        current.sent === null
          ? current
          : { ...current, sent: { ...current.sent, dismissed: true } },
      ),
    launch: (mode) =>
      launchNewThreadDraft({
        mode,
        scopeKey,
        resolution,
        workspace,
        readWorkspace,
        messages,
        startTurn,
        isStillOnHome: input.isStillOnHome,
        onOpenLaunchedThread: input.onOpenLaunchedThread,
        onRefocusComposer: input.onRefocusComposer,
      }),
    handoffToFullDraft: () =>
      handoffNewThreadDraft({ scopeKey, project: resolvedProject, resolution, actions }),
  };
}

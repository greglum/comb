/** The unsent new-thread message on Comb's Home and what the user picked for it. */
import { parseScopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimeModeLimit, ServerConfig } from "@t3tools/contracts/server";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { useSyncExternalStore } from "react";

import { mergeEnvironmentSettings } from "../../hooks/useSettings";
import { deriveProviderEntriesByEnvironment } from "../../providerInstances";
import type { LaunchRevalidation } from "./launchCombNewThread";
import {
  launchProjectKey,
  resolveLaunchModel,
  resolveLaunchTarget,
  type LaunchChoice,
  type LaunchEnvMode,
  type LaunchInteractionMode,
  type LaunchWorkspace,
  type ResolvedLaunchTarget,
} from "./resolveLaunchTarget";

export interface NewThreadDraftState {
  readonly text: string;
  /** Grows with every change of the text, so a send that ends late can tell its own text. */
  readonly revision: number;
  /** Previous typed text replaced by a suggestion chip, recoverable via Restore draft. */
  readonly replaced: string | null;
  /** Explicitly chosen project key (`envId:projectId`), or null to follow filter/default. */
  readonly projectKey: string | null;
  readonly model: { readonly instanceId: string; readonly model: string } | null;
  readonly envMode: LaunchEnvMode | null;
  readonly baseBranch: string | null;
  readonly interactionMode: LaunchInteractionMode;
  /** Scoped thread key from an uncertain transport result, blocking blind duplicate resends. */
  readonly uncertainThreadKey: string | null;
}

export const EMPTY_NEW_THREAD_DRAFT: NewThreadDraftState = {
  text: "",
  revision: 0,
  replaced: null,
  projectKey: null,
  model: null,
  envMode: null,
  baseBranch: null,
  interactionMode: "default",
  uncertainThreadKey: null,
};

// Kept outside React, so leaving Comb keeps unsent text and a send that ends later still finds it.
const drafts = new Map<string, NewThreadDraftState>();
const dispatches = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The store's key for an environment, the primary one on Home. */
export const newThreadScopeKey = (environmentId: string | null): string =>
  environmentId ?? "default";

export const readNewThreadDraft = (scopeKey: string): NewThreadDraftState =>
  drafts.get(scopeKey) ?? EMPTY_NEW_THREAD_DRAFT;

export function updateNewThreadDraft(
  scopeKey: string,
  update: (current: NewThreadDraftState) => NewThreadDraftState,
): void {
  const current = readNewThreadDraft(scopeKey);
  const next = update(current);
  if (next === current) return;
  drafts.set(scopeKey, next);
  emit();
}

export function useNewThreadDraft(scopeKey: string): NewThreadDraftState {
  return useSyncExternalStore(
    subscribe,
    () => readNewThreadDraft(scopeKey),
    () => EMPTY_NEW_THREAD_DRAFT,
  );
}

export function editNewThreadText(state: NewThreadDraftState, text: string): NewThreadDraftState {
  if (text === state.text) return state;
  return { ...state, text, replaced: null, revision: state.revision + 1 };
}

/** Puts a suggestion in place of the text. A second suggestion keeps the text from before both. */
export function replaceNewThreadText(
  state: NewThreadDraftState,
  prompt: string,
): NewThreadDraftState {
  if (prompt === state.text) return state;
  return {
    ...state,
    text: prompt,
    replaced: state.replaced ?? (state.text.trim().length > 0 ? state.text : null),
    revision: state.revision + 1,
  };
}

export function restoreNewThreadDraft(state: NewThreadDraftState): NewThreadDraftState {
  if (state.replaced === null) return state;
  return { ...state, text: state.replaced, replaced: null, revision: state.revision + 1 };
}

/** Clears what was sent, and leaves text that the user has changed since. */
export function clearNewThreadIfRevision(
  state: NewThreadDraftState,
  expectedRevision: number,
): NewThreadDraftState {
  if (state.revision !== expectedRevision) return state;
  return { ...state, text: "", replaced: null, revision: state.revision + 1 };
}

/** The workspace belongs to the project, so another project starts without one. */
export function selectNewThreadProject(
  state: NewThreadDraftState,
  projectKey: string | null,
): NewThreadDraftState {
  if (projectKey === state.projectKey) return state;
  return { ...state, projectKey, baseBranch: null, envMode: null };
}

export function selectNewThreadModel(
  state: NewThreadDraftState,
  instanceId: string,
  model: string,
): NewThreadDraftState {
  return { ...state, model: { instanceId, model } };
}

export function selectNewThreadEnvMode(
  state: NewThreadDraftState,
  envMode: LaunchEnvMode | null,
): NewThreadDraftState {
  return { ...state, envMode };
}

export function selectNewThreadBaseBranch(
  state: NewThreadDraftState,
  branch: string | null,
): NewThreadDraftState {
  return { ...state, baseBranch: branch };
}

export function selectNewThreadInteractionMode(
  state: NewThreadDraftState,
  mode: LaunchInteractionMode,
): NewThreadDraftState {
  return { ...state, interactionMode: mode };
}

export function setUncertainThreadKey(
  state: NewThreadDraftState,
  key: string | null,
): NewThreadDraftState {
  return key === state.uncertainThreadKey ? state : { ...state, uncertainThreadKey: key };
}

/** Synchronously takes the send lock for `key`; false when a send is already in flight. */
export function tryAcquireNewThreadDispatch(key: string): boolean {
  if (dispatches.has(key)) return false;
  dispatches.add(key);
  emit();
  return true;
}

export function releaseNewThreadDispatch(key: string): void {
  if (dispatches.delete(key)) emit();
}

/**
 * Puts a prompt from outside the composer in an untouched draft, with its project, in one update.
 * False changes nothing: `replaced` holds only text, so typed words could otherwise come back
 * under another project. Spaces count as typed.
 */
export function prefillNewThreadDraft(
  scopeKey: string,
  { projectKey, prompt }: { readonly projectKey: string; readonly prompt: string },
): boolean {
  const { text, replaced, uncertainThreadKey } = readNewThreadDraft(scopeKey);
  if (
    text.length > 0 ||
    replaced !== null ||
    uncertainThreadKey !== null ||
    dispatches.has(scopeKey)
  ) {
    return false;
  }
  updateNewThreadDraft(scopeKey, (current) =>
    editNewThreadText(selectNewThreadProject(current, projectKey), prompt),
  );
  return true;
}

export function useNewThreadDispatching(key: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => dispatches.has(key),
    () => false,
  );
}

/** For tests. */
export function resetNewThreadDraftStore(): void {
  drafts.clear();
  dispatches.clear();
  emit();
}

export const chosenModel = ({ model }: NewThreadDraftState): ModelSelection | null =>
  model === null
    ? null
    : { instanceId: ProviderInstanceId.make(model.instanceId), model: model.model };

const chosenProject = ({ projectKey }: NewThreadDraftState) =>
  projectKey === null ? null : parseScopedProjectKey(projectKey);

export const launchChoice = (draft: NewThreadDraftState): LaunchChoice => ({
  projectRef: chosenProject(draft),
  modelSelection: chosenModel(draft),
  interactionMode: draft.interactionMode,
  envMode: draft.envMode,
  baseBranch: draft.baseBranch,
});

/** What can change while an approval dialog is open, read outside of any render. */
export interface LiveLaunchState {
  readonly project: EnvironmentProject | null;
  readonly canOperate: boolean;
  readonly connected: boolean;
  readonly serverConfig: ServerConfig | null;
  readonly clientSettings: ClientSettings;
  /** The modes this provider cannot run in the project's folder. Null while none were read. */
  readonly runtimeModeLimits: (
    instanceId: ProviderInstanceId,
  ) => ReadonlyArray<ProviderRuntimeModeLimit> | null;
  readonly now: number;
}

/**
 * Resolves the target again from the live draft and machine. `launchCombNewThread` compares it
 * with the one that was sent, so a choice changed since then stops the launch.
 */
export function revalidateNewThreadLaunch(input: {
  readonly draft: NewThreadDraftState;
  readonly revision: number;
  readonly target: ResolvedLaunchTarget;
  /** The newest one read for the target's project, not the one of the render that sent it. */
  readonly workspace: LaunchWorkspace;
  readonly live: LiveLaunchState;
}): LaunchRevalidation {
  const { draft, target, live } = input;
  if (draft.revision !== input.revision) {
    return { status: "stale", reason: "The message changed. Review it and send again." };
  }
  if (draft.projectKey !== null && draft.projectKey !== target.projectKey) {
    return { status: "stale", reason: "The project changed. Review it and send again." };
  }
  const { project, serverConfig } = live;
  const { environmentId, projectId } = target;
  if (project === null || project.archivedAt != null) {
    return { status: "blocked", code: "no-project", reason: "This project is not available." };
  }
  if (!live.canOperate) {
    return {
      status: "blocked",
      code: "no-permission",
      reason: "This connection cannot start threads in this environment.",
    };
  }
  if (serverConfig === null) {
    return { status: "blocked", code: "offline", reason: "This project's environment is offline." };
  }
  const choice = launchChoice(draft);
  const unifiedSettings = mergeEnvironmentSettings(serverConfig.settings, live.clientSettings);
  const data = {
    threads: [],
    projects: [project],
    projectsByKey: new Map([[launchProjectKey(project), project]]),
    providers: deriveProviderEntriesByEnvironment([
      [environmentId, serverConfig.providers, serverConfig.settings],
    ]),
    ready: true,
    now: live.now,
  };
  const model = resolveLaunchModel({
    data,
    project,
    serverConfig,
    unifiedSettings,
    chosen: choice.modelSelection,
  });
  const runtimeModeLimits =
    "selection" in model ? live.runtimeModeLimits(model.selection.instanceId) : null;
  return resolveLaunchTarget({
    // A project that only follows the filter stays the one that was sent.
    choice: { ...choice, projectRef: choice.projectRef ?? { environmentId, projectId } },
    filters: [],
    defaultProjectRef: null,
    data,
    workspace: {
      ...input.workspace,
      connected: live.connected,
      canOperate: true,
      serverConfig,
      unifiedSettings,
      runtimeModeLimits: runtimeModeLimits ?? input.workspace.runtimeModeLimits,
    },
  });
}

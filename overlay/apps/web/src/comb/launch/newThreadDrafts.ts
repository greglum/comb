/** The unsent new-thread message on Comb's Home and what the user picked for it. */
import { parseScopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderRuntimeModeLimit, ServerConfig } from "@t3tools/contracts/server";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { trimMessageText } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";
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
  type LaunchWorkspace,
  type ResolvedLaunchTarget,
} from "./resolveLaunchTarget";

const NewThreadDraft = Schema.Struct({
  text: Schema.String,
  /** Typed text that the suggestion `by` took the place of, which Restore draft brings back. */
  replaced: Schema.NullOr(Schema.Struct({ text: Schema.String, by: Schema.String })),
  /** Project key (`envId:projectId`), or null to follow filter/default. */
  projectKey: Schema.NullOr(Schema.String),
  /** `projectKey` is where the text was typed, and not a pick, so it goes when the text does. */
  projectFromText: Schema.Boolean,
  model: Schema.NullOr(Schema.Struct({ instanceId: Schema.String, model: Schema.String })),
  envMode: Schema.NullOr(Schema.Literals(["local", "worktree"])),
  baseBranch: Schema.NullOr(Schema.String),
  interactionMode: Schema.Literals(["default", "plan"]),
  /**
   * The thread of a launch that has left and has no answer yet. It holds back other sends until
   * it is dismissed. After that the same `text` with the same `choices` still goes out under the
   * same thread, which the server starts only once. Anything else is a new thread.
   */
  sent: Schema.NullOr(
    Schema.Struct({
      threadKey: Schema.String,
      text: Schema.String,
      choices: Schema.String,
      dismissed: Schema.Boolean,
    }),
  ),
});
export type NewThreadDraftState = typeof NewThreadDraft.Type;
const isNewThreadDraft = Schema.is(NewThreadDraft);

export const EMPTY_NEW_THREAD_DRAFT: NewThreadDraftState = {
  text: "",
  replaced: null,
  projectKey: null,
  projectFromText: false,
  model: null,
  envMode: null,
  baseBranch: null,
  interactionMode: "default",
  sent: null,
};

/** In session storage: each window keeps its own message, and a reload does not lose it. */
const storageKey = (scopeKey: string) => `t3comb:new-thread:v1:${scopeKey}`;

function readStored(scopeKey: string): NewThreadDraftState {
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey(scopeKey)) ?? "{}") as object;
    // A reload can be onto a newer build, so a field it has added takes its default.
    const draft = { ...EMPTY_NEW_THREAD_DRAFT, ...stored };
    return isNewThreadDraft(draft) ? draft : EMPTY_NEW_THREAD_DRAFT;
  } catch {
    return EMPTY_NEW_THREAD_DRAFT;
  }
}

function writeStored(scopeKey: string, draft: NewThreadDraftState): void {
  const key = storageKey(scopeKey);
  try {
    if (draft.text.length > 0 || draft.replaced !== null || draft.sent !== null) {
      sessionStorage.setItem(key, JSON.stringify(draft));
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // Storage is full or off. An older copy could offer text again that has been sent since.
    try {
      sessionStorage.removeItem(key);
    } catch {}
  }
}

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

export function readNewThreadDraft(scopeKey: string): NewThreadDraftState {
  let draft = drafts.get(scopeKey);
  if (draft === undefined) {
    draft = readStored(scopeKey);
    drafts.set(scopeKey, draft);
  }
  return draft;
}

export function updateNewThreadDraft(
  scopeKey: string,
  update: (current: NewThreadDraftState) => NewThreadDraftState,
): void {
  const current = readNewThreadDraft(scopeKey);
  const next = update(current);
  if (next === current) return;
  drafts.set(scopeKey, next);
  writeStored(scopeKey, next);
  emit();
}

export function useNewThreadDraft(scopeKey: string): NewThreadDraftState {
  return useSyncExternalStore(
    subscribe,
    () => readNewThreadDraft(scopeKey),
    () => EMPTY_NEW_THREAD_DRAFT,
  );
}

/** Text stays with the project it was typed for. Once there is none, the filter decides again. */
function withText(
  state: NewThreadDraftState,
  text: string,
  shownProjectKey: string | null = null,
): NewThreadDraftState {
  if (text.length > 0) {
    return state.projectKey === null && shownProjectKey !== null
      ? { ...state, text, projectKey: shownProjectKey, projectFromText: true }
      : { ...state, text };
  }
  // Text set aside still belongs to its project.
  const leavesProject = state.projectFromText && state.replaced === null;
  return {
    ...state,
    text,
    ...(leavesProject ? { projectKey: null, projectFromText: false } : {}),
    sent: state.sent?.dismissed ? null : state.sent,
  };
}

/** `shownProjectKey` is the project on screen, or null while projects still load. */
export const editNewThreadText = (
  state: NewThreadDraftState,
  text: string,
  shownProjectKey: string | null = null,
): NewThreadDraftState => (text === state.text ? state : withText(state, text, shownProjectKey));

/** What the user wrote: the text set aside, then anything since that no suggestion put there. */
function ownText({ text, replaced }: NewThreadDraftState): string {
  const since = text === replaced?.by ? "" : text;
  return [replaced?.text ?? "", since].filter((each) => each.trim().length > 0).join("\n\n");
}

/** Puts a suggestion in place of the text, which `restoreNewThreadDraft` brings back. */
export function replaceNewThreadText(
  state: NewThreadDraftState,
  prompt: string,
  shownProjectKey: string | null = null,
): NewThreadDraftState {
  if (prompt === state.text) return state;
  const own = ownText(state);
  return {
    ...withText(state, prompt, shownProjectKey),
    replaced: own.length > 0 ? { text: own, by: prompt } : null,
  };
}

export function restoreNewThreadDraft(state: NewThreadDraftState): NewThreadDraftState {
  if (state.replaced === null) return state;
  return { ...withText(state, ownText(state)), replaced: null };
}

/** The server drops the spaces around a message, so they do not make it another one. */
export const isSameMessage = (one: string, other: string): boolean =>
  trimMessageText(one) === trimMessageText(other);

/** Clears what went out, and leaves text that the user has changed since. */
export const clearNewThreadText = (state: NewThreadDraftState, text: string): NewThreadDraftState =>
  isSameMessage(state.text, text) ? withText(state, "") : state;

/** The thread that `text` was sent to exists. */
export const settleSentLaunch = (
  state: NewThreadDraftState,
  text: string,
): NewThreadDraftState => ({
  ...clearNewThreadText(state, text),
  sent: null,
});

/** The thread that may have started, while it still holds back a send. */
export const uncertainThreadKey = ({ sent }: NewThreadDraftState): string | null =>
  sent === null || sent.dismissed ? null : sent.threadKey;

/** The workspace belongs to the project, so another project starts without one. */
export function selectNewThreadProject(
  state: NewThreadDraftState,
  projectKey: string | null,
): NewThreadDraftState {
  if (projectKey === state.projectKey) {
    return state.projectFromText ? { ...state, projectFromText: false } : state;
  }
  return { ...state, projectKey, projectFromText: false, baseBranch: null, envMode: null };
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
  const draft = readNewThreadDraft(scopeKey);
  if (
    draft.text.length > 0 ||
    draft.replaced !== null ||
    uncertainThreadKey(draft) !== null ||
    dispatches.has(scopeKey)
  ) {
    return false;
  }
  updateNewThreadDraft(scopeKey, (current) => ({
    ...editNewThreadText(selectNewThreadProject(current, projectKey), prompt),
    projectFromText: true,
  }));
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
  for (const scopeKey of drafts.keys()) writeStored(scopeKey, EMPTY_NEW_THREAD_DRAFT);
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
  /** The message that is being sent. */
  readonly text: string;
  readonly target: ResolvedLaunchTarget;
  /** The newest one read for the target's project, not the one of the render that sent it. */
  readonly workspace: LaunchWorkspace;
  readonly live: LiveLaunchState;
}): LaunchRevalidation {
  const { draft, target, live } = input;
  if (draft.text !== input.text) {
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

/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { currentThreadGroup } from "@t3tools/client-runtime/state/thread-groups";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useNavigate } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { hasPendingKeys } from "../components/chat/pendingKeys";
import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import { resolveSnoozePresets } from "../components/Sidebar.snooze";
import { canMarkLatestRunUnread } from "../components/threadActionMenu.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  type DraftId,
} from "../composerDraftStore";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import {
  getClientSettings,
  mergeEnvironmentSettings,
  useClientSettings,
} from "../hooks/useSettings";
import { useMarkThreadVisited, useThreadActions } from "../hooks/useThreadActions";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readEnvironmentThreadGroupsEnabled,
  readProject,
  readThreadShell,
  readThreadShells,
} from "../state/entities";
import { environmentServerConfigsAtom } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { isLimitStopped } from "./cuts";
import {
  createComposeSerializer,
  createCombDraftOverrideTracker,
  executeFullDraftHandoff,
  type FullDraftHandoffInput,
  type FullDraftHandoffResult,
} from "./draftOverrides";
import { resolveReadyProviders } from "./fleetProviders";
import { resolveAccountModelSelection, type DirectComposeTarget } from "./newThreadTarget";
import type { CombState, CombThread } from "./types";

const draftHasContent = (draftId: DraftId) =>
  hasPendingKeys(draftId) ||
  countPreparingComposerImages(draftId) > 0 ||
  composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(draftId));

/** Outlives the page, since a draft Comb set up is reused long after Comb has closed. */
const draftOverrides = createCombDraftOverrideTracker({
  store: useComposerDraftStore,
  hasContent: draftHasContent,
});
const enqueueCompose = createComposeSerializer();

/** Reads the machine's settings when it is called, so a model that was just turned off is not used. */
function readAccountModelSelection({
  account,
  projectRef,
}: DirectComposeTarget): ReturnType<typeof resolveAccountModelSelection> | null {
  if (account === undefined) return null;
  const { environmentId, projectId } = projectRef;
  if (account.environment.key !== environmentId) {
    return { error: `${account.label} is not in this project's environment` };
  }
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  if (config === undefined) return { error: `${account.environment.label} is not connected` };
  return resolveAccountModelSelection(
    account,
    projectId,
    {
      providers: deriveProviderEntriesByEnvironment([
        [environmentId, config.providers, config.settings],
      ]),
      now: Date.now(),
    },
    {
      serverConfig: config,
      unifiedSettings: mergeEnvironmentSettings(config.settings, getClientSettings()),
    },
  );
}

/** Null when the project and the picked model can both be used right now. */
function readHandoffProblem({
  projectRef,
  modelSelection,
  accountLabel = "This account",
}: FullDraftHandoffInput): string | null {
  const { environmentId, projectId } = projectRef;
  const project = readProject(projectRef);
  if (project === null || project.archivedAt != null) return "This project is not available";
  if (modelSelection === null) return null;
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  if (config === undefined) return "This project's environment is not connected";
  const provider = resolveReadyProviders({
    data: {
      providers: deriveProviderEntriesByEnvironment([
        [environmentId, config.providers, config.settings],
      ]),
      now: Date.now(),
    },
    environmentId,
    projectId,
    serverConfig: config,
    unifiedSettings: mergeEnvironmentSettings(config.settings, getClientSettings()),
  }).find((each) => each.instanceId === modelSelection.instanceId);
  if (provider === undefined) return `${accountLabel} is not available in this project`;
  return provider.models.some((model) => model.slug === modelSelection.model)
    ? null
    : `${accountLabel} cannot use ${modelSelection.model} in this project`;
}

export interface CombActions {
  /** Opens the thread's full page. */
  readonly open: (thread: CombThread) => void;
  /** Opens a draft there. False when it is not on that account or in that group, after a message. */
  readonly composeTarget: (target: DirectComposeTarget) => Promise<boolean>;
  /**
   * Moves a message to the app's own composer. Shows nothing itself: the caller reports `reason`
   * or `planNotice`, and clears its text only on `ok`.
   */
  readonly openFullDraft: (input: FullDraftHandoffInput) => Promise<FullDraftHandoffResult>;
  /** Asks which project the new thread is for. */
  readonly openProjectPicker: () => void;
  /** False when the thread stayed as it was, which a message has then explained. */
  readonly toggleSettled: (thread: CombThread) => Promise<boolean>;
  /** Wakes a snoozed thread; otherwise snoozes it to the first preset. False as above. */
  readonly toggleSnoozed: (thread: CombThread) => Promise<boolean>;
  /** False as above. */
  readonly snoozeUntil: (thread: CombThread, snoozedUntilIso: string) => Promise<boolean>;
  readonly wake: (thread: CombThread) => Promise<boolean>;
  readonly togglePinned: (thread: CombThread) => void;
  readonly markRead: (thread: CombThread) => void;
  readonly markUnread: (thread: CombThread) => void;
  /** Marks them all read, with a way back. */
  readonly markAllRead: (threads: ReadonlyArray<CombThread>) => void;
}

export function useCombActions(): CombActions {
  const m = useMessages();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const markVisited = useMarkThreadVisited();
  const { handleNewThread } = useHandleNewThread();
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    markThreadUnread,
  } = useThreadActions();

  const run = async (
    title: string,
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
    onInterrupted?: () => void,
  ): Promise<boolean> => {
    const settled = await settlePromise(command);
    const result = settled._tag === "Success" ? settled.value : settled;
    if (result._tag !== "Failure") return true;
    if (isAtomCommandInterrupted(result)) {
      onInterrupted?.();
      return false;
    }
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "An error occurred.",
      }),
    );
    return false;
  };

  /**
   * The list shows these before the reply. One made offline is queued and succeeds, so an
   * interrupt is a reply lost midway: the server may or may not have done it.
   */
  const runTriage = (
    verb: "settle" | "un-settle" | "snooze" | "wake",
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
  ) =>
    run(`Failed to ${verb} thread`, command, () =>
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: `Could not confirm the ${verb}`,
          description: "The connection dropped before the reply. Check the thread.",
        }),
      ),
    );

  const markRead = ({ ref }: CombThread) => {
    const shell = readThreadShell(ref);
    const nowMs = Date.now();
    // Only a wake that already happened counts, so a visit never lands on a future snoozedUntil.
    const wokeAt =
      shell === null ? null : threadWokeAt(shell, { now: new Date(nowMs).toISOString() });
    // A server clock ahead of this one would leave the run newer than a visit made now.
    const visitedAt = Math.max(
      nowMs,
      Date.parse(shell?.latestRun?.completedAt ?? "") || 0,
      shell?.source.lastResultAt?.epochMilliseconds ?? 0,
      Date.parse(wokeAt ?? "") || 0,
    );
    markVisited(ref, new Date(visitedAt).toISOString());
  };
  const markUnread = ({ ref }: CombThread) => {
    const shell = readThreadShell(ref);
    if (canMarkLatestRunUnread(shell?.latestRun, shell?.source)) markThreadUnread(ref);
  };

  const warn = (title: string, description: string) => {
    toastManager.add(stackedThreadToast({ type: "warning", title, description }));
    return false;
  };

  const composeTarget = (target: DirectComposeTarget): Promise<boolean> =>
    enqueueCompose(async () => {
      const { account, group, projectRef } = target;
      // Before a draft is made, so an account that cannot be used leaves nothing behind.
      const resolved = readAccountModelSelection(target);
      if (resolved !== null && "error" in resolved) {
        return warn("Could not start a thread on this account", resolved.error);
      }
      if (group && !readEnvironmentThreadGroupsEnabled(projectRef.environmentId)) {
        return warn(
          "Could not start a thread in this group",
          "Thread groups are off in its environment",
        );
      }
      const selection: ModelSelection | null = resolved?.selection ?? null;
      const manual = target.manualEnvironment || account !== undefined;
      // A group belongs to its machine, as in the sidebar.
      const openedRef = manual || group ? projectRef : readNewThreadProjectRef(projectRef);
      const before = draftOverrides.snapshot();
      const opening = settlePromise(() =>
        handleNewThread(openedRef, {
          ...(manual ? { environmentSelection: "manual" as const } : {}),
          ...(group
            ? {
                group: currentThreadGroup(
                  group,
                  readThreadShells().filter(
                    (shell) => shell.environmentId === projectRef.environmentId,
                  ),
                ),
              }
            : {}),
        }),
      );
      // `handleNewThread` writes the draft at once and then waits for its page to open.
      const written = useComposerDraftStore.getState();
      const settled = await opening;
      if (settled._tag === "Failure") {
        return run("Failed to start a new thread", () => Promise.resolve(settled));
      }
      const opened = settled.value;
      if (opened === null) return false;
      const { draftId } = opened;
      if (!manual) {
        draftOverrides.release({ draftId, projectRef: openedRef, before, written });
        return true;
      }
      const claimed = draftOverrides.claim({
        draftId,
        projectRef: openedRef,
        before,
        written,
        selection,
      });
      if (!claimed && account !== undefined) {
        return warn(
          "The draft changed while it opened",
          `Pick ${account.label} in the draft itself`,
        );
      }
      return true;
    });

  const openFullDraft = (input: FullDraftHandoffInput) =>
    enqueueCompose(() =>
      executeFullDraftHandoff(
        {
          store: useComposerDraftStore,
          tracker: draftOverrides,
          hasContent: draftHasContent,
          handleNewThread,
          readProblem: readHandoffProblem,
        },
        input,
      ),
    );

  const openProjectPicker = () => openCommandPalette({ open: "new-thread-in" });

  const snoozeUntil = ({ ref }: CombThread, snoozedUntilIso: string) =>
    // Checks canSnooze itself, and its failure says why the thread cannot be snoozed.
    runTriage("snooze", () => snoozeThread(ref, snoozedUntilIso));
  const wake = ({ ref }: CombThread) => runTriage("wake", () => unsnoozeThread(ref));

  return {
    open: ({ ref }) =>
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
    composeTarget,
    openFullDraft,
    openProjectPicker,
    // The sidebar's settleAndAdvance would leave Comb for the next thread, so these act in place.
    toggleSettled: async (thread) => {
      const { ref, state } = thread;
      if (state === "settled") {
        return runTriage("un-settle", () => unsettleThread(ref));
      }
      // Settling turns off the server's auto-resume at reset.
      if (isLimitStopped(thread)) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Stopped on a usage limit",
            description: "Open this thread to resume at reset or settle it from the full thread",
          }),
        );
        return false;
      }
      return runTriage("settle", () => settleThread(ref));
    },
    toggleSnoozed: async (thread) => {
      if (thread.state === "snoozed") return wake(thread);
      const { environmentId } = thread.ref;
      const preset = resolveSnoozePresets(new Date(), timestampFormat, environmentId, m)[0];
      if (preset === undefined) {
        toastManager.add({ type: "warning", title: "No snooze times are set up" });
        return false;
      }
      return snoozeUntil(thread, preset.snoozedUntil);
    },
    snoozeUntil,
    wake,
    togglePinned: ({ ref, pinned }) =>
      void (pinned
        ? run("Failed to unpin thread", () => confirmAndUnpinThread(ref))
        : run("Failed to pin thread", () => pinThread(ref))),
    markRead,
    markUnread,
    markAllRead: (threads) => {
      const unread = threads.filter((thread) => thread.unread);
      if (unread.length === 0) return;
      unread.forEach(markRead);
      const undoable = unread.filter((thread) => {
        const shell = readThreadShell(thread.ref);
        return canMarkLatestRunUnread(shell?.latestRun, shell?.source);
      });
      // Nothing reports whether a visit was saved, so this says only what was asked for.
      const title = `Marking ${unread.length} as read`;
      if (undoable.length === 0) {
        toastManager.add(stackedThreadToast({ type: "info", title }));
        return;
      }
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "info",
          title,
          actionProps: {
            children: "Undo",
            onClick: () => {
              toastManager.close(toastId);
              undoable.forEach(markUnread);
            },
          },
        }),
      );
    },
  };
}

interface PendingCommand {
  readonly state: CombState;
  /** Null for a command that keeps its thread in place, and once it has been called. */
  advance: (() => void) | null;
}

/**
 * Holds one command per thread, since a second press while the first is on its way would undo it.
 * `advance` runs once: when the list shows the thread gone, or else when the command succeeds.
 */
export function useThreadCommands(threads: ReadonlyArray<CombThread>) {
  const pending = useRef(new Map<string, PendingCommand>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the router on once the thread store shows a settle or snooze, which is a round trip before its reply
  useEffect(() => {
    for (const [key, command] of pending.current) {
      const { advance } = command;
      if (advance === null) continue;
      const state = threads.find((each) => each.key === key)?.state;
      if (state === command.state || (state !== "settled" && state !== "snoozed")) continue;
      command.advance = null;
      advance();
    }
  }, [threads]);
  return {
    isThreadBusy: (key: string) => pending.current.has(key),
    runCommand: async (
      { key, state }: CombThread,
      command: () => Promise<boolean>,
      advance: (() => void) | null,
    ): Promise<void> => {
      const own: PendingCommand = { state, advance };
      pending.current.set(key, own);
      const done = await command().finally(() => pending.current.delete(key));
      if (done) own.advance?.();
    },
  };
}

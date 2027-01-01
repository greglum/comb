import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { resolveThreadAlertKinds } from "@t3tools/client-runtime/state/thread-alert-kinds";
import * as Option from "effect/Option";
import { useEffect, useSyncExternalStore } from "react";

import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import {
  createCombNotificationObserver,
  getGuestNotificationSequence,
  getCombNotifications,
  getUnreadNotificationCount,
  markVisited,
  recordEvents,
  subscribeCombNotifications,
  type CombNotificationItem,
} from "./combNotifications";

type Observer = ReturnType<typeof createCombNotificationObserver>;

// Kept while no sidebar is mounted, so the next one still reports what finished in between.
const observers = new Map<EnvironmentId, Observer>();

function createObserver(environmentId: EnvironmentId): Observer {
  return createCombNotificationObserver({
    environmentId,
    store: {
      recordEvents,
      markVisited,
      getGuestSequence: getGuestNotificationSequence,
    },
    now: () => Date.now(),
    notifyOnCompletion: () =>
      resolveThreadAlertKinds(getClientSettings().notificationsOnlyWhenNeeded).notifyOnCompletion,
    isHidden: (threadId) =>
      appAtomRegistry
        .get(environmentThreadShells.hiddenThreadKeysAtom)
        .has(threadKey({ environmentId, threadId })),
    projectName: (projectId) =>
      Option.getOrNull(
        appAtomRegistry.get(environmentShell.stateValueAtom(environmentId)).snapshot,
      )?.projects.find((project) => project.id === projectId)?.title ?? null,
  });
}

/** Feeds the environment's observer until the returned stop, which pauses it. */
function watchEnvironment(environmentId: EnvironmentId): () => void {
  const observer = observers.get(environmentId) ?? createObserver(environmentId);
  observers.set(environmentId, observer);
  const requestsAtom = environmentThreadShells.pendingSubagentRequestsAtom(environmentId);
  const { delegatedUnderParentAtom } = environmentThreadShells;
  let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
  const observe = () => {
    if (threads === null) return;
    observer.observe({
      threads,
      subagentRequests: appAtomRegistry.get(requestsAtom),
      delegatedUnderParent: appAtomRegistry.get(delegatedUnderParentAtom),
    });
  };
  const stops = [
    appAtomRegistry.subscribe(
      environmentShell.stateValueAtom(environmentId),
      (shell) => {
        const next =
          shell.status === "live" && Option.isSome(shell.snapshot)
            ? shell.snapshot.value.threads
            : null;
        if (next === threads) return;
        threads = next;
        if (next === null) observer.pause();
        else observe();
      },
      { immediate: true },
    ),
    appAtomRegistry.subscribe(requestsAtom, observe),
    appAtomRegistry.subscribe(delegatedUnderParentAtom, observe),
  ];
  return () => {
    for (const stop of stops) stop();
    observer.pause();
  };
}

function startCombNotifications(): () => void {
  const watched = new Map<EnvironmentId, () => void>();
  const sync = (environmentIds: ReadonlyArray<EnvironmentId>) => {
    const active = new Set(environmentIds);
    for (const [environmentId, stop] of watched) {
      if (active.has(environmentId)) continue;
      stop();
      watched.delete(environmentId);
    }
    for (const [environmentId, observer] of observers) {
      if (active.has(environmentId)) continue;
      observer.clear();
      observers.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
  };
  const unsubscribe = appAtomRegistry.subscribe(environmentSummaries.environmentIdsAtom, sync, {
    immediate: true,
  });
  return () => {
    unsubscribe();
    for (const stop of watched.values()) stop();
  };
}

let mounted = 0;
let stopNotifications: (() => void) | null = null;

/** Records what happens in every connected environment. Any number of mounts share one observer. */
export function useCombNotificationsObserver(): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows server pushes, which no handler sees
  useEffect(() => {
    mounted += 1;
    stopNotifications ??= startCombNotifications();
    return () => {
      mounted -= 1;
      if (mounted > 0) return;
      stopNotifications?.();
      stopNotifications = null;
    };
  }, []);
}

/** Newest first, history included; `isUnreadNotification` tells the two apart. */
export function useCombNotifications(): ReadonlyArray<CombNotificationItem> {
  return useSyncExternalStore(
    subscribeCombNotifications,
    getCombNotifications,
    getCombNotifications,
  );
}

export function useUnreadNotificationCount(): number {
  return useSyncExternalStore(
    subscribeCombNotifications,
    getUnreadNotificationCount,
    getUnreadNotificationCount,
  );
}

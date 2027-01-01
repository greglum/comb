/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";

import { readEnvironmentServerConfigLoaded, readThreadShell } from "../../state/entities";
import { readEnvironment } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import {
  threadTriagePermitted,
  useOrchestrationCommand,
} from "../../state/use-orchestration-command";
import type { ThreadShell } from "../../types";
import { useUiStateStore } from "../../uiStateStore";

export type SettleClaim = ReturnType<typeof ThreadUndo.begin>;

export interface SettledBatchEntry {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly claim: SettleClaim;
  readonly previousUnsettledAt: string | null;
}

export type BulkSettleOutcome =
  | {
      readonly ok: true;
      readonly claim: SettleClaim;
      readonly previousUnsettledAt: string | null;
    }
  | { readonly ok: false; readonly error: string };

export type BulkUndoOutcome =
  | { readonly status: "restored" }
  /** The user has already changed the thread, which wins over the batch. */
  | { readonly status: "skipped" }
  | { readonly status: "failed"; readonly retryEntry: SettledBatchEntry; readonly error: string };

/** What a batch needs from the app. Tests pass their own. */
export interface BulkSettleCommandAdapter {
  readonly readShell: (ref: ScopedThreadRef) => ThreadShell | null;
  readonly settle: (ref: ScopedThreadRef) => Promise<BulkSettleOutcome>;
  readonly undoSettledEntry: (entry: SettledBatchEntry) => Promise<BulkUndoOutcome>;
}

type Send<Input> = (target: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<AtomCommandResult<unknown, unknown>>;

export interface BulkSettleCommandDeps extends Pick<BulkSettleCommandAdapter, "readShell"> {
  readonly isConnected: (environmentId: EnvironmentId) => boolean;
  readonly isConfigLoaded: (environmentId: EnvironmentId) => boolean;
  readonly sendSettle: Send<{ readonly threadId: ThreadId }>;
  readonly sendUnsettle: Send<{
    readonly threadId: ThreadId;
    readonly reason: "user";
    readonly restoreUnsettledAt: string | null;
  }>;
  readonly markVisited: (key: string, visitedAt: string) => void;
  readonly describeError: (error: unknown) => string;
}

/**
 * Settles as `useThreadActions` does, but leaves the claim to the batch: the app's own notice
 * would expire it after five seconds.
 */
export function createBulkSettleCommandAdapter(
  deps: BulkSettleCommandDeps,
): BulkSettleCommandAdapter {
  /** Settle and unsettle queue on the device while offline, which a batch must not do. */
  const offlineProblem = (environmentId: EnvironmentId): string | null => {
    if (!deps.isConnected(environmentId)) return "Its environment is not connected";
    return deps.isConfigLoaded(environmentId) ? null : "Its environment is still loading";
  };
  /** The error text, or null once the server has accepted it. */
  const send = async (command: () => ReturnType<Send<never>>): Promise<string | null> => {
    const settled = await settlePromise(command);
    const result = settled._tag === "Success" ? settled.value : settled;
    if (isAtomCommandInterrupted(result)) return "The connection dropped before it answered";
    return result._tag === "Failure" ? deps.describeError(squashAtomCommandFailure(result)) : null;
  };

  return {
    readShell: deps.readShell,
    settle: async (ref) => {
      const { environmentId, threadId } = ref;
      const problem = offlineProblem(environmentId);
      if (problem !== null) return { ok: false, error: problem };
      const shell = deps.readShell(ref);
      if (shell === null) return { ok: false, error: "No longer available" };
      const now = new Date().toISOString();
      const [unsettle, ...placement] = ThreadUndo.planThreadUndo("settle", shell, { now });
      // Undo here only unsettles, so it could not give back a pin, a snooze or a manual place.
      if (unsettle.action !== "unsettle" || placement.length > 0) {
        return { ok: false, error: "Was pinned, snoozed or moved" };
      }
      const wokeAt = threadWokeAt(shell, { now });
      const key = scopedThreadKey(ref);
      ThreadUndo.invalidate("pin", key);
      ThreadUndo.invalidate("snooze", key);
      const claim = ThreadUndo.begin("settle", key);
      const error = await send(() => deps.sendSettle({ environmentId, input: { threadId } }));
      if (error !== null) {
        claim.finish();
        return { ok: false, error };
      }
      if (wokeAt !== null) deps.markVisited(key, wokeAt);
      return { ok: true, claim, previousUnsettledAt: unsettle.restoreUnsettledAt ?? null };
    },
    undoSettledEntry: async (entry) => {
      const { claim, ref, previousUnsettledAt } = entry;
      if (!claim.isCurrent()) return { status: "skipped" };
      const problem = offlineProblem(ref.environmentId);
      if (problem !== null) return { status: "failed", retryEntry: entry, error: problem };
      if (deps.readShell(ref)?.settledOverride !== "settled") {
        claim.finish();
        return { status: "skipped" };
      }
      // Not `unsettleThread`, which drops the claim first. Kept, it guards a retry: any other
      // action on the thread still ends it.
      const error = await send(() =>
        deps.sendUnsettle({
          environmentId: ref.environmentId,
          input: {
            threadId: ref.threadId,
            reason: "user",
            restoreUnsettledAt: previousUnsettledAt,
          },
        }),
      );
      if (error === null) {
        claim.finish();
        return { status: "restored" };
      }
      return claim.isCurrent()
        ? { status: "failed", retryEntry: entry, error }
        : { status: "skipped" };
    },
  };
}

export function useBulkSettleCommand(): BulkSettleCommandAdapter {
  const m = useMessages();
  const sendSettle = useOrchestrationCommand(
    threadEnvironment.settle,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const sendUnsettle = useOrchestrationCommand(
    threadEnvironment.unsettle,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const markVisited = useUiStateStore((state) => state.markThreadVisited);
  return createBulkSettleCommandAdapter({
    readShell: readThreadShell,
    isConnected: (environmentId) =>
      readEnvironment(environmentId)?.connection.phase === "connected",
    isConfigLoaded: readEnvironmentServerConfigLoaded,
    sendSettle,
    sendUnsettle,
    markVisited,
    describeError: (error) => thrownErrorMessage(error, m) ?? "An error occurred.",
  });
}

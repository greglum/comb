/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { ThreadShell } from "../../types";
import { isLimitStopped, shownState } from "../cuts";
import type { CombThread } from "../types";
import {
  cursorIndex,
  fallbackCursorAfterHide,
  rowAfter,
  threadAfter,
  threadKeyFromRowKey,
  type OutlineRow,
} from "./rows";

export const SEVEN_DAYS_MS = 7 * 86_400_000;

export function isSafeToBulkSettle(thread: CombThread): boolean {
  return (
    shownState(thread) === "quiet" &&
    !thread.unread &&
    !thread.pinned &&
    !isLimitStopped(thread) &&
    thread.runningSubagents === 0 &&
    thread.workingSince === null &&
    thread.snoozedUntil === null &&
    (thread.prSummary?.open ?? 0) === 0
  );
}

/** Settling clears a manual place in the list, so a thread that has one is left out. */
export function isShellSafeToBulkSettle(shell: ThreadShell | null): boolean {
  return shell !== null && shell.settledOverride !== "settled" && shell.activeOrderKey == null;
}

export type BulkSettleCohortId = "quiet7d" | "mergedPr" | "allEligible";

export const BULK_SETTLE_COHORTS: ReadonlyArray<{
  readonly id: BulkSettleCohortId;
  readonly label: string;
}> = [
  { id: "quiet7d", label: "Quiet for 7 days" },
  { id: "mergedPr", label: "Merged PRs" },
  { id: "allEligible", label: "All eligible" },
];

/** A thread can stand in several groups. The first place wins. */
export function dedupeThreadsByKey(threads: ReadonlyArray<CombThread>): ReadonlyArray<CombThread> {
  const seen = new Set<string>();
  return threads.filter(({ key }) => !seen.has(key) && seen.add(key));
}

type ThreadCheck = (thread: CombThread) => boolean;

type BulkSettleCohort = { readonly count: number; readonly threads: ReadonlyArray<CombThread> };

/** `isThreadEligible` adds what only the runtime knows, so the counts match what can settle. */
export function buildBulkSettleCohorts(
  threads: ReadonlyArray<CombThread>,
  now: number,
  isThreadEligible: ThreadCheck = () => true,
): Readonly<Record<BulkSettleCohortId, BulkSettleCohort>> {
  const all = dedupeThreadsByKey(threads).filter(
    (thread) => isSafeToBulkSettle(thread) && isThreadEligible(thread),
  );
  const cohort = (check: ThreadCheck): BulkSettleCohort => {
    const matching = all.filter(check);
    return { count: matching.length, threads: matching };
  };
  return {
    quiet7d: cohort((thread) => thread.activityAt <= now - SEVEN_DAYS_MS),
    mergedPr: cohort((thread) => (thread.prSummary?.merged ?? 0) > 0),
    allEligible: cohort(() => true),
  };
}

export interface BulkSettleCandidate {
  readonly key: string;
  readonly thread: CombThread;
  readonly activityAt: number;
  readonly isOpenThread: boolean;
}

export function snapshotCohortCandidates(
  threads: ReadonlyArray<CombThread>,
  openThreadKey: string | null,
): ReadonlyArray<BulkSettleCandidate> {
  return dedupeThreadsByKey(threads).map((thread) => ({
    key: thread.key,
    thread,
    activityAt: thread.activityAt,
    isOpenThread: thread.key === openThreadKey,
  }));
}

/** Only ever drops candidates, so nothing the user has not seen can join the batch. */
export function pruneFrozenCandidates(
  frozen: ReadonlyArray<BulkSettleCandidate>,
  liveByKey: ReadonlyMap<string, CombThread>,
  isRuntimeEligible: ThreadCheck = () => true,
): ReadonlyArray<BulkSettleCandidate> {
  return frozen.filter(({ key, activityAt }) => {
    const live = liveByKey.get(key);
    if (live?.activityAt !== activityAt) return false;
    return isSafeToBulkSettle(live) && isRuntimeEligible(live);
  });
}

export function revalidateCandidateBeforeDispatch(input: {
  readonly candidate: BulkSettleCandidate;
  readonly liveThread: CombThread | null | undefined;
  readonly shell: ThreadShell | null;
  readonly connected: boolean;
  readonly configLoaded: boolean;
  readonly inScope: boolean;
}): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const { candidate, liveThread, shell } = input;
  const no = (reason: string) => ({ ok: false, reason }) as const;
  if (liveThread == null || shell === null) return no("No longer available");
  if (!input.inScope) return no("No longer in this view");
  if (!input.connected) return no("Its environment is not connected");
  if (!input.configLoaded) return no("Its environment is still loading");
  if (liveThread.activityAt !== candidate.activityAt) return no("Has new activity");
  if (!isSafeToBulkSettle(liveThread) || !isShellSafeToBulkSettle(shell)) {
    return no("No longer eligible");
  }
  return { ok: true };
}

/** The open thread is left for the user to pick. */
export const defaultSelectedKeys = (
  candidates: ReadonlyArray<BulkSettleCandidate>,
): ReadonlySet<string> =>
  new Set(candidates.filter((each) => !each.isOpenThread).map((each) => each.key));

export interface BatchCursorRecovery {
  /** Null leaves the open thread alone. A null `key` in it goes Home. */
  readonly openThread: { readonly key: string | null } | null;
  /** Null leaves the cursor alone. */
  readonly cursor: { readonly key: string | null } | null;
}

/** Where to go after a batch. A place the user has moved away from since is left alone. */
export function planBatchCursorRecovery(input: {
  readonly rowsBefore: ReadonlyArray<OutlineRow>;
  readonly settledKeys: ReadonlySet<string>;
  readonly openThreadKeyBefore: string | null;
  readonly cursorKeyBefore: string | null;
  readonly currentOpenThreadKey: string | null;
  readonly currentCursorKey: string | null;
}): BatchCursorRecovery {
  const { rowsBefore, settledKeys, openThreadKeyBefore, cursorKeyBefore } = input;
  if (input.currentOpenThreadKey !== openThreadKeyBefore) return { openThread: null, cursor: null };
  const left = rowsBefore.filter((row) =>
    row.kind === "thread"
      ? !settledKeys.has(row.thread.key)
      : row.group.threads.some((thread) => !settledKeys.has(thread.key)),
  );
  // The cursor says which of the open thread's rows to go on from, but only when it is on one.
  const onOpenThread = threadKeyFromRowKey(cursorKeyBefore) === openThreadKeyBefore;
  const openAt = cursorIndex(
    rowsBefore,
    onOpenThread ? cursorKeyBefore : null,
    openThreadKeyBefore,
  );
  const openThread =
    openThreadKeyBefore !== null && settledKeys.has(openThreadKeyBefore)
      ? { key: threadAfter(openAt, rowsBefore, left) }
      : null;
  // On its own thread, whichever one is open. Without a cursor the keys are on the open thread.
  const from = cursorKeyBefore === null ? openAt : cursorIndex(rowsBefore, cursorKeyBefore, null);
  const at = rowsBefore[from];
  if (input.currentCursorKey !== cursorKeyBefore || at === undefined) {
    return { openThread, cursor: null };
  }
  if (at.kind === "group") {
    const stays = left.some((row) => row.key === at.key);
    return { openThread, cursor: stays ? null : { key: rowAfter(from, rowsBefore, left) } };
  }
  if (!settledKeys.has(at.thread.key)) return { openThread, cursor: null };
  const key =
    rowAfter(from, rowsBefore, left) ?? fallbackCursorAfterHide(left, at.thread.key, at.parent);
  return { openThread, cursor: { key } };
}

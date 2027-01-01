import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { PINNED_GROUP_KEY, type CombSlice, type CombSpot, type CombThread } from "../types";
import type { CombActions } from "../useCombActions";
import {
  buildBulkSettleCohorts,
  defaultSelectedKeys,
  isShellSafeToBulkSettle,
  planBatchCursorRecovery,
  pruneFrozenCandidates,
  revalidateCandidateBeforeDispatch,
  snapshotCohortCandidates,
  type BulkSettleCandidate,
  type BulkSettleCohortId,
} from "./bulkSettle";
import type { OutlineRow } from "./rows";
import {
  useBulkSettleCommand,
  type BulkSettleCommandAdapter,
  type BulkUndoOutcome,
  type SettledBatchEntry,
} from "./useBulkSettleCommand";

export const BATCH_CONCURRENCY = 4;

export interface BulkSettleFailure {
  readonly key: string;
  readonly title: string;
  readonly error: string;
}
interface FailedSettle extends BulkSettleFailure {
  readonly candidate: BulkSettleCandidate;
}
export interface BatchSettleReceipt {
  readonly id: number;
  readonly settled: ReadonlyArray<SettledBatchEntry>;
  /** Threads that changed before their turn came. */
  readonly skippedCount: number;
  readonly failures: ReadonlyArray<FailedSettle>;
  readonly undoing: boolean;
  readonly undoFailures: ReadonlyArray<BulkSettleFailure>;
}

/** The latest drawn threads. Null once Comb is closed, which stops what is left of a batch. */
export type ReadLive = () => {
  readonly byKey: ReadonlyMap<string, CombThread>;
  readonly inScope: (key: string) => boolean;
} | null;
type OnProgress = (completed: number) => void;
/** Whether an action outside the batch is still under way on the thread. */
type IsThreadBusy = (key: string) => boolean;
const THREAD_BUSY = "Another action is running on this thread";

/** `work` must not reject. Results keep the order of `items`. */
async function runPool<T, R>(
  items: ReadonlyArray<T>,
  work: (item: T) => Promise<R>,
  onProgress: OnProgress = () => {},
): Promise<ReadonlyArray<R>> {
  const results: R[] = [];
  let next = 0;
  let completed = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
      onProgress(++completed);
    }
  };
  await Promise.all(Array.from({ length: BATCH_CONCURRENCY }, worker));
  return results;
}
const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : "An error occurred.";

export async function runBulkSettleBatch(input: {
  readonly candidates: ReadonlyArray<BulkSettleCandidate>;
  readonly adapter: BulkSettleCommandAdapter;
  readonly readLive: ReadLive;
  readonly isThreadBusy?: IsThreadBusy | undefined;
  /** For a retry: a busy thread stays a failure, where a first try skips it. */
  readonly keepBusy?: boolean;
  readonly onProgress?: OnProgress | undefined;
}): Promise<Pick<BatchSettleReceipt, "settled" | "failures" | "skippedCount">> {
  const { candidates, adapter, readLive } = input;
  const settled: SettledBatchEntry[] = [];
  const failures: FailedSettle[] = [];
  const settleOne = async (candidate: BulkSettleCandidate) => {
    const { key, thread } = candidate;
    const { ref, title } = thread;
    try {
      const live = readLive();
      const check = revalidateCandidateBeforeDispatch({
        candidate,
        liveThread: live?.byKey.get(key),
        shell: adapter.readShell(ref),
        connected: adapter.isConnected(ref.environmentId),
        configLoaded: adapter.isConfigLoaded(ref.environmentId),
        inScope: live?.inScope(key) === true,
      });
      if (!check.ok) return;
      if (input.isThreadBusy?.(key)) {
        if (input.keepBusy) failures.push({ key, title, error: THREAD_BUSY, candidate });
        return;
      }
      const result = await adapter.settle(ref);
      if (result.ok) {
        const { claim, previousUnsettledAt } = result;
        settled.push({ key, ref, title, claim, previousUnsettledAt });
      } else failures.push({ key, title, error: result.error, candidate });
    } catch (error) {
      failures.push({ key, title, error: messageOf(error), candidate });
    }
  };
  await runPool(candidates, settleOne, input.onProgress);
  const skippedCount = candidates.length - settled.length - failures.length;
  return { settled, failures, skippedCount };
}

/** `remaining` holds the entries that can be tried again. */
export async function runBulkUndoBatch(input: {
  readonly entries: ReadonlyArray<SettledBatchEntry>;
  readonly adapter: BulkSettleCommandAdapter;
  readonly isThreadBusy?: IsThreadBusy | undefined;
  readonly onProgress?: OnProgress | undefined;
}) {
  const undoOne = async (entry: SettledBatchEntry): Promise<BulkUndoOutcome> => {
    const failed = (error: string) => ({ status: "failed", retryEntry: entry, error }) as const;
    // The claim is left as it is, so the undo can be tried again once that action is done.
    if (input.isThreadBusy?.(entry.key)) return failed(THREAD_BUSY);
    try {
      return await input.adapter.undoSettledEntry(entry);
    } catch (error) {
      return failed(messageOf(error));
    }
  };
  const outcomes = await runPool(input.entries, undoOne, input.onProgress);
  const failed = outcomes.filter((outcome) => outcome.status === "failed");
  return {
    remaining: failed.map(({ retryEntry }) => retryEntry),
    failures: failed.map(({ retryEntry: { key, title }, error }) => ({ key, title, error })),
  };
}

interface BulkSettleState {
  readonly running: {
    readonly kind: "settle" | "undo";
    readonly completed: number;
    readonly total: number;
  } | null;
  /** Threads of the running batch, which other actions must leave alone. */
  readonly activeKeys: ReadonlySet<string>;
  readonly receipts: ReadonlyArray<BatchSettleReceipt>;
}
const NO_KEYS: ReadonlySet<string> = new Set();

/** Holds the one running batch and every receipt, outside React so no change of layout drops them. */
export function createBulkSettleController() {
  let state: BulkSettleState = { running: null, activeKeys: NO_KEYS, receipts: [] };
  let nextId = 1;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<BulkSettleState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const find = (id: number) => state.receipts.find((receipt) => receipt.id === id);
  const patchReceipt = (id: number, patch: Partial<BatchSettleReceipt>) =>
    set({
      receipts: state.receipts.map((each) => (each.id === id ? { ...each, ...patch } : each)),
    });
  const dropReceipt = (id: number) =>
    set({ receipts: state.receipts.filter((each) => each.id !== id) });

  /** Takes the lock before the first await. Null when another batch has it. */
  const exclusive = async <T>(
    kind: "settle" | "undo",
    items: ReadonlyArray<{ readonly key: string }>,
    run: (onProgress: OnProgress) => Promise<T>,
  ): Promise<T | null> => {
    if (state.running !== null || items.length === 0) return null;
    const total = items.length;
    set({
      running: { kind, completed: 0, total },
      activeKeys: new Set(items.map(({ key }) => key)),
    });
    try {
      return await run((completed) => set({ running: { kind, completed, total } }));
    } finally {
      set({ running: null, activeKeys: NO_KEYS });
    }
  };
  type SettleContext = Pick<
    Parameters<typeof runBulkSettleBatch>[0],
    "adapter" | "readLive" | "isThreadBusy"
  >;

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getState: () => state,
    isBusy: (key: string) => state.activeKeys.has(key),
    settle: async (candidates: ReadonlyArray<BulkSettleCandidate>, context: SettleContext) => {
      const result = await exclusive("settle", candidates, (onProgress) =>
        runBulkSettleBatch({ ...context, candidates, onProgress }),
      );
      if (result === null) return null;
      const receipt = { id: nextId++, ...result, undoing: false, undoFailures: [] };
      set({ receipts: [...state.receipts, receipt] });
      return receipt;
    },
    /** Tries the failed threads of a receipt again, and adds what settles to that receipt. */
    retryFailedSettle: async (id: number, context: SettleContext) => {
      const candidates = find(id)?.failures.map(({ candidate }) => candidate) ?? [];
      const result = await exclusive("settle", candidates, (onProgress) =>
        runBulkSettleBatch({ ...context, candidates, keepBusy: true, onProgress }),
      );
      const last = find(id);
      if (result === null || last === undefined) return result;
      patchReceipt(id, {
        settled: [...last.settled, ...result.settled],
        failures: result.failures,
        skippedCount: last.skippedCount + result.skippedCount,
      });
      return result;
    },
    /** The receipt stays while anything in it is left to undo or to settle. */
    undoReceipt: async (
      id: number,
      context: Pick<SettleContext, "adapter" | "isThreadBusy">,
    ): Promise<void> => {
      const entries = find(id)?.settled ?? [];
      const result = await exclusive("undo", entries, (onProgress) => {
        patchReceipt(id, { undoing: true, undoFailures: [] });
        return runBulkUndoBatch({ ...context, entries, onProgress });
      });
      if (result === null) return;
      const { remaining, failures } = result;
      if (remaining.length === 0 && find(id)?.failures.length === 0) dropReceipt(id);
      else patchReceipt(id, { settled: remaining, undoFailures: failures, undoing: false });
    },
    /** Refused while a batch runs, since that batch still writes to its receipt. */
    dismissReceipt: (id: number) => {
      if (state.running !== null) return;
      for (const { claim } of find(id)?.settled ?? []) claim.finish();
      dropReceipt(id);
    },
  };
}
const controller = createBulkSettleController();

export type BulkSettleScope =
  | { readonly kind: "view"; readonly label: string }
  | { readonly kind: "group"; readonly groupKey: string; readonly label: string };
interface BatchOutlineSnapshot {
  readonly rows: ReadonlyArray<OutlineRow>;
  readonly openThreadKey: string | null;
  readonly cursorKey: string | null;
}
type PerCohort<T> = Readonly<Record<BulkSettleCohortId, T>>;
interface Review {
  readonly scope: BulkSettleScope;
  readonly cohort: BulkSettleCohortId;
  readonly frozen: PerCohort<ReadonlyArray<BulkSettleCandidate>>;
  readonly selected: PerCohort<ReadonlySet<string>>;
  readonly failures: ReadonlyArray<BulkSettleFailure>;
}
const perCohort = <T>(make: (id: BulkSettleCohortId) => T): PerCohort<T> => ({
  quiet7d: make("quiet7d"),
  mergedPr: make("mergedPr"),
  allEligible: make("allEligible"),
});

const NO_CANDIDATES = perCohort((): ReadonlyArray<BulkSettleCandidate> => []);
const byThreadKey = (threads: ReadonlyArray<CombThread>) =>
  new Map(threads.map((thread) => [thread.key, thread]));
/** Pinned holds none, since a pin says to keep the thread. */
const threadsIn = (slice: CombSlice, scope: BulkSettleScope): ReadonlyArray<CombThread> => {
  if (scope.kind === "view") return slice.threads;
  if (scope.groupKey === PINNED_GROUP_KEY) return [];
  return slice.groups.find((group) => group.key === scope.groupKey)?.threads ?? [];
};

export type BulkSettle = ReturnType<typeof useBulkSettle>;

/** Blocks direct row actions on threads owned by an active bulk settle or undo batch. */
export function guardActionsWhileBatchBusy(
  actions: CombActions,
  isBusy: (key: string) => boolean,
): CombActions {
  return {
    ...actions,
    togglePinned: (thread) => {
      if (!isBusy(thread.key)) actions.togglePinned(thread);
    },
    markRead: (thread) => {
      if (!isBusy(thread.key)) actions.markRead(thread);
    },
    markUnread: (thread) => {
      if (!isBusy(thread.key)) actions.markUnread(thread);
    },
    markAllRead: (threads) => actions.markAllRead(threads.filter((each) => !isBusy(each.key))),
  };
}

/** Filters out batch-owned unread threads before marking all read; otherwise runs `fallback`. */
export function runGuardedMarkAllRead(
  threads: ReadonlyArray<CombThread>,
  isBusy: (key: string) => boolean,
  actions: CombActions,
  fallback: () => void,
) {
  if (threads.some((each) => each.unread && isBusy(each.key))) {
    actions.markAllRead(threads.filter((each) => each.unread && !isBusy(each.key)));
    return;
  }
  fallback();
}

/** Call it above the outline, so the review and the move after a batch outlive the outline. */
export function useBulkSettle(input: {
  readonly data: { readonly threads: ReadonlyArray<CombThread>; readonly now: number };
  readonly slice: CombSlice;
  readonly rows: ReadonlyArray<OutlineRow>;
  readonly cursor: string | null;
  readonly setCursor: (key: string | null) => void;
  /** Where the router is going, which can be ahead of what is drawn. */
  readonly current: () => { readonly spot: CombSpot };
  readonly openThread: (key: string | null) => void;
  readonly isThreadBusy: IsThreadBusy;
}) {
  const { slice, current, isThreadBusy } = input;
  const { threads, now } = input.data;
  const adapter = useBulkSettleCommand();
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const shells = useQuietThreadShells();
  const { presentationById } = useEnvironments();
  const [review, setReview] = useState<Review | null>(null);
  // Results can come from anywhere, so a review ends with the view it was made of. Undo stays.
  const isSearching = slice.search !== undefined;
  const [searchSession, setSearchSession] = useState({ searching: isSearching, generation: 0 });
  if (isSearching !== searchSession.searching) {
    setSearchSession({
      searching: isSearching,
      generation: isSearching ? searchSession.generation + 1 : searchSession.generation,
    });
  }
  if (isSearching && review !== null) setReview(null);
  const byKey = byThreadKey(threads);
  const shellByKey = new Map(
    shells.map((shell) => [scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id)), shell]),
  );
  const canSettleNow = ({ key, ref }: CombThread) => {
    const machine = presentationById.get(ref.environmentId);
    return (
      machine?.connection.phase === "connected" &&
      machine.serverConfig !== null &&
      isShellSafeToBulkSettle(shellByKey.get(key) ?? null)
    );
  };
  const cohortsOf = (scope: BulkSettleScope) =>
    buildBulkSettleCohorts(threadsIn(slice, scope), now, canSettleNow);

  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks Comb mount lifetime so a batch stops once its threads are no longer followed
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /** Without a scope, for a retry: the user has already picked those very threads. */
  const readLive = useStableCallback(
    (scope: BulkSettleScope | null, startedGeneration: number | null) => {
      if (
        !mounted.current ||
        (scope !== null &&
          (isSearching ||
            (startedGeneration !== null && searchSession.generation !== startedGeneration)))
      ) {
        return null;
      }
      const keys = scope && new Set(threadsIn(slice, scope).map(({ key }) => key));
      return { byKey, inScope: (key: string) => keys === null || keys.has(key) };
    },
  );
  const readOutline = (): BatchOutlineSnapshot => ({
    rows: input.rows,
    openThreadKey: current().spot.thread,
    cursorKey: input.cursor,
  });
  /** Moves on once per batch, from the open thread or the row that it settled. */
  const complete = useStableCallback(
    (settled: ReadonlyArray<SettledBatchEntry>, before: BatchOutlineSnapshot) => {
      if (settled.length === 0 || !mounted.current) return;
      const next = planBatchCursorRecovery({
        rowsBefore: before.rows,
        settledKeys: new Set(settled.map(({ key }) => key)),
        openThreadKeyBefore: before.openThreadKey,
        cursorKeyBefore: before.cursorKey,
        currentOpenThreadKey: current().spot.thread,
        currentCursorKey: input.cursor,
      });
      if (next.openThread !== null) input.openThread(next.openThread.key);
      if (next.cursor !== null) input.setCursor(next.cursor.key);
    },
  );

  const candidates =
    review === null
      ? NO_CANDIDATES
      : perCohort((id) =>
          pruneFrozenCandidates(
            review.frozen[id],
            byThreadKey(threadsIn(slice, review.scope)),
            canSettleNow,
          ),
        );
  const shown = candidates[review?.cohort ?? "quiet7d"];
  const picked = shown.filter(({ key }) => review?.selected[review.cohort].has(key));

  /** Stable, since the dialog can still be pressed with an earlier render's while it closes. */
  const confirm = useStableCallback(async () => {
    if (review === null || isSearching) return;
    const before = readOutline();
    const startedGeneration = searchSession.generation;
    const result = await controller.settle(picked, {
      adapter,
      readLive: () => readLive(review.scope, startedGeneration),
      isThreadBusy,
    });
    if (result === null) return;
    complete(result.settled, before);
    const { failures } = result;
    // Only the review that started it; the user can have opened another one since.
    setReview((last) =>
      last?.frozen !== review.frozen ? last : failures.length === 0 ? null : { ...last, failures },
    );
  });
  const retryFailedSettle = async (id: number) => {
    const before = readOutline();
    const result = await controller.retryFailedSettle(id, {
      adapter,
      readLive: () => readLive(null, null),
      isThreadBusy,
    });
    if (result !== null) complete(result.settled, before);
  };

  return {
    ...state,
    /** For handlers. While drawing, read `activeKeys`, which redraws on a change. */
    isBusy: controller.isBusy,
    countEligible: (scope: BulkSettleScope) => cohortsOf(scope).allEligible.count,
    now,
    openScope: review?.scope ?? null,
    scopeSize: review === null ? 0 : threadsIn(slice, review.scope).length,
    cohort: review?.cohort ?? "quiet7d",
    counts: perCohort((id) => candidates[id].length),
    candidates: shown,
    selectedKeys: new Set(picked.map(({ key }) => key)) as ReadonlySet<string>,
    failures: review?.failures ?? [],
    openReview: (scope: BulkSettleScope) => {
      if (isSearching) return;
      const cohorts = cohortsOf(scope);
      const frozen = perCohort((id) =>
        snapshotCohortCandidates(cohorts[id].threads, current().spot.thread),
      );
      const selected = perCohort((id) => defaultSelectedKeys(frozen[id]));
      setReview({ scope, cohort: "quiet7d", frozen, selected, failures: [] });
    },
    closeReview: () => setReview(null),
    setCohort: (cohort: BulkSettleCohortId) => setReview((last) => last && { ...last, cohort }),
    setSelectedKeys: (keys: ReadonlySet<string>) =>
      setReview(
        (last) => last && { ...last, selected: { ...last.selected, [last.cohort]: new Set(keys) } },
      ),
    confirm,
    retryFailedSettle,
    guardMarkAllRead: (actions: CombActions, fallback: () => void) =>
      runGuardedMarkAllRead(slice.threads, controller.isBusy, actions, fallback),
    undoReceipt: (id: number) => controller.undoReceipt(id, { adapter, isThreadBusy }),
    dismissReceipt: controller.dismissReceipt,
  };
}

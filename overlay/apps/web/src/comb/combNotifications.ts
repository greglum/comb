/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
/**
 * What Comb tells the user happened in a thread, kept in `localStorage`. The store holds the
 * events; the observer turns raw thread rows into them, with the rules of
 * `ThreadNotificationCoordinator`. Read and dismissed here never touch the thread's own state, but
 * opening the thread, on any device, reads what happened in it.
 */
import {
  presentThreadShell,
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
} from "@t3tools/client-runtime/state/models";
import {
  effectiveSnoozed,
  hasUnseenPermissionDenial,
  hasUnseenRunFailure,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ThreadId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PendingRuntimeRequestSummary,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { monitorHoldsWakeCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { resolveBackgroundThreadRequest } from "../components/backgroundThreadAnnouncement";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  type ThreadNotificationObservation,
} from "../components/ThreadNotificationCoordinator.logic";
import { NO_PROJECT_LABEL } from "./labels";

export const COMB_NOTIFICATIONS_STORAGE_KEY = "t3comb:notifications:v1";
export const MAX_COMB_NOTIFICATIONS = 100;
export const MAX_SEEN_NOTIFICATIONS = 400;

const CombNotificationKind = Schema.Literals([
  "approval",
  "question",
  "action",
  "request",
  "failed",
  "limited",
  "permission_denied",
  "completed",
]);
export type CombNotificationKind = typeof CombNotificationKind.Type;

const CombNotificationItem = Schema.Struct({
  /** `${environmentId}:${threadId}:${kind}:${eventKey}`, the same in every tab and after a reload. */
  id: Schema.String,
  kind: CombNotificationKind,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  /** `${environmentId}:${threadId}` */
  threadKey: Schema.String,
  /**
   * The project when it happened, for a thread that is gone since. The thread's title is left out
   * on purpose: until one is generated it is the user's raw prompt, and this is stored.
   */
  projectName: Schema.String,
  /** Fixed wording only: agent text could hold secrets, and this is stored. */
  reason: Schema.NullOr(Schema.String),
  /** Epoch ms, like the two below. */
  occurredAt: Schema.Finite,
  readAt: Schema.NullOr(Schema.Finite),
  dismissedAt: Schema.NullOr(Schema.Finite),
});
export type CombNotificationItem = typeof CombNotificationItem.Type;
export type CombNotificationEvent = Omit<CombNotificationItem, "readAt" | "dismissedAt">;

interface SeenEvent {
  readonly id: string;
  readonly at: number;
}

interface NotificationState {
  readonly version: 1;
  /** Newest first. */
  readonly items: ReadonlyArray<CombNotificationItem>;
  /** Newest first. Outlives the items, so clearing them never brings an event back. */
  readonly seen: ReadonlyArray<SeenEvent>;
  /** Events this old were dropped from `seen`, and count as seen. */
  readonly seenThrough: number;
}

const EMPTY_STATE: NotificationState = { version: 1, items: [], seen: [], seenThrough: 0 };

const decodeItem = Schema.decodeUnknownOption(CombNotificationItem);
const isSeenEvent = Schema.is(Schema.Struct({ id: Schema.String, at: Schema.Finite }));

function decodeState(raw: string): NotificationState | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Predicate.isObject(value) || Reflect.get(value, "version") !== 1) return null;
  const list = (key: string): ReadonlyArray<unknown> => {
    const entries: unknown = Reflect.get(value, key);
    return Array.isArray(entries) ? entries : [];
  };
  const seenThrough: unknown = Reflect.get(value, "seenThrough");
  return {
    version: 1,
    items: list("items")
      .flatMap((item) => Option.toArray(decodeItem(item)))
      .slice(0, MAX_COMB_NOTIFICATIONS),
    seen: list("seen").filter(isSeenEvent).slice(0, MAX_SEEN_NOTIFICATIONS),
    seenThrough: typeof seenThrough === "number" && Number.isFinite(seenThrough) ? seenThrough : 0,
  };
}

/** Highest recorded guest-message sequence for a thread and run, across live items and seen history. */
function highestGuestSequence(state: NotificationState, threadKey: string, runId: string): number {
  const base = `${threadKey}:request:${runId}:request`;
  const prefix = `${base}:`;
  let highest = 0;
  for (const entry of [...state.seen, ...state.items]) {
    if (entry.id === base) {
      highest = Math.max(highest, 1);
    } else if (entry.id.startsWith(prefix)) {
      const parsed = Number(entry.id.slice(prefix.length));
      if (Number.isInteger(parsed) && parsed > highest) highest = parsed;
    }
  }
  return highest;
}

/** `guestEventKey` at the end of an id: the thread and run, then the message's number on it. */
const GUEST_EVENT_ID = /^(.+:request)(?::(\d+))?$/u;

/** A later guest message on the run was recorded, so this one is only still waiting. */
function isOlderGuestMessage(id: string, known: ReadonlySet<string>): boolean {
  const [, base, number = "1"] = GUEST_EVENT_ID.exec(id) ?? [];
  if (base === undefined) return false;
  for (const other of known) {
    const [, otherBase, otherNumber = "1"] = GUEST_EVENT_ID.exec(other) ?? [];
    if (otherBase === base && Number(otherNumber) > Number(number)) return true;
  }
  return false;
}

function addEvents(
  state: NotificationState,
  events: ReadonlyArray<CombNotificationEvent>,
): NotificationState {
  const known = new Set([...state.seen, ...state.items].map(({ id }) => id));
  const fresh = events.filter(({ id, kind, occurredAt }) => {
    if (kind === "request" && isOlderGuestMessage(id, known)) return false;
    if (known.has(id) || occurredAt <= state.seenThrough) return false;
    known.add(id);
    return true;
  });
  if (fresh.length === 0) return state;
  const seen = [...fresh.map(({ id, occurredAt }) => ({ id, at: occurredAt })), ...state.seen].sort(
    (left, right) => right.at - left.at,
  );
  return {
    version: 1,
    items: [
      ...fresh.map((event) => ({ ...event, readAt: null, dismissedAt: null })),
      ...state.items,
    ]
      .sort((left, right) => right.occurredAt - left.occurredAt)
      .slice(0, MAX_COMB_NOTIFICATIONS),
    seen: seen.slice(0, MAX_SEEN_NOTIFICATIONS),
    seenThrough: Math.max(state.seenThrough, seen[MAX_SEEN_NOTIFICATIONS]?.at ?? 0),
  };
}

const earliest = (left: number | null, right: number | null): number | null =>
  left === null || right === null ? (left ?? right) : Math.min(left, right);

/**
 * Joins what two tabs know, so neither undoes the other. An item leaves a tab only by being cleared
 * or pushed out by newer ones, so one that a tab has seen but no longer holds stays gone.
 * Ties keep the order of `stored`, so tabs that merge each other's writes settle on one state.
 */
function mergeStates(stored: NotificationState, memory: NotificationState): NotificationState {
  const seenAt = new Map(stored.seen.map(({ id, at }) => [id, at]));
  const storedIds = new Set(seenAt.keys());
  const memoryIds = new Set(memory.seen.map(({ id }) => id));
  for (const { id, at } of memory.seen) seenAt.set(id, Math.max(at, seenAt.get(id) ?? at));
  const seen = [...seenAt].map(([id, at]) => ({ id, at })).sort((a, b) => b.at - a.at);

  const memoryItems = new Map(memory.items.map((item) => [item.id, item]));
  const items: CombNotificationItem[] = [];
  for (const item of stored.items) {
    const other = memoryItems.get(item.id);
    memoryItems.delete(item.id);
    if (other !== undefined) {
      items.push({
        ...item,
        readAt: earliest(item.readAt, other.readAt),
        dismissedAt: earliest(item.dismissedAt, other.dismissedAt),
      });
    } else if (!memoryIds.has(item.id) && item.occurredAt > memory.seenThrough) items.push(item);
  }
  for (const item of memoryItems.values()) {
    if (!storedIds.has(item.id) && item.occurredAt > stored.seenThrough) items.push(item);
  }
  return {
    version: 1,
    items: items.sort((a, b) => b.occurredAt - a.occurredAt).slice(0, MAX_COMB_NOTIFICATIONS),
    seen: seen.slice(0, MAX_SEEN_NOTIFICATIONS),
    seenThrough: Math.max(
      stored.seenThrough,
      memory.seenThrough,
      seen[MAX_SEEN_NOTIFICATIONS]?.at ?? 0,
    ),
  };
}

/** Neither read nor dismissed. Everything else is history. */
export const isUnreadNotification = (item: CombNotificationItem): boolean =>
  item.readAt === null && item.dismissedAt === null;

/** `getStorage` may throw or return a storage that refuses writes; the events then last a session. */
export function createCombNotificationStore(options: {
  readonly getStorage: () => Pick<Storage, "getItem" | "setItem">;
  readonly now: () => number;
}) {
  const listeners = new Set<() => void>();
  let snapshot = EMPTY_STATE;
  let unread = 0;
  /** The stored text that `snapshot` already includes. */
  let snapshotRaw: string | null = null;

  const adopt = (state: NotificationState) => {
    snapshot = state;
    unread = state.items.filter(isUnreadNotification).length;
  };
  const readRaw = (): string | null => {
    try {
      return options.getStorage().getItem(COMB_NOTIFICATIONS_STORAGE_KEY);
    } catch {
      return null;
    }
  };
  /**
   * Merges what other tabs wrote, applies the change, and writes only what storage lacks. Missing
   * or broken storage never empties the snapshot, and a refused write is made up by the next one.
   */
  const update = (change: (state: NotificationState) => NotificationState) => {
    const before = snapshot;
    const raw = readRaw();
    const stored = raw === null || raw === snapshotRaw ? null : decodeState(raw);
    const merged = stored === null ? snapshot : mergeStates(stored, snapshot);
    const next = change(merged);
    if (stored !== null) snapshotRaw = raw;
    if (next === before) return;
    adopt(next);
    const nextRaw = JSON.stringify(next);
    if (nextRaw !== raw) {
      try {
        options.getStorage().setItem(COMB_NOTIFICATIONS_STORAGE_KEY, nextRaw);
        snapshotRaw = nextRaw;
      } catch {
        // The events last for the session.
      }
    }
    for (const listener of listeners) listener();
  };
  const refresh = () => update((state) => state);

  // Only here and in `update`: React reads the snapshot during render, which must change nothing.
  const initialRaw = readRaw();
  const initial = initialRaw === null ? null : decodeState(initialRaw);
  if (initial !== null) {
    adopt(initial);
    // Text that decodes to something else, like an old one with titles, is rewritten on `refresh`.
    if (JSON.stringify(initial) === initialRaw) snapshotRaw = initialRaw;
  }

  const updateItems = (change: (item: CombNotificationItem) => CombNotificationItem) =>
    update((state) => {
      const items = state.items.map(change);
      return items.every((item, index) => item === state.items[index])
        ? state
        : { ...state, items };
    });
  const recordEvents = (events: ReadonlyArray<CombNotificationEvent>) => {
    if (events.length > 0) update((state) => addEvents(state, events));
  };

  return {
    /** Newest first; the same array until something changes. */
    getItems: () => snapshot.items,
    getUnreadCount: () => unread,
    getGuestSequence: (threadKey: string, runId: string) =>
      highestGuestSequence(snapshot, threadKey, runId),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      // Nothing listened to other tabs before the first subscriber.
      if (listeners.size === 1) refresh();
      return () => {
        listeners.delete(listener);
      };
    },
    /** For the `storage` event, which only other tabs' writes fire. */
    refresh,
    /** Adds the events that were never recorded before. */
    recordEvents,
    markRead: (id: string) => {
      const readAt = options.now();
      updateItems((item) => (item.id === id && item.readAt === null ? { ...item, readAt } : item));
    },
    dismiss: (id: string) => {
      const dismissedAt = options.now();
      updateItems((item) =>
        item.id === id && item.dismissedAt === null ? { ...item, dismissedAt } : item,
      );
    },
    markAllRead: () => {
      const readAt = options.now();
      updateItems((item) => (isUnreadNotification(item) ? { ...item, readAt } : item));
    },
    /** Opening a thread shows what happened in it until then. Takes the last visits by thread key. */
    markVisited: (visits: ReadonlyMap<string, number>) => {
      const isSeen = (item: CombNotificationItem) =>
        isUnreadNotification(item) && item.occurredAt <= (visits.get(item.threadKey) ?? -Infinity);
      if (!snapshot.items.some(isSeen)) return;
      const readAt = options.now();
      updateItems((item) => (isSeen(item) ? { ...item, readAt } : item));
    },
    /** Drops every item, unread ones too, and remembers that they were seen. */
    clearHistory: () =>
      update((state) => (state.items.length === 0 ? state : { ...state, items: [] })),
  };
}

export type CombNotificationStore = ReturnType<typeof createCombNotificationStore>;

const store = createCombNotificationStore({
  getStorage: () => window.localStorage,
  now: () => Date.now(),
});

const onStorage = (event: StorageEvent) => {
  if (event.key === COMB_NOTIFICATIONS_STORAGE_KEY) store.refresh();
};
let storageListeners = 0;

export function subscribeCombNotifications(listener: () => void): () => void {
  if (storageListeners === 0) window.addEventListener("storage", onStorage);
  storageListeners += 1;
  const unsubscribe = store.subscribe(listener);
  return () => {
    unsubscribe();
    storageListeners -= 1;
    if (storageListeners === 0) window.removeEventListener("storage", onStorage);
  };
}

export const {
  getItems: getCombNotifications,
  getUnreadCount: getUnreadNotificationCount,
  getGuestSequence: getGuestNotificationSequence,
  recordEvents,
  markRead,
  dismiss,
  markAllRead,
  markVisited,
  clearHistory,
} = store;

const ATTENTION_KINDS: Partial<Record<ThreadListStatus, CombNotificationKind>> = {
  approval: "approval",
  input: "question",
  action: "action",
  request: "request",
  failed: "failed",
  limited: "limited",
};

type RequestSummary = OrchestrationV2PendingRuntimeRequestSummary;

const APPROVAL_REASONS: Partial<Record<RequestSummary["kind"], string>> = {
  command: "Wants to run a command",
  "file-read": "Wants to read a file",
  "file-change": "Wants to change files",
  permission: "Wants a permission",
};

const FAILURE_REASONS: Partial<
  Record<NonNullable<OrchestrationV2ThreadShell["lastErrorClass"]>, string>
> = {
  provider_error: "The provider reported an error",
  transport_error: "Lost the connection to the provider",
  permission_error: "The provider refused access",
};

function reasonOf(
  kind: CombNotificationKind,
  thread: OrchestrationV2ThreadShell,
  ask: Ask | null,
): string | null {
  switch (kind) {
    case "approval":
      return (ask?.kind && APPROVAL_REASONS[ask.kind]) ?? "Wants your approval";
    case "question":
      return "Asked you a question";
    case "action":
      return "Needs you to do something";
    case "request":
      return "A guest sent a message";
    case "failed":
      return (
        (thread.lastErrorClass && FAILURE_REASONS[thread.lastErrorClass]) ?? "Stopped with an error"
      );
    case "limited":
      return "Usage limit reached";
    case "permission_denied":
      return "Ended on blocked tool calls";
    case "completed":
      return null;
  }
}

interface ObservedThread extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly kind: CombNotificationKind | null;
  readonly childRequest: RequestSummary | null;
  /** What `attention` waits on, when the row names it: a request, or a dated wait on the user. */
  readonly ask: Ask | null;
  readonly guest: GuestMessages;
}

/** The row only counts waiting guest messages, so a new one shows as a rise in that count. */
interface GuestMessages {
  readonly waiting: number;
  /** The run the newest message arrived on, and how many are known to have arrived on it. */
  readonly runId: string;
  readonly arrived: number;
}

/** The working run owns what waits without an id; a queued message only becomes the latest one. */
const waitingRunId = (raw: OrchestrationV2ThreadShell): string =>
  raw.activeRunId ?? raw.latestRunId ?? "none";

function guestMessagesOf(
  raw: OrchestrationV2ThreadShell,
  prior: GuestMessages | undefined,
  recordedForRun: (runId: string) => number,
): GuestMessages {
  const waiting = raw.pendingGuestMessageCount ?? 0;
  if (prior !== undefined && waiting <= prior.waiting) return { ...prior, waiting };
  const runId = waitingRunId(raw);
  const arrived =
    prior?.runId === runId
      ? prior.arrived + waiting - prior.waiting
      : Math.max(recordedForRun(runId), waiting);
  return { waiting, runId, arrived };
}

const guestEventKey = ({ runId, arrived }: GuestMessages): string =>
  arrived > 1 ? `${runId}:request:${arrived}` : `${runId}:request`;

interface Ask {
  readonly id: string;
  readonly at: number;
  readonly kind: RequestSummary["kind"] | null;
}

const askOf = ({ id, createdAt, kind }: RequestSummary): Ask => ({
  id,
  at: createdAt.epochMilliseconds,
  kind,
});

const requestKindOf = (request: RequestSummary): PendingSubagentRequest | null =>
  request.kind === "user_input"
    ? "user_input"
    : request.kind === "auth_refresh"
      ? null
      : "approval";

/** A parent's row names a subagent's request by kind only, so its id comes from the subagent's row. */
function newestDescendantRequest(
  threads: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
  ancestorId: ThreadId,
  kind: PendingSubagentRequest,
): RequestSummary | null {
  let newest: RequestSummary | null = null;
  for (const thread of threads.values()) {
    const request = thread.pendingRuntimeRequest;
    if (request === null || requestKindOf(request) !== kind) continue;
    if (
      newest !== null &&
      newest.createdAt.epochMilliseconds >= request.createdAt.epochMilliseconds
    )
      continue;
    const climbed = new Set<ThreadId>([thread.id]);
    let { lineage } = thread;
    while (
      (lineage.relationshipToParent === "subagent" || lineage.sideChat === true) &&
      lineage.parentThreadId !== null &&
      !climbed.has(lineage.parentThreadId)
    ) {
      if (lineage.parentThreadId === ancestorId) {
        newest = request;
        break;
      }
      climbed.add(lineage.parentThreadId);
      const parent = threads.get(lineage.parentThreadId);
      if (parent === undefined) break;
      lineage = parent.lineage;
    }
  }
  return newest;
}

function observeThread(
  environmentId: EnvironmentId,
  raw: OrchestrationV2ThreadShell,
  subagentRequest: PendingSubagentRequest | null,
  childRequest: RequestSummary | null,
  priorGuest: GuestMessages | undefined,
  recordedForRun: (runId: string) => number,
): ObservedThread {
  const sideChat = raw.lineage.sideChat === true;
  const thread = presentThreadShell(environmentId, raw, subagentRequest);
  // A waiting guest must not hide a side chat's result.
  let status = resolveThreadListStatus(
    sideChat ? { ...thread, pendingGuestMessageCount: 0 } : thread,
  );
  if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
  // A side chat's requests notify through its parent.
  const kind =
    sideChat && status !== "failed" && status !== "limited"
      ? null
      : (ATTENTION_KINDS[status] ?? null);
  let ask: Ask | null = null;
  if (kind === "approval" || kind === "question") {
    const ownRequest = resolveBackgroundThreadRequest(thread).requestId !== null;
    const request = ownRequest ? raw.pendingRuntimeRequest : childRequest;
    ask = request && askOf(request);
  } else if (kind === "action" && thread.pendingUserInputAt) {
    const at = Date.parse(thread.pendingUserInputAt);
    if (Number.isFinite(at)) ask = { id: `asked-${at}`, at, kind: null };
  }
  const guest = guestMessagesOf(raw, priorGuest, recordedForRun);
  const waiting = kind !== null && kind !== "failed" && kind !== "limited";
  // A queued message becomes the latest run while a request waits, so only an ending names its run.
  const attention =
    kind === null
      ? null
      : waiting
        ? `${kind}:${kind === "request" ? guestEventKey(guest) : (ask?.id ?? "")}`
        : `${kind}:${thread.latestRun?.runId ?? ""}`;
  const settled =
    status === "ready" &&
    thread.latestRun?.status === "completed" &&
    (hasUnseenPermissionDenial(thread) || !monitorHoldsWakeCompletion(raw));
  const completedAt = Date.parse(thread.latestRun?.completedAt ?? "");
  return {
    raw,
    subagentRequest,
    thread,
    kind,
    childRequest,
    ask,
    guest,
    attention,
    requestId: ask?.id ?? null,
    settled,
    completedAt: settled && Number.isFinite(completedAt) ? completedAt : null,
    backgroundWake: raw.latestRunBackgroundWake === true,
  };
}

/** What still asks for the user on a thread seen for the first time, unless it was opened since. */
function outstandingKind(state: ObservedThread, now: number): CombNotificationKind | null {
  const { raw, thread, kind, ask } = state;
  if (
    thread.archivedAt !== null ||
    raw.lineage.sideChat === true ||
    thread.settledOverride === "settled" ||
    effectiveSnoozed(thread, { now: new Date(now).toISOString() })
  ) {
    return null;
  }
  if (kind === null) {
    const silent = raw.latestRunStopRequested === true || raw.latestRunQuiet === true;
    return state.settled && !silent && hasUnseenPermissionDenial(thread)
      ? "permission_denied"
      : null;
  }
  if (kind === "failed" || kind === "limited") {
    // A runtime failure without a failed run has nothing to date it, so it stays.
    return thread.latestRun?.status !== "failed" || hasUnseenRunFailure(thread) ? kind : null;
  }
  return ask !== null && Date.parse(thread.lastVisitedAt ?? "") >= ask.at ? null : kind;
}

/**
 * An event that nothing dates counts from the update that brought it. One found later, on a page
 * load or a reconnect, counts from its run's start instead: `updatedAt` has moved on by then, and
 * would carry a cleared event past `seenThrough` once its id is dropped from `seen`.
 */
function occurredAtOf(state: ObservedThread, live: boolean): number {
  const { ask, kind, raw } = state;
  if (ask !== null) return ask.at;
  const waiting = kind !== null && kind !== "failed" && kind !== "limited";
  const endedAt = waiting ? null : raw.latestRunCompletedAt;
  if (endedAt) return endedAt.epochMilliseconds;
  if (live) return raw.updatedAt.epochMilliseconds;
  // The request time belongs to the latest run, which can be a message queued behind the active one.
  const ownRun = raw.activeRunId === null || raw.activeRunId === raw.latestRunId;
  return ((ownRun ? raw.latestRunRequestedAt : null) ?? raw.createdAt).epochMilliseconds;
}

export interface CombThreadSnapshot {
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly subagentRequests: ReadonlyMap<ThreadId, PendingSubagentRequest>;
  /** By the app's own `threadKey`, not this file's. */
  readonly delegatedUnderParent: ReadonlySet<string>;
}

/** Watches one environment's thread rows. Feed it live snapshots only, and pause it between them. */
export function createCombNotificationObserver(options: {
  readonly environmentId: EnvironmentId;
  readonly store: Pick<CombNotificationStore, "recordEvents" | "getGuestSequence" | "markVisited">;
  readonly now: () => number;
  /** False while the user wants alerts only when needed. */
  readonly notifyOnCompletion: () => boolean;
  /** Whether a tag filter hides the thread. */
  readonly isHidden: (threadId: ThreadId) => boolean;
  readonly projectName: (projectId: ProjectId) => string | null;
}) {
  const { environmentId } = options;
  let previous = new Map<ThreadId, ObservedThread>();
  let paused = false;
  /** Whether the snapshot being observed directly follows the one before it. */
  let live = false;
  /** Collects one snapshot's events for a single write; null between snapshots. */
  let batch: CombNotificationEvent[] | null = null;

  const eventOf = (
    kind: CombNotificationKind,
    state: ObservedThread,
    arrivedLive: boolean,
  ): CombNotificationEvent | null => {
    const { ask, raw, thread } = state;
    const key = `${environmentId}:${thread.id}`;
    if (options.isHidden(thread.id)) return null;
    const waiting = kind === "approval" || kind === "question" || kind === "action";
    const runId = waiting ? waitingRunId(raw) : (raw.latestRunId ?? "none");
    const eventKey =
      kind === "request" ? guestEventKey(state.guest) : (ask?.id ?? `${runId}:${kind}`);
    return {
      id: `${key}:${kind}:${eventKey}`,
      kind,
      environmentId,
      threadId: thread.id,
      threadKey: key,
      projectName: options.projectName(thread.projectId) ?? NO_PROJECT_LABEL,
      reason: reasonOf(kind, raw, ask),
      occurredAt: occurredAtOf(state, arrivedLive),
    };
  };

  const markVisited = (states: ReadonlyArray<ObservedThread>) =>
    options.store.markVisited(
      new Map(
        states.map(({ thread }) => [
          `${environmentId}:${thread.id}`,
          Date.parse(thread.lastVisitedAt ?? ""),
        ]),
      ),
    );

  const gate = createThreadNotificationGate<ThreadId>((threadId, gateKind) => {
    const state = previous.get(threadId);
    if (state === undefined) return;
    const kind =
      gateKind === "input"
        ? state.kind
        : hasUnseenPermissionDenial(state.thread)
          ? "permission_denied"
          : "completed";
    if (kind === null || (kind === "completed" && !options.notifyOnCompletion())) return;
    const event = eventOf(kind, state, live);
    if (event === null) return;
    if (batch !== null) {
      batch.push(event);
      return;
    }
    options.store.recordEvents([event]);
    markVisited([state]);
  });

  return {
    observe({ threads, subagentRequests, delegatedUnderParent }: CombThreadSnapshot): void {
      const next = new Map<ThreadId, ObservedThread>();
      const changed: Array<[ObservedThread | undefined, ObservedThread]> = [];
      const byId = new Map(
        subagentRequests.size === 0 ? [] : threads.map((thread) => [thread.id, thread] as const),
      );
      for (const raw of threads) {
        if (
          raw.lineage.sideChat !== true &&
          isShownUnderParent({ environmentId, threadId: raw.id }, raw.lineage, delegatedUnderParent)
        ) {
          continue;
        }
        const prior = previous.get(raw.id);
        const subagentRequest = subagentRequests.get(raw.id) ?? null;
        const childRequest =
          subagentRequest === null ? null : newestDescendantRequest(byId, raw.id, subagentRequest);
        if (
          !paused &&
          prior?.raw === raw &&
          prior.subagentRequest === subagentRequest &&
          prior.childRequest === childRequest
        ) {
          next.set(raw.id, prior);
          continue;
        }
        const key = `${environmentId}:${raw.id}`;
        const state = observeThread(
          environmentId,
          raw,
          subagentRequest,
          childRequest,
          prior?.guest,
          (runId) => options.store.getGuestSequence(key, runId),
        );
        next.set(raw.id, state);
        changed.push([prior, state]);
      }
      live = !paused;
      paused = false;
      previous = next;
      gate.retain(new Set(next.keys()));
      if (changed.length === 0) return;
      const now = options.now();
      const seeds: CombNotificationEvent[] = [];
      const events: CombNotificationEvent[] = [];
      batch = events;
      for (const [prior, state] of changed) {
        gate.observe(state.thread.id, prior, state, {
          archived: state.thread.archivedAt !== null,
          quiet: state.raw.latestRunStopRequested === true || state.raw.latestRunQuiet === true,
          snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
        });
        if (prior !== undefined) continue;
        const kind = outstandingKind(state, now);
        const seed = kind === null ? null : eventOf(kind, state, false);
        if (seed !== null) seeds.push(seed);
      }
      batch = null;
      options.store.recordEvents(seeds);
      options.store.recordEvents(events);
      markVisited(changed.map(([, state]) => state));
    },
    /** While the rows are stale. What changed meanwhile is caught by the next `observe`. */
    pause(): void {
      paused = true;
      gate.pause();
    },
    clear(): void {
      previous = new Map();
      gate.clear();
    },
  };
}

import { isPinnedGroup } from "../cuts";
import type { GroupExpansion } from "../combSettings";
import {
  LIVE_STATES,
  type CombGroup,
  type CombSlice,
  type CombState,
  type CombThread,
} from "../types";

/** Where a row stands in the block around the project that holds the open thread. */
export type ActiveFramePosition = "header" | "middle" | "last" | "only";

interface RowPlace {
  readonly key: string;
  /** Depth in the tree, from 1. */
  readonly level: 1 | 2;
  /** Place among its siblings, from 1, and how many there are. */
  readonly position: number;
  readonly siblings: number;
  /** Null outside that block. */
  readonly framePosition: ActiveFramePosition | null;
}
export interface GroupRow extends RowPlace {
  readonly kind: "group";
  readonly group: CombGroup;
  readonly open: boolean;
}
export interface ThreadRow extends RowPlace {
  readonly kind: "thread";
  readonly thread: CombThread;
  /** The heading it is drawn under. */
  readonly parent: string | null;
}
export type OutlineRow = GroupRow | ThreadRow;

/** Threads in these states stand in the inbox by themselves, since their marks say the state. */
const LIVE: ReadonlySet<CombState> = new Set(LIVE_STATES);
const RECENT: ReadonlySet<string> = new Set(["hour", "today", "yesterday"]);

/** The groups without Pinned, which must not change how the others open by default. */
const ordinaryGroups = (slice: CombSlice) => slice.groups.filter((group) => !isPinnedGroup(group));

const isLive = (group: CombGroup) => LIVE_STATES.some((state) => group.counts[state] > 0);

/** Whether a group stands open until the user says otherwise. */
export function defaultGroupOpen(slice: CombSlice, group: CombGroup): boolean {
  if (isPinnedGroup(group)) return true;
  const ordinary = ordinaryGroups(slice);
  if (ordinary.length === 1) return true;
  if (group.dimension === "state") return false;
  if (group.dimension === "recency") return RECENT.has(group.key) || group === ordinary[0];
  return isLive(group) || (group === ordinary[0] && !ordinary.some(isLive));
}

function framePositionAt(index: number, count: number): ActiveFramePosition {
  if (count === 1) return "only";
  if (index === 0) return "header";
  return index === count - 1 ? "last" : "middle";
}

const threadKey = (group: CombGroup, thread: CombThread) => JSON.stringify([group.key, thread.key]);

/** Search results in their own order, under no heading. */
const searchRows = (threads: ReadonlyArray<CombThread>): ReadonlyArray<ThreadRow> =>
  threads.map((thread, index) => ({
    kind: "thread",
    key: JSON.stringify(["~search", thread.key]),
    level: 1,
    position: index + 1,
    siblings: threads.length,
    framePosition: null,
    thread,
    parent: null,
  }));

/**
 * The outline as the flat list of rows on screen. `expansion` holds the user's explicit choices.
 * While `narrowed`, every group stands open by default, so no match is hidden.
 */
export function outlineRows(
  slice: CombSlice,
  input: {
    readonly expansion?: GroupExpansion | undefined;
    readonly narrowed: boolean;
    readonly openThread: string | null;
  },
): ReadonlyArray<OutlineRow> {
  if (slice.search !== undefined) return searchRows(slice.threads);
  const byState = slice.cut.groupBy[0] === "state";
  const ordinary = ordinaryGroups(slice);
  const isBare = (group: CombGroup) =>
    byState && !isPinnedGroup(group) && (LIVE.has(group.sample.state) || ordinary.length === 1);
  const { expansion, narrowed } = input;
  const overrides = new Map(expansion?.overrides);
  const isOpen = (group: CombGroup) => {
    if (isBare(group)) return true;
    return (
      overrides.get(group.key) ?? expansion?.default ?? (narrowed || defaultGroupOpen(slice, group))
    );
  };
  const holdsOpen = (group: CombGroup) =>
    group.threads.some((thread) => thread.key === input.openThread);
  // The open thread stays in sight under a closed heading, once.
  const shelter = slice.groups.some((group) => isOpen(group) && holdsOpen(group))
    ? null
    : (slice.groups.find(holdsOpen) ?? null);

  const bareThreads = slice.groups.filter(isBare).flatMap((group) => group.threads).length;
  const topCount =
    bareThreads +
    slice.groups.filter((group) => !isBare(group)).length +
    // A closed heading has no children, so the thread under one counts as its sibling.
    (shelter === null ? 0 : 1);
  const rows: OutlineRow[] = [];
  let top = 0;
  for (const group of slice.groups) {
    const bare = isBare(group);
    const open = isOpen(group);
    const shown = open
      ? group.threads
      : group === shelter
        ? group.threads.filter((thread) => thread.key === input.openThread)
        : [];
    const heading = bare ? 0 : 1;
    // Reads the drawn rows, since the open thread of a project can stand under Pinned instead.
    const framed =
      group.dimension === "project" &&
      !isPinnedGroup(group) &&
      shown.some((thread) => thread.key === input.openThread);
    const frameAt = (index: number) =>
      framed ? framePositionAt(index, heading + shown.length) : null;
    if (!bare) {
      top += 1;
      rows.push({
        kind: "group",
        key: group.key,
        level: 1,
        position: top,
        siblings: topCount,
        framePosition: frameAt(0),
        group,
        open,
      });
    }
    for (const [index, thread] of shown.entries()) {
      const child = open && !bare;
      if (!child) top += 1;
      rows.push({
        kind: "thread",
        key: threadKey(group, thread),
        level: child ? 2 : 1,
        position: child ? index + 1 : top,
        siblings: child ? shown.length : topCount,
        framePosition: frameAt(heading + index),
        thread,
        parent: bare ? null : group.key,
      });
    }
  }
  return rows;
}

/** Whether live threads under no heading start here, right after a group, with nothing else to say so. */
export function startsBareRun(rows: ReadonlyArray<OutlineRow>, index: number): boolean {
  const row = rows[index];
  const prev = rows[index - 1];
  if (row === undefined || prev === undefined) return false;
  return (
    row.kind === "thread" &&
    row.parent === null &&
    LIVE.has(row.thread.state) &&
    (prev.kind === "group" || prev.parent !== null)
  );
}

/** The group and thread a thread row's key names. Null for a heading's key, which is a bare one. */
function parseRowKey(key: string | null): readonly [string, string] | null {
  if (key === null) return null;
  try {
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || parts.length !== 2) return null;
    const [group, thread] = parts as ReadonlyArray<unknown>;
    return typeof group === "string" && typeof thread === "string" ? [group, thread] : null;
  } catch {
    return null;
  }
}

export function threadKeyFromRowKey(key: string | null): string | null {
  return parseRowKey(key)?.[1] ?? null;
}

/** A thread can stand in several groups. The row under `preferredParent` wins, else the first. */
export function findRowKeyForThread(
  rows: ReadonlyArray<OutlineRow>,
  threadKey: string,
  preferredParent: string | null = null,
): string | null {
  const places = rows.filter((row) => row.kind === "thread" && row.thread.key === threadKey);
  const same = places.find((row) => row.kind === "thread" && row.parent === preferredParent);
  return (same ?? places[0])?.key ?? null;
}

/** The row to stand on once a thread was hidden: its own if it still shows, else its heading. */
export function fallbackCursorAfterHide(
  rows: ReadonlyArray<OutlineRow>,
  hiddenThreadKey: string,
  preferredParent: string | null = null,
): string | null {
  const own = findRowKeyForThread(rows, hiddenThreadKey, preferredParent);
  if (own !== null) return own;
  const heading = rows.find((row) => row.kind === "group" && row.key === preferredParent);
  return (heading ?? rows[0])?.key ?? null;
}

/**
 * The row the keys act on: the one they were last on, else the open thread's. While a thread is
 * open, the keys leave a row of another one. With none open, they follow their thread to the row
 * it has after regrouping.
 */
export function cursorIndex(
  rows: ReadonlyArray<OutlineRow>,
  cursor: string | null,
  openThread: string | null,
): number {
  const own = rows.findIndex(
    (row) =>
      row.key === cursor &&
      (row.kind === "group" || openThread === null || row.thread.key === openThread),
  );
  if (own >= 0) return own;
  if (openThread !== null) {
    return rows.findIndex((row) => row.kind === "thread" && row.thread.key === openThread);
  }
  const last = parseRowKey(cursor);
  if (last === null) return -1;
  const key = findRowKeyForThread(rows, last[1], last[0]);
  return key === null ? -1 : rows.findIndex((row) => row.key === key);
}

export const OUTLINE_KEYS = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
] as const;
export type OutlineKey = (typeof OUTLINE_KEYS)[number];

export type OutlineMove =
  | { readonly to: "row"; readonly row: OutlineRow }
  | { readonly to: "flip"; readonly group: string }
  | { readonly to: "detail" };

const clamp = (index: number, length: number) => Math.max(0, Math.min(length - 1, index));

/**
 * The keys of a tree. `lastIndex` is where the open thread last stood, for when it has left the
 * outline. Null when the key has nothing to do.
 */
export function moveInOutline(
  key: OutlineKey,
  rows: ReadonlyArray<OutlineRow>,
  index: number,
  lastIndex: number | null,
): OutlineMove | null {
  const current = rows[index];
  const goTo = (target: number): OutlineMove | null => {
    const row = rows[clamp(target, rows.length)];
    return row === undefined ? null : { to: "row", row };
  };
  switch (key) {
    case "Home":
      return goTo(0);
    case "End":
      return goTo(rows.length - 1);
    case "ArrowDown":
      // The next row has moved up into the place the open one left.
      return goTo(current === undefined ? (lastIndex ?? 0) : index + 1);
    case "ArrowUp":
      return goTo(current === undefined ? (lastIndex ?? 1) - 1 : index - 1);
    case "ArrowRight":
      if (current === undefined) return null;
      if (current.kind === "thread") return { to: "detail" };
      return current.open ? goTo(index + 1) : { to: "flip", group: current.key };
    case "ArrowLeft": {
      if (current === undefined) return null;
      if (current.kind === "group") {
        return current.open ? { to: "flip", group: current.key } : null;
      }
      const parent = rows.find((row) => row.kind === "group" && row.key === current.parent);
      return parent === undefined ? null : { to: "row", row: parent };
    }
  }
}

const threadKeyOf = (row: OutlineRow | undefined) =>
  row?.kind === "thread" ? row.thread.key : null;

/** As `threadAfter`, but the row to stand on, in the same group where the thread is still there. */
export function rowAfter(
  from: number,
  before: ReadonlyArray<OutlineRow>,
  now: ReadonlyArray<OutlineRow>,
): string | null {
  const next = threadAfter(from, before, now);
  if (next === null) return null;
  const places = now.filter((row) => threadKeyOf(row) === next);
  const parent = before[from]?.kind === "thread" ? before[from].parent : null;
  const same = places.find((row) => row.kind === "thread" && row.parent === parent);
  return (same ?? places[0])?.key ?? null;
}

/**
 * The thread to open once the one at `from` is settled or snoozed. `before` is the outline as it
 * was when that was asked, since the thread can have moved in it or left it by now.
 */
export function threadAfter(
  from: number,
  before: ReadonlyArray<OutlineRow>,
  now: ReadonlyArray<OutlineRow>,
): string | null {
  const gone = threadKeyOf(before[from]);
  const left = new Set(now.map(threadKeyOf));
  const next = [...before.slice(from + 1), ...before.slice(0, Math.max(from, 0)).toReversed()].find(
    (row) => row.kind === "thread" && row.thread.key !== gone && left.has(row.thread.key),
  );
  return threadKeyOf(next);
}

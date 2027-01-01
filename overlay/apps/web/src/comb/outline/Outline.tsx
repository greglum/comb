/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Skeleton } from "../../components/ui/skeleton";
import { cn } from "../../lib/utils";
import type { CombData } from "../host";
import { DIMENSION_LABELS } from "../labels";
import type { CombCut, CombSearchResult } from "../types";
import { OutlineGroupRow, type GroupRowActions } from "./OutlineGroupRow";
import { OutlineThreadRow, type ThreadRowActions } from "./OutlineThreadRow";
import { startsBareRun, type GroupRow, type OutlineRow } from "./rows";

const ROW_HEIGHT = 32;
/** A thread that says why it waits, or what a search found in it, has a second line. */
const NOTE_ROW_HEIGHT = 48;

interface RowActions extends GroupRowActions, ThreadRowActions {
  readonly isGroupFiltered: (row: GroupRow) => boolean;
  /** Whether a running batch holds the thread. Pass a new function when the answers change. */
  readonly isBatchBusy?: ((threadKey: string) => boolean) | undefined;
}

interface OutlineProps extends RowActions {
  readonly rows: ReadonlyArray<OutlineRow>;
  /** Index of the row the keys act on, or -1. */
  readonly cursor: number;
  readonly openThread: string | null;
  /** The heading that a menu or picker is open for, which keeps its actions in sight. */
  readonly engagedGroup: string | null;
  readonly cut: CombCut;
  readonly data: CombData;
  /** Set while the rows are search results, best match first. */
  readonly search?: CombSearchResult | undefined;
  readonly loading: boolean;
  readonly empty: ReactNode;
}

/**
 * Every thread of the open view, as a tree that holds the focus itself. Only the rows in view are
 * mounted, so it stays quick with thousands of threads.
 */
export function Outline({ loading, empty, ...props }: OutlineProps) {
  const baseId = useId();
  const { rows, cursor, cut, search, onThreadContextMenu, onGroupContextMenu } = props;
  if (loading) return <SkeletonRows />;
  if (rows.length === 0) return empty;
  /** The menu of the row the keys stand on, beside that row. */
  const openCursorMenu = () => {
    const row = rows[cursor];
    const anchor = document.getElementById(`${baseId}-${cursor}`);
    if (row === undefined || anchor === null) return;
    if (row.kind === "group") onGroupContextMenu(row, anchor);
    else onThreadContextMenu(row, anchor);
  };
  return (
    <div
      role="tree"
      tabIndex={0}
      aria-label={
        search === undefined
          ? `${cut.name}, grouped by ${DIMENSION_LABELS[cut.groupBy[0]]}`
          : "Search results"
      }
      aria-activedescendant={cursor < 0 ? undefined : `${baseId}-${cursor}`}
      className={cn(
        "group/tree flex min-h-0 flex-1 flex-col outline-none",
        // With no row picked there is no row to ring.
        cursor < 0 && "focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
      )}
      onKeyDown={(event) => {
        // A menu opened from a row passes its keys on through React.
        if (event.target !== event.currentTarget) return;
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        openCursorMenu();
      }}
      onContextMenu={(event) => {
        // The browser sends the key's own event to what has the focus, never to a row.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        openCursorMenu();
      }}
    >
      <Rows key={search === undefined ? cut.id : `${cut.id}~search`} baseId={baseId} {...props} />
    </div>
  );
}

const rowKey = (row: OutlineRow) => row.key;

function Rows({
  baseId,
  rows,
  cursor,
  openThread,
  engagedGroup,
  cut,
  data,
  search,
  onPick,
  onFlip,
  onSettle,
  onWake,
  onSnoozeUntil,
  onNewThreadFromGroup,
  onFilterGroup,
  isGroupFiltered,
  onThreadContextMenu,
  onGroupContextMenu,
  isBatchBusy,
}: Omit<OutlineProps, "loading" | "empty"> & { baseId: string }) {
  const list = useRef<LegendListRef | null>(null);
  // Before the list loads, a scroll can move the drawn rows without moving the scroller.
  const loaded = useRef(false);
  // The key and the index both: regrouping can move the same row to another place.
  const scrolledTo = useRef<{ key: string | null; index: number }>({ key: null, index: -1 });
  const cursorKey = rows[cursor]?.key ?? null;
  const scrollToCursor = () => {
    const last = scrolledTo.current;
    if (!loaded.current || (last.key === cursorKey && last.index === cursor)) return;
    scrolledTo.current = { key: cursorKey, index: cursor };
    if (cursor >= 0) void list.current?.scrollIndexIntoView({ index: cursor, animated: false });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the DOM scroller only when the keys move to another row
  useEffect(scrollToCursor, [cursorKey, cursor]);
  const groupBy = cut.groupBy[0];
  // `OutlineThreadRow` draws the second line on the same condition.
  const hasSecondLine = (row: OutlineRow) =>
    row.kind === "thread" &&
    (row.thread.note !== null || search?.snippets.has(row.thread.key) === true);
  const rowType = (row: OutlineRow) =>
    row.kind === "group" ? "group" : hasSecondLine(row) ? "thread-note" : "thread";
  const rowFixedHeight = (row: OutlineRow) => (hasSecondLine(row) ? NOTE_ROW_HEIGHT : ROW_HEIGHT);
  // By row, since the list hands a row's elements on to another, and a thread can have several.
  const [openSnoozeRowKey, setOpenSnoozeRowKey] = useState<string | null>(null);
  const renderRow = (row: OutlineRow, index: number) => {
    const item = {
      id: `${baseId}-${index}`,
      role: "treeitem",
      "aria-level": row.level,
      "aria-posinset": row.position,
      "aria-setsize": row.siblings,
    } as const;
    const isCursor = index === cursor;
    return row.kind === "group" ? (
      <OutlineGroupRow
        item={item}
        row={row}
        isCursor={isCursor}
        isEngaged={row.key === engagedGroup}
        isFiltered={isGroupFiltered(row)}
        data={data}
        onFlip={onFlip}
        onNewThreadFromGroup={onNewThreadFromGroup}
        onFilterGroup={onFilterGroup}
        onGroupContextMenu={onGroupContextMenu}
      />
    ) : (
      <OutlineThreadRow
        item={item}
        row={row}
        isCursor={isCursor}
        isOpen={row.thread.key === openThread}
        startsBareRun={startsBareRun(rows, index)}
        data={data}
        groupBy={groupBy}
        ranked={search !== undefined}
        snippet={search?.snippets.get(row.thread.key)}
        isSnoozeOpen={row.key === openSnoozeRowKey}
        isBusy={isBatchBusy?.(row.thread.key) === true}
        onSnoozeOpenChange={(open) =>
          setOpenSnoozeRowKey((current) => (open ? row.key : current === row.key ? null : current))
        }
        onPick={onPick}
        onSettle={onSettle}
        onWake={onWake}
        onSnoozeUntil={onSnoozeUntil}
        onThreadContextMenu={onThreadContextMenu}
      />
    );
  };
  return (
    <LegendList<OutlineRow>
      ref={list}
      data={rows}
      keyExtractor={rowKey}
      renderItem={({ item, index }) => renderRow(item, index)}
      extraData={renderRow}
      getItemType={rowType}
      getFixedItemSize={rowFixedHeight}
      // Keeps `aria-activedescendant` naming a row that exists while it is scrolled away.
      {...(cursor < 0 ? {} : { alwaysRender: { indices: [cursor] } })}
      onLoad={() => {
        loaded.current = true;
        scrollToCursor();
      }}
      // A click focuses the scroller, which hands focus on to the tree, where the keys work.
      tabIndex={-1}
      role="group"
      onFocus={(event) => {
        if (event.target !== event.currentTarget) return;
        event.currentTarget.closest<HTMLElement>("[role=tree]")?.focus({ preventScroll: true });
      }}
      estimatedItemSize={ROW_HEIGHT}
      recycleItems
      // Legend counts style padding (not class padding) in its size and row positions.
      style={{ paddingTop: 2, paddingBottom: 12 }}
      className="min-h-0 flex-1 overflow-x-hidden overscroll-y-contain"
    />
  );
}

function SkeletonRows() {
  return (
    <div
      role="status"
      aria-label="Loading threads"
      className="flex flex-1 flex-col gap-5 px-4 py-3"
    >
      <Skeleton className="h-3 w-3/5" />
      <Skeleton className="h-3 w-4/5" />
      <Skeleton className="h-3 w-1/2" />
      <Skeleton className="h-3 w-2/3" />
    </div>
  );
}

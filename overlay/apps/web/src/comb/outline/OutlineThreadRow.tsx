/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { BotIcon, CheckIcon, PinIcon, Undo2Icon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { PULL_REQUEST_STATE_PRESENTATION } from "../../components/pullRequest/pullRequestIcons";
import { isTrailingDoubleClick } from "../../components/Sidebar.logic";
import { ThreadSearchMatchExcerpt } from "../../components/ThreadSearchMatch";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { isLimitStopped, prBadgeState, prSummaryLabel, shownState, stateLabelOf } from "../cuts";
import type { CombData } from "../host";
import {
  CombAttentionMark,
  CombMachineIcon,
  CombPrChecksMark,
  CombProjectIcon,
  CombProviderIcon,
} from "../marks";
import {
  PINNED_GROUP_KEY,
  type CombDimension,
  type CombPrSummary,
  type CombSearchSnippet,
} from "../types";
import { RowAction, SnoozeActionButton, type OutlineMenuAnchor } from "./OutlineContextMenus";
import type { ThreadRow } from "./rows";

export interface TreeItemProps {
  readonly id: string;
  readonly role: "treeitem";
  readonly "aria-level": number;
  readonly "aria-posinset": number;
  readonly "aria-setsize": number;
}

export interface ThreadRowActions {
  /** `clicks` tells a double click from two single ones. */
  readonly onPick: (row: ThreadRow, clicks: number) => void;
  readonly onSettle: (row: ThreadRow) => void;
  readonly onWake: (row: ThreadRow) => void;
  readonly onSnoozeUntil: (row: ThreadRow, snoozedUntil: string) => void;
  readonly onThreadContextMenu: (row: ThreadRow, anchor: OutlineMenuAnchor) => void;
}

export const CURSOR_RING =
  "group-focus-visible/tree:ring-2 group-focus-visible/tree:ring-ring group-focus-visible/tree:ring-inset forced-colors:outline-2 forced-colors:-outline-offset-2";

/** Opens at the pointer, in place of the browser's own menu. */
export const pointerAnchor = (event: MouseEvent): OutlineMenuAnchor => {
  event.preventDefault();
  event.stopPropagation();
  return { x: event.clientX, y: event.clientY };
};

/**
 * One thread. The marks before the title and the last four slots have fixed widths, so both line up
 * from row to row. In a 288px outline a title keeps 120px, less where a pin or subagents show too.
 */
export function OutlineThreadRow({
  item,
  row,
  isCursor,
  isOpen,
  startsBareRun,
  data,
  groupBy,
  ranked,
  snippet,
  isSnoozeOpen,
  isBusy,
  onSnoozeOpenChange,
  onPick,
  onSettle,
  onWake,
  onSnoozeUntil,
  onThreadContextMenu,
}: {
  item: TreeItemProps;
  row: ThreadRow;
  isCursor: boolean;
  isOpen: boolean;
  /** Whether it is the first thread under no heading, right after a group that has one. */
  startsBareRun: boolean;
  data: CombData;
  groupBy: CombDimension;
  /** A search result, which stands under no heading. */
  ranked: boolean;
  /** The message a search found the thread by. Its own note goes before it. */
  snippet: CombSearchSnippet | undefined;
  isSnoozeOpen: boolean;
  isBusy: boolean;
  onSnoozeOpenChange: (open: boolean) => void;
} & ThreadRowActions) {
  const { thread, framePosition } = row;
  const state = shownState(thread);
  const settled = state === "settled";
  const limited = state === "failed" && isLimitStopped(thread);
  const urgent = state === "needsYou" || state === "failed" || state === "unread";
  const calm = state === "quiet" || state === "snoozed" || settled;
  const inPinned = row.parent === PINNED_GROUP_KEY;
  // Under its own project's heading, the heading already shows the project and the machine.
  const mixed = ranked || inPinned || groupBy !== "project";
  const machine =
    data.multiMachine === true && mixed && (ranked || inPinned || groupBy !== "environment")
      ? data.machines?.get(thread.ref.environmentId)
      : undefined;
  return (
    <div
      className={cn(
        "relative px-2",
        // oxlint-disable-next-line shadcn/no-unknown-classes -- drawn by comb.css
        framePosition !== null && "comb-project-wash",
        // On the selected row the line would read as its border, and the fill marks the place itself.
        // oxlint-disable-next-line shadcn/no-unknown-classes -- drawn by comb.css
        startsBareRun && !isOpen && "comb-bare-run-start",
      )}
      data-frame={framePosition ?? undefined}
    >
      <div
        className="group/row relative z-[1]"
        onContextMenu={(event) => onThreadContextMenu(row, pointerAnchor(event))}
      >
        <div
          {...item}
          aria-selected={isOpen}
          className={cn(
            "flex cursor-pointer items-center gap-1.5 rounded-md pe-1",
            // With an icon the mark stands under the chevron, and the icon under the heading's own.
            // Without one the mark takes the icon's place, and the title starts where the label does.
            row.parent === null || mixed ? "ps-1.5" : "ps-6.5",
            thread.note === null && snippet === undefined ? "h-8 min-h-8" : "h-12",
            isOpen
              ? // The themes' own selected colour can be as light as the list it is on.
                "bg-sidebar-foreground/10"
              : // With no thread open, the keys still act on this one.
                cn("hover:bg-sidebar-row-hover/60", isCursor && "bg-sidebar-row-hover/60"),
            isCursor && CURSOR_RING,
          )}
          onClick={(event) => onPick(row, event.detail)}
        >
          {/* A quiet row says so by having no mark. */}
          {state === "quiet" ? (
            <span className="size-3 shrink-0" />
          ) : (
            <CombAttentionMark
              state={state}
              reason={thread.attentionReason}
              limitStopped={limited}
            />
          )}
          <span className="sr-only">{stateLabelOf(thread, state)}</span>
          {mixed ? (
            <span className="flex shrink-0 items-center gap-0.5">
              <CombProjectIcon thread={thread} data={data} reserveSlot />
              {machine === undefined ? null : <CombMachineIcon machine={machine} />}
            </span>
          ) : null}
          <span className="flex min-w-0 flex-1 flex-col">
            <span
              dir={textDirection(thread.title)}
              data-comb-title=""
              className={cn(
                "truncate text-sm",
                urgent && "font-medium",
                calm && !isOpen
                  ? "text-sidebar-foreground/75 group-hover/row:text-sidebar-foreground"
                  : "text-sidebar-foreground",
              )}
            >
              {thread.title}
            </span>
            {thread.note === null ? (
              snippet === undefined ? null : (
                <ThreadSearchMatchExcerpt match={snippet} />
              )
            ) : (
              <span
                dir="auto"
                className={cn(
                  "truncate text-xs",
                  // The coloured text is too faint on the selected row, and the mark has the colour.
                  isOpen
                    ? null
                    : state === "needsYou" || limited
                      ? "text-(--comb-attention-ink)"
                      : "text-sidebar-foreground",
                )}
              >
                {thread.note}
              </span>
            )}
          </span>
          {mixed ? <span className="sr-only">{thread.project.label}</span> : null}
          <span
            className={cn(
              "-ms-1 flex shrink-0 items-center text-2xs tabular-nums",
              !isOpen && "text-sidebar-muted-foreground",
            )}
          >
            {thread.pinned && !inPinned ? (
              <>
                <PinIcon aria-hidden className="me-1 size-3" />
                <span className="sr-only">Pinned</span>
              </>
            ) : null}
            {thread.runningSubagents > 0 ? (
              <span className="me-1 flex items-center gap-0.5">
                <BotIcon aria-hidden className="size-3" />
                {thread.runningSubagents}
                <span className="sr-only"> running subagents</span>
              </span>
            ) : null}
            <span data-comb-slot="checks" className="flex w-4 shrink-0 items-center justify-center">
              <CombPrChecksMark checks={thread.prSummary?.checks} />
            </span>
            <span data-comb-slot="pr" className="flex w-5 shrink-0 items-center justify-center">
              {thread.prSummary !== undefined && thread.prSummary.total > 0 ? (
                <PullRequestBadge summary={thread.prSummary} />
              ) : null}
            </span>
            {/* The two actions take the room of the time and the provider, and are larger below `sm`. */}
            <span
              className={cn(
                "ms-0.5 flex min-w-14 shrink-0 items-center justify-end gap-0.5 group-hover/row:invisible sm:min-w-12",
                isSnoozeOpen && "invisible",
              )}
            >
              <span data-comb-slot="age" className="flex w-7.5 shrink-0 justify-end">
                {shortAge(data.now - (thread.workingSince ?? thread.activityAt))}
              </span>
              <span
                data-comb-slot="provider"
                className="flex w-4 shrink-0 items-center justify-center"
              >
                <CombProviderIcon thread={thread} data={data} />
              </span>
            </span>
          </span>
        </div>
        <HoverActions group="row" pinned={isSnoozeOpen}>
          <SnoozeActionButton
            thread={thread}
            onWake={() => onWake(row)}
            onSnoozeUntil={(_, snoozedUntil) => onSnoozeUntil(row, snoozedUntil)}
            onOpenChange={onSnoozeOpenChange}
          />
          {/* Settling would cancel the resume at reset. */}
          {!settled && isLimitStopped(thread) ? null : (
            <RowAction
              label={settled ? "Unsettle" : "Settle"}
              disabled={isBusy}
              onClick={() => onSettle(row)}
            >
              {settled ? <Undo2Icon /> : <CheckIcon />}
            </RowAction>
          )}
        </HoverActions>
      </div>
    </div>
  );
}

function PullRequestBadge({ summary }: { summary: CombPrSummary }) {
  const state = prBadgeState(summary);
  const { Icon, toneClassName } = PULL_REQUEST_STATE_PRESENTATION[state];
  const label = prSummaryLabel(summary);
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <span
          className={cn(
            "flex items-center gap-px",
            // Red here would read as a failed thread, so a closed one keeps the row's muted text.
            state !== "closed" && toneClassName,
          )}
        />
      }
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      {/* The slot has room for one character. The label has the full count. */}
      {summary.total > 1 ? (
        <span aria-hidden>{summary.total > 9 ? "+" : summary.total}</span>
      ) : null}
      <span className="sr-only">{label}</span>
    </SharedTooltipTrigger>
  );
}

/**
 * For the pointer only: the keys and the context menu do the same, and a tree item cannot hold
 * buttons. It lies beside the item, so a press here never folds or opens it.
 */
export function HoverActions({
  group,
  pinned,
  children,
}: {
  group: "group" | "row";
  pinned: boolean;
  children: ReactNode;
}) {
  return (
    <div
      aria-hidden
      className={cn(
        "absolute inset-y-0 end-1 flex items-center",
        pinned
          ? "pointer-events-auto opacity-100"
          : cn(
              "pointer-events-none opacity-0",
              group === "row"
                ? "group-hover/row:pointer-events-auto group-hover/row:opacity-100"
                : "group-hover/group:pointer-events-auto group-hover/group:opacity-100",
            ),
      )}
      // Focus stays on the tree, where the keys work.
      onMouseDown={(event) => event.preventDefault()}
      // The first click can take its row away, which puts the next row's action under the second.
      onClickCapture={(event) => {
        if (isTrailingDoubleClick(event.detail)) event.stopPropagation();
      }}
      onClick={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}

const AGE_UNITS = [
  ["y", 365 * 24 * 60],
  ["mo", 30 * 24 * 60],
  ["w", 7 * 24 * 60],
  ["d", 24 * 60],
  ["h", 60],
  ["m", 1],
] as const;

/** How long ago, or how long it has run, in at most four characters. */
export function shortAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const unit = AGE_UNITS.find(([, length]) => minutes >= length);
  return unit === undefined ? "now" : `${Math.floor(minutes / unit[1])}${unit[0]}`;
}

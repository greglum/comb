/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ChevronRightIcon, ListFilterIcon, PinIcon, PlusIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { isPinnedGroup, NONE_KEY } from "../cuts";
import type { CombData } from "../host";
import { DIMENSION_LABELS, STATE_LABELS } from "../labels";
import { groupIcon, CombMachineIcon, StateMark } from "../marks";
import { LIVE_STATES, type CombCounts } from "../types";
import { RowAction, type OutlineMenuAnchor } from "./OutlineContextMenus";
import { CURSOR_RING, HoverActions, pointerAnchor, type TreeItemProps } from "./OutlineThreadRow";
import type { GroupRow } from "./rows";

export interface GroupRowActions {
  readonly onFlip: (row: GroupRow) => void;
  readonly onNewThreadFromGroup: (row: GroupRow, trigger: HTMLElement) => void;
  /** Shows only this group, or lifts that filter when it is on. */
  readonly onFilterGroup: (row: GroupRow) => void;
  readonly onGroupContextMenu: (row: GroupRow, anchor: OutlineMenuAnchor) => void;
}

interface HeadingProps extends GroupRowActions {
  readonly item: TreeItemProps;
  readonly row: GroupRow;
  readonly isCursor: boolean;
  /** Whether a menu or picker is open for it, which keeps its actions in sight. */
  readonly isEngaged: boolean;
  readonly isFiltered: boolean;
  readonly data: CombData;
}

/** What a new thread can be opened in or on. "Not in a group" is no place to open one. */
const takesNewThread = ({ key, dimension }: GroupRow["group"]) =>
  key !== NONE_KEY && (dimension === "project" || dimension === "account" || dimension === "group");

export function OutlineGroupRow(props: HeadingProps) {
  const { item, row, isCursor, onFlip, onGroupContextMenu } = props;
  const { framePosition, group, open } = row;
  const pinned = isPinnedGroup(group);
  return (
    <div
      // oxlint-disable-next-line shadcn/no-unknown-classes -- drawn by comb.css
      className={cn("relative px-2", framePosition !== null && "comb-project-wash")}
      data-frame={framePosition ?? undefined}
    >
      <div
        className="group/group @container/heading relative z-[1]"
        onContextMenu={(event) => onGroupContextMenu(row, pointerAnchor(event))}
      >
        <div
          {...item}
          aria-expanded={open}
          className={cn(
            "flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-sm hover:bg-sidebar-row-hover/60",
            isCursor && CURSOR_RING,
          )}
          onClick={() => onFlip(row)}
        >
          {pinned ? <PinnedHeading row={row} /> : <OrdinaryHeading {...props} />}
        </div>
        {pinned ? null : <HeadingActions {...props} />}
      </div>
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronRightIcon
      aria-hidden
      className={cn(
        "size-3 shrink-0 text-sidebar-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
        open && "rotate-90",
      )}
    />
  );
}

/** Mixes projects and accounts, so it has no picture of its own and nothing to start or filter. */
function PinnedHeading({ row: { group, open } }: { row: GroupRow }) {
  return (
    <>
      <PinIcon aria-hidden className="size-3.25 shrink-0 text-sidebar-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-medium text-sidebar-muted-foreground">
        {group.label}
      </span>
      <ThreadCount count={group.threads.length} />
      <Chevron open={open} />
    </>
  );
}

function OrdinaryHeading({ row: { group, open }, isEngaged, data }: HeadingProps) {
  const icon = group.dimension === "state" ? null : groupIcon(group, data);
  // A section of the list, as Pinned is, and not the name of a project, account or family.
  const isSection = group.dimension === "state" || group.key === NONE_KEY;
  // Every thread of a project is on one machine, so the heading names it for all of them.
  const machine =
    data.multiMachine === true && group.dimension === "project"
      ? data.machines?.get(group.sample.ref.environmentId)
      : undefined;
  return (
    <>
      <Chevron open={open} />
      {icon === null ? null : (
        <span className="flex w-3.5 shrink-0 items-center justify-center">{icon}</span>
      )}
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span
          dir={textDirection(group.label)}
          className={cn(
            // As heavy as the urgent titles under it, which would otherwise outrank it.
            "min-w-0 truncate font-medium",
            isSection && "text-sidebar-muted-foreground",
          )}
        >
          {group.label}
        </span>
        {machine === undefined ? null : <CombMachineIcon machine={machine} />}
      </span>
      <span
        className={cn(
          "flex shrink-0 items-center justify-end gap-1.5 text-xs text-sidebar-muted-foreground tabular-nums group-focus-within/group:invisible group-hover/group:invisible",
          // Room for the actions that take its place, which are larger below `sm`.
          takesNewThread(group) ? "min-w-14 sm:min-w-12" : "min-w-7 sm:min-w-6",
          isEngaged && "invisible",
        )}
      >
        <GroupCounts counts={group.counts} />
        <ThreadCount count={group.threads.length} />
      </span>
    </>
  );
}

function HeadingActions({
  row,
  isEngaged,
  isFiltered,
  onNewThreadFromGroup,
  onFilterGroup,
}: HeadingProps) {
  const { group } = row;
  return (
    <HoverActions group="group" pinned={isEngaged}>
      <RowAction
        label={
          isFiltered
            ? `Clear ${DIMENSION_LABELS[group.dimension]} filter`
            : `Show only ${group.label}`
        }
        onClick={() => onFilterGroup(row)}
      >
        <ListFilterIcon className={isFiltered ? "text-primary" : undefined} />
      </RowAction>
      {takesNewThread(group) ? (
        <RowAction
          label={`New thread ${group.dimension === "account" ? "using" : "in"} ${group.label}`}
          onClick={(event) => onNewThreadFromGroup(row, event.currentTarget)}
        >
          <PlusIcon />
        </RowAction>
      ) : null}
    </HoverActions>
  );
}

function ThreadCount({ count }: { count: number }) {
  return (
    <span className="min-w-4 shrink-0 text-end text-2xs text-sidebar-muted-foreground tabular-nums">
      {count}
      <span className="sr-only">{count === 1 ? " thread" : " threads"}</span>
    </span>
  );
}

/** What is going on inside. In a narrow outline the least urgent ones leave room for the label. */
function GroupCounts({ counts }: { counts: CombCounts }) {
  return LIVE_STATES.filter((state) => counts[state] > 0).map((state, index) => (
    <span key={state} className={cn(index >= 2 && "@max-[20rem]/heading:sr-only")}>
      <span aria-hidden className="flex items-center gap-0.5">
        <StateMark state={state} />
        {counts[state]}
      </span>
      <span className="sr-only">
        {counts[state]} {STATE_LABELS[state]}
      </span>
    </span>
  ));
}

/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ChevronDownIcon, SquarePenIcon, XIcon } from "lucide-react";
import type { ReactNode, Ref, RefObject } from "react";

import { SidebarThreadUndoNotice } from "../../components/sidebar/SidebarThreadUndoNotice";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useSidebarVisibility } from "../../components/ui/sidebar";
import { useDelayedStatus } from "../../hooks/useDelayedStatus";
import { cn } from "../../lib/utils";
import { isPinnedGroup } from "../cuts";
import { DisplayMenu } from "../controls/DisplayMenu";
import { QueueToolbar } from "../controls/QueueToolbar";
import { VersionNotice } from "../controls/VersionNotice";
import type { CombData } from "../host";
import type { ComposeTriggerSource, ResolvedComposeTarget } from "../newThreadTarget";
import { DIMENSION_LABELS } from "../labels";
import { CombIcon } from "../CombIcon";
import { PaneHeader } from "../panes/PaneHeader";
import { OUTLINE_WIDTH, type CombSettings } from "../combSettings";
import type {
  LiveState,
  CombAccount,
  CombGroup,
  CombSearchResult,
  CombSlice,
  CombSpot,
  CombThread,
} from "../types";
import type { CombActions } from "../useCombActions";
import { combShortcutLabel } from "../useCombSidebar";
import { BatchUndoNotice } from "./BatchUndoNotice";
import { BulkSettleDialog } from "./BulkSettleDialog";
import { DraftsStrip } from "./DraftsStrip";
import { Outline } from "./Outline";
import {
  AccountProjectPickerPopover,
  GroupHeaderContextMenu,
  ThreadRowContextMenu,
  type OutlineMenuAnchor,
} from "./OutlineContextMenus";
import { outlineFocusTarget } from "./outlineFocusTarget";
import type { GroupRow, OutlineRow, ThreadRow } from "./rows";
import { StatusCounts } from "./StatusCounts";
import type { BulkSettle, BulkSettleScope } from "./useBulkSettle";

const SEARCH_STATUS_DELAY = 200;

/** What a heading stands for as the place of a new thread, or null when it is no place. */
export function groupSource(group: CombGroup): ComposeTriggerSource | null {
  if (group.key === "~none" || isPinnedGroup(group)) return null;
  switch (group.dimension) {
    case "project":
      return { kind: "explicit-project", projectKey: group.key };
    case "account":
      return { kind: "explicit-account", accountKey: group.key };
    case "group":
      return { kind: "explicit-group", group };
    case "agent":
      return { kind: "explicit-family", group };
    default:
      return null;
  }
}

/** Null for Pinned, which is never offered for a review as a whole. */
const groupScope = ({ key, group }: GroupRow): BulkSettleScope | null =>
  isPinnedGroup(group)
    ? null
    : {
        kind: "group",
        groupKey: key,
        label: `${DIMENSION_LABELS[group.dimension]}: ${group.label}`,
      };

export interface OutlineMenu {
  readonly kind: OutlineRow["kind"];
  readonly row: string;
  readonly thread: string | null;
  readonly anchor: OutlineMenuAnchor;
  readonly open: boolean;
}

export interface ProjectPicker {
  readonly account: CombAccount;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly anchor: OutlineMenuAnchor;
  /** The heading it was opened from. */
  readonly group: string | null;
  readonly open: boolean;
}

export interface CombOutlinePaneProps {
  readonly paneRef: Ref<HTMLElement>;
  readonly narrow: boolean;
  readonly width: number;
  readonly settings: CombSettings;
  readonly slice: CombSlice;
  readonly spot: CombSpot;
  readonly data: CombData;
  readonly query: string;
  readonly unread: number;
  readonly rows: ReadonlyArray<OutlineRow>;
  readonly cursorIndex: number;
  readonly engagedGroup: string | null;
  readonly hasCustomExpansion: boolean;
  readonly bulkSettle: BulkSettle;
  readonly displayMenuOpen: boolean;
  readonly toolbarTarget: ResolvedComposeTarget;
  readonly filteredProject: EnvironmentProject | null | undefined;
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly newThreadButtonRef: Ref<HTMLButtonElement>;
  readonly onPickState: (state: LiveState | null, nextQuery?: string) => void;
  readonly onGoHome: () => void;
  readonly onStartToolbarThread: () => void;
  readonly onOpenProjectPicker: () => void;
  readonly onLeave: () => void;
  readonly onQuery: (text: string) => void;
  readonly onMarkAllRead: () => void;
  readonly onClearAllFilters: () => void;
  readonly onMoveToOutline: () => void;
  readonly onEnterRow: (row: ThreadRow) => void;
  readonly onDisplayMenuOpenChange: (open: boolean) => void;
  readonly onExpandAll: () => void;
  readonly onCollapseAll: () => void;
  readonly onResetExpansion: () => void;
  readonly onStartFilteredProject: (project: EnvironmentProject) => void;
  readonly onShowEverywhere: () => void;
  readonly onPickRow: (row: ThreadRow, clicks: number) => void;
  readonly onFlipRow: (row: GroupRow) => void;
  readonly onSettleRow: (row: ThreadRow) => void;
  readonly onWakeRow: (row: ThreadRow) => void;
  readonly onSnoozeUntilRow: (row: ThreadRow, until: string) => void;
  readonly onNewThreadFromGroup: (row: GroupRow, trigger: HTMLElement | null) => void;
  readonly onFilterGroup: (row: GroupRow) => void;
  readonly isGroupFiltered: (row: GroupRow) => boolean;
  readonly onOpenMenu: (row: OutlineRow, anchor: OutlineMenuAnchor) => void;
}

export function CombOutlinePane({
  paneRef,
  narrow,
  width,
  settings,
  slice,
  spot,
  data,
  query,
  unread,
  rows,
  cursorIndex,
  engagedGroup,
  hasCustomExpansion,
  bulkSettle,
  displayMenuOpen,
  toolbarTarget,
  filteredProject,
  searchRef,
  newThreadButtonRef,
  onPickState,
  onGoHome,
  onStartToolbarThread,
  onOpenProjectPicker,
  onLeave,
  onQuery,
  onMarkAllRead,
  onClearAllFilters,
  onMoveToOutline,
  onEnterRow,
  onDisplayMenuOpenChange,
  onExpandAll,
  onCollapseAll,
  onResetExpansion,
  onStartFilteredProject,
  onShowEverywhere,
  onPickRow,
  onFlipRow,
  onSettleRow,
  onWakeRow,
  onSnoozeUntilRow,
  onNewThreadFromGroup,
  onFilterGroup,
  isGroupFiltered,
  onOpenMenu,
}: CombOutlinePaneProps) {
  const { cut } = settings;
  const { search } = slice;
  // From what the slice shows, since the search box can be ahead of it.
  const isNarrowed = slice.cut.filters.length > 0 || spot.state !== null;
  const viewScope: BulkSettleScope = {
    kind: "view",
    label: isNarrowed ? "Filtered view" : "Current view",
  };
  // Results can come from anywhere and go on changing, so nothing acts on all of them at once.
  const isBulkAllowed = search === undefined;
  return (
    <nav
      ref={paneRef}
      aria-label="Threads"
      data-comb-column="outline"
      tabIndex={-1}
      className={cn(
        "flex min-h-0 flex-col bg-sidebar text-sidebar-foreground outline-none",
        narrow ? "min-w-0 flex-1" : "shrink-0",
      )}
      style={narrow ? undefined : { width }}
    >
      <PaneHeader leftmost>
        <div className="@container/counts min-w-0 flex-1 overflow-hidden">
          <StatusCounts counts={slice.counts} picked={spot.state} onPick={onPickState} />
        </div>
        {/* Takes back the bar's gap, which four marks beside Home need in the narrowest window. */}
        <div className="-ms-2 flex shrink-0 items-center">
          {/* Split view already has the thread header's Home; this one covers the outline-only window. */}
          {narrow ? (
            <IconButton label="Comb home" onClick={onGoHome}>
              <CombIcon aria-hidden />
            </IconButton>
          ) : null}
          <IconButton
            ref={newThreadButtonRef}
            label={toolbarTarget.tooltip}
            onClick={onStartToolbarThread}
          >
            <SquarePenIcon aria-hidden />
          </IconButton>
          <IconButton
            label="New thread in project… (Shift+N)"
            size="icon-micro"
            onClick={onOpenProjectPicker}
          >
            <ChevronDownIcon aria-hidden />
          </IconButton>
          <IconButton label={`Close Comb (${combShortcutLabel()})`} onClick={onLeave}>
            <XIcon aria-hidden />
          </IconButton>
        </div>
      </PaneHeader>
      <QueueToolbar
        settings={settings}
        data={data}
        query={query}
        state={spot.state}
        search={search}
        onOpenFirstResult={() => {
          const first = rows[0];
          if (first?.kind === "thread") onEnterRow(first);
        }}
        searchRef={searchRef}
        onQuery={onQuery}
        onPickState={onPickState}
        onClearAll={onClearAllFilters}
        onMoveToOutline={onMoveToOutline}
        displayMenu={
          <DisplayMenu
            settings={settings}
            unreadCount={isBulkAllowed ? unread : 0}
            onMarkAllRead={onMarkAllRead}
            onReviewSettle={isBulkAllowed ? () => bulkSettle.openReview(viewScope) : undefined}
            eligibleSettleCount={
              displayMenuOpen && isBulkAllowed ? bulkSettle.countEligible(viewScope) : undefined
            }
            onResetLayout={() => settings.setWidth(OUTLINE_WIDTH.initial)}
            open={displayMenuOpen}
            onOpenChange={onDisplayMenuOpenChange}
            hasCollapsibleGroups={rows.some((row) => row.kind === "group")}
            hasCustomExpansion={hasCustomExpansion}
            onExpandAll={onExpandAll}
            onCollapseAll={onCollapseAll}
            onResetExpansion={onResetExpansion}
          />
        }
      />
      <DraftsStrip projectsByKey={data.projectsByKey} />
      <Outline
        rows={rows}
        cursor={cursorIndex}
        openThread={spot.thread}
        engagedGroup={engagedGroup}
        cut={cut}
        data={data}
        search={search}
        loading={!data.ready && rows.length === 0}
        empty={
          <NoThreads
            settings={settings}
            spot={spot}
            data={data}
            query={query}
            search={search}
            newThread={
              filteredProject == null || filteredProject.archivedAt != null
                ? null
                : {
                    label: `New thread in ${filteredProject.title}`,
                    onStart: () => onStartFilteredProject(filteredProject),
                  }
            }
            onEverywhere={onShowEverywhere}
          />
        }
        onPick={onPickRow}
        onFlip={onFlipRow}
        onSettle={onSettleRow}
        onWake={onWakeRow}
        onSnoozeUntil={onSnoozeUntilRow}
        onNewThreadFromGroup={onNewThreadFromGroup}
        onFilterGroup={onFilterGroup}
        isGroupFiltered={isGroupFiltered}
        onThreadContextMenu={onOpenMenu}
        onGroupContextMenu={onOpenMenu}
        isBatchBusy={(key) => bulkSettle.activeKeys.has(key)}
      />
      {/* Below the results, so they stay where they are when it comes and goes. */}
      {search === undefined || rows.length === 0 ? null : <SearchStatus search={search} />}
      <BatchUndoNotice bulkSettle={bulkSettle} />
      <UndoNotice />
      <VersionNotice />
    </nav>
  );
}

export interface CombOutlineOverlaysProps {
  readonly menu: OutlineMenu | null;
  readonly menuThread: CombThread | null;
  readonly menuGroup: GroupRow | null;
  readonly menuNewThreadLabel: string | null;
  readonly picker: ProjectPicker | null;
  readonly actions: CombActions;
  readonly bulkSettle: BulkSettle;
  readonly hasCustomExpansion: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly onPickerOpenChange: (open: boolean) => void;
  readonly onSettle: (thread: CombThread, at: string | null) => void;
  readonly onWake: (thread: CombThread) => void;
  readonly onSnoozeUntil: (thread: CombThread, until: string, at: string | null) => void;
  readonly onNewThreadInThreadProject: (thread: CombThread) => void;
  readonly onNewThreadFromGroup: (row: GroupRow) => void;
  readonly isGroupFiltered: (row: GroupRow) => boolean;
  readonly onFilterGroup: (row: GroupRow) => void;
  readonly onToggleGroup: (row: GroupRow) => void;
  readonly onExpandAll: () => void;
  readonly onCollapseAll: () => void;
  readonly onResetExpansion: () => void;
  readonly onSelectAccountProject: (project: EnvironmentProject) => void;
}

export function CombOutlineOverlays({
  menu,
  menuThread,
  menuGroup,
  menuNewThreadLabel,
  picker,
  actions,
  bulkSettle,
  hasCustomExpansion,
  onMenuOpenChange,
  onPickerOpenChange,
  onSettle,
  onWake,
  onSnoozeUntil,
  onNewThreadInThreadProject,
  onNewThreadFromGroup,
  isGroupFiltered,
  onFilterGroup,
  onToggleGroup,
  onExpandAll,
  onCollapseAll,
  onResetExpansion,
  onSelectAccountProject,
}: CombOutlineOverlaysProps) {
  const menuScope = menuGroup === null ? null : groupScope(menuGroup);
  return (
    <>
      <ThreadRowContextMenu
        open={menu?.open === true && menu.kind === "thread"}
        anchor={menu?.anchor ?? null}
        onOpenChange={onMenuOpenChange}
        thread={menuThread}
        batchBusy={menuThread !== null && bulkSettle.activeKeys.has(menuThread.key)}
        onToggleSettled={(each) => onSettle(each, menu?.row ?? null)}
        onWake={onWake}
        onSnoozeUntil={(each, until) => onSnoozeUntil(each, until, menu?.row ?? null)}
        onTogglePinned={(each) => {
          if (!bulkSettle.isBusy(each.key)) actions.togglePinned(each);
        }}
        onMarkRead={(each) => {
          if (!bulkSettle.isBusy(each.key)) actions.markRead(each);
        }}
        onMarkUnread={(each) => {
          if (!bulkSettle.isBusy(each.key)) actions.markUnread(each);
        }}
        onNewThreadInProject={onNewThreadInThreadProject}
        onOpenThread={actions.open}
      />
      <GroupHeaderContextMenu
        open={menu?.open === true && menu.kind === "group"}
        anchor={menu?.anchor ?? null}
        onOpenChange={onMenuOpenChange}
        row={menuGroup}
        newThreadLabel={menuNewThreadLabel}
        onNewThread={onNewThreadFromGroup}
        filtered={menuGroup !== null && isGroupFiltered(menuGroup)}
        onFilterGroup={onFilterGroup}
        eligibleSettleCount={menuScope === null ? undefined : bulkSettle.countEligible(menuScope)}
        onReviewEligible={menuScope === null ? undefined : () => bulkSettle.openReview(menuScope)}
        onToggleOpen={onToggleGroup}
        onExpandAll={onExpandAll}
        onCollapseAll={onCollapseAll}
        hasCustomExpansion={hasCustomExpansion}
        onResetExpansion={onResetExpansion}
      />
      {/* Here and not in the outline, since N also works while no outline is drawn. */}
      <AccountProjectPickerPopover
        open={picker?.open === true}
        anchor={picker?.anchor ?? null}
        onOpenChange={onPickerOpenChange}
        accountLabel={picker?.account.label ?? ""}
        projects={picker?.projects ?? []}
        onSelect={onSelectAccountProject}
      />
      {/* Here too, so a review stays open when the window turns too narrow for the outline. */}
      <BulkSettleDialog bulkSettle={bulkSettle} />
    </>
  );
}

/** The app sidebar's own notice, only while that sidebar is hidden and cannot show it. */
export function UndoNotice() {
  if (useSidebarVisibility()) return null;
  return (
    <ul className="flex shrink-0 px-3 py-1 empty:hidden">
      <SidebarThreadUndoNotice />
    </ul>
  );
}

function IconButton({
  ref,
  label,
  size = "icon-xs",
  onClick,
  children,
}: {
  ref?: Ref<HTMLButtonElement>;
  label: string;
  size?: "icon-xs" | "icon-micro";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <Button ref={ref} size={size} variant="ghost-muted" aria-label={label} onClick={onClick} />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** What the results on screen leave out, or null when they are complete. */
function searchStatus(search: CombSearchResult): string | null {
  if (search.isPending) return "Searching messages...";
  if (search.failed) return "Message search unavailable";
  return search.possiblyTruncated ? "Some matches may be hidden. Narrow your search." : null;
}

function SearchStatus({ search }: { search: CombSearchResult }) {
  // Most searches are over before this shows.
  const pending = useDelayedStatus("search", search.isPending ? true : null, SEARCH_STATUS_DELAY);
  const text = searchStatus({ ...search, isPending: pending !== null });
  return text === null ? null : (
    <p role="status" className="shrink-0 px-4 py-1.5 text-xs text-sidebar-muted-foreground">
      {text}
    </p>
  );
}

function NoThreads({
  settings: { cut },
  spot,
  data,
  query,
  search,
  newThread,
  onEverywhere,
}: {
  settings: CombSettings;
  spot: CombSpot;
  data: CombData;
  query: string;
  search: CombSearchResult | undefined;
  /** Set while the list is narrowed to one project. */
  newThread: { readonly label: string; readonly onStart: () => void } | null;
  onEverywhere: () => void;
}) {
  const elsewhere =
    (query !== "" || cut.filters.length > 0 || spot.state !== null) && data.threads.length > 0;
  const text =
    search !== undefined
      ? (searchStatus(search) ?? "No matching threads")
      : data.threads.length === 0
        ? "No threads yet"
        : query !== ""
          ? "No match"
          : cut.filters.length > 0 || spot.state !== null
            ? "Nothing passes the filter"
            : "All clear";
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-20 text-sm text-sidebar-muted-foreground">
      <p role="status">{text}</p>
      {elsewhere || newThread !== null ? (
        <div className="flex max-w-full flex-wrap justify-center gap-2">
          {elsewhere ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                outlineFocusTarget()?.focus({ preventScroll: true });
                onEverywhere();
              }}
            >
              Clear filters
            </Button>
          ) : null}
          {newThread === null ? null : (
            <Button size="sm" variant="ghost" className="max-w-full" onClick={newThread.onStart}>
              <span className="truncate">{newThread.label}</span>
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

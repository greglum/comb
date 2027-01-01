/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { useMessages } from "gt-react";
import { AlarmClockOffIcon, ClockIcon, SearchIcon } from "lucide-react";
import { useId, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from "react";

import { ProjectFavicon } from "../../components/ProjectFavicon";
import {
  pickSnoozePreset,
  resolveSnoozePresets,
  type SnoozePreset,
} from "../../components/Sidebar.snooze";
import { canMarkLatestRunUnread } from "../../components/threadActionMenu.logic";
import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import { Popover, PopoverPopup } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { isLimitStopped, isPinnedGroup } from "../cuts";
import { DIMENSION_LABELS, NO_PROJECT_LABEL } from "../labels";
import type { CombThread } from "../types";
import type { GroupRow } from "./rows";

/** Where a menu opens: at the pointer, or beside an element. */
export type OutlineMenuAnchor = { readonly x: number; readonly y: number } | HTMLElement | null;

type SnoozeUntil = (thread: CombThread, snoozedUntil: SnoozePreset["snoozedUntil"]) => void;

function popupAnchor(anchor: OutlineMenuAnchor) {
  if (anchor === null) return {};
  if ("getBoundingClientRect" in anchor) return { anchor };
  const { x, y } = anchor;
  return { anchor: { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }, sideOffset: 0 };
}

/** The last value that was there, so a menu keeps its text while it fades out. */
function useHeld<T>(value: T | null): T | null {
  const [held, setHeld] = useState(value);
  if (value !== null && value !== held) setHeld(value);
  return value ?? held;
}

/** What the thread's own record allows now. */
function useThreadGates(thread: CombThread | null) {
  const shell = useQuietThreadShell(thread?.ref ?? null);
  const nowMinute = useNowMinute();
  return {
    canSnoozeNow: shell !== null && canSnooze(shell, { now: `${nowMinute}:00.000Z` }),
    canMarkUnread: canMarkLatestRunUnread(shell?.latestRun, shell?.source),
  };
}

/** Mounted only while its menu is open, so each opening reads the time afresh. */
function SnoozePresetItems({
  thread,
  onSnoozeUntil,
}: {
  thread: CombThread;
  onSnoozeUntil: SnoozeUntil;
}) {
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { environmentId } = thread.ref;
  const [presets] = useState(() =>
    resolveSnoozePresets(new Date(), timestampFormat, environmentId, m),
  );
  if (presets.length === 0) return <MenuItem disabled>No snooze times are set up</MenuItem>;
  return presets.map((preset) => (
    <MenuItem
      key={preset.id}
      onClick={() => {
        // Says so itself when the time has passed while the menu stood open.
        const picked = pickSnoozePreset(presets, preset.id, timestampFormat, environmentId, m);
        if (picked) onSnoozeUntil(thread, picked.snoozedUntil);
      }}
    >
      {preset.label}
      <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
    </MenuItem>
  ));
}

export interface SnoozeActionButtonProps {
  readonly thread: CombThread;
  readonly onWake: (thread: CombThread) => void;
  readonly onSnoozeUntil: SnoozeUntil;
  /** Lets the row keep its hover actions in sight while the menu is open. */
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

/** For a row's hover actions: wakes a snoozed thread, or offers the times to snooze one to. */
export function SnoozeActionButton(props: SnoozeActionButtonProps) {
  const { thread, onWake } = props;
  if (thread.state === "snoozed") {
    return (
      <SharedTooltipTrigger
        label="Wake (S)"
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            tabIndex={-1}
            aria-label="Wake"
            onClick={(event) => {
              event.stopPropagation();
              onWake(thread);
            }}
          />
        }
      >
        <AlarmClockOffIcon aria-hidden />
      </SharedTooltipTrigger>
    );
  }
  // The list reuses its rows, so without the key an open menu would move on to another thread.
  return <SnoozeMenuButton key={thread.key} {...props} />;
}

/** A button that a row shows under the pointer. */
export function RowAction({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}) {
  const button = (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      tabIndex={-1}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    />
  );
  return (
    <SharedTooltipTrigger label={label} render={button}>
      {children}
    </SharedTooltipTrigger>
  );
}

function SnoozeMenuButton({ thread, onSnoozeUntil, onOpenChange }: SnoozeActionButtonProps) {
  const button = useRef<HTMLButtonElement>(null);
  const { canSnoozeNow } = useThreadGates(thread);
  return (
    <Menu onOpenChange={(open) => onOpenChange?.(open)}>
      <SharedTooltipTrigger
        label="Snooze (S)"
        render={
          <MenuTrigger
            disabled={!canSnoozeNow}
            render={
              <Button
                ref={button}
                size="icon-xs"
                variant="ghost-muted"
                tabIndex={-1}
                aria-label="Snooze"
                onClick={(event) => event.stopPropagation()}
              />
            }
          />
        }
      >
        <ClockIcon aria-hidden />
      </SharedTooltipTrigger>
      <MenuPopup
        align="end"
        // The keys work on the tree, and this button is gone once the pointer leaves the row.
        finalFocus={() => button.current?.closest<HTMLElement>("[role=tree]") ?? true}
        // React passes a popup's events on to the row that holds it.
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <SnoozePresetItems thread={thread} onSnoozeUntil={onSnoozeUntil} />
      </MenuPopup>
    </Menu>
  );
}

export interface ThreadRowContextMenuProps {
  readonly open: boolean;
  readonly anchor: OutlineMenuAnchor;
  readonly onOpenChange: (open: boolean) => void;
  readonly thread: CombThread | null;
  readonly onToggleSettled: (thread: CombThread) => void;
  readonly onWake: (thread: CombThread) => void;
  readonly onSnoozeUntil: SnoozeUntil;
  readonly onTogglePinned: (thread: CombThread) => void;
  readonly onMarkRead: (thread: CombThread) => void;
  readonly onMarkUnread: (thread: CombThread) => void;
  readonly batchBusy?: boolean | undefined;
  readonly onNewThreadInProject?: ((thread: CombThread) => void) | undefined;
  readonly onOpenThread: (thread: CombThread) => void;
}

export function ThreadRowContextMenu({
  open,
  anchor,
  onOpenChange,
  thread: current,
  onToggleSettled,
  onWake,
  onSnoozeUntil,
  onTogglePinned,
  onMarkRead,
  onMarkUnread,
  batchBusy = false,
  onNewThreadInProject,
  onOpenThread,
}: ThreadRowContextMenuProps) {
  const thread = useHeld(current);
  const { canSnoozeNow, canMarkUnread } = useThreadGates(thread);
  if (thread === null) return null;
  const { unread, project } = thread;
  // Settling would cancel the resume at reset.
  const holdsLimit = thread.state !== "settled" && isLimitStopped(thread);
  return (
    <Menu open={open && current !== null} onOpenChange={(next) => onOpenChange(next)}>
      <MenuPopup align="start" className="w-60" {...popupAnchor(anchor)}>
        <MenuItem disabled={holdsLimit || batchBusy} onClick={() => onToggleSettled(thread)}>
          {thread.state === "settled" ? "Unsettle" : "Settle"}
          {holdsLimit ? (
            <MenuItemDetail>Stopped on a usage limit</MenuItemDetail>
          ) : (
            <MenuShortcut>E</MenuShortcut>
          )}
        </MenuItem>
        {thread.state === "snoozed" ? (
          <MenuItem disabled={batchBusy} onClick={() => onWake(thread)}>
            Wake
            <MenuShortcut>S</MenuShortcut>
          </MenuItem>
        ) : (
          <MenuSub>
            <MenuSubTrigger disabled={!canSnoozeNow || batchBusy}>
              <span className="flex-1">Snooze</span>
              <MenuShortcut>S</MenuShortcut>
            </MenuSubTrigger>
            <MenuSubPopup>
              <SnoozePresetItems thread={thread} onSnoozeUntil={onSnoozeUntil} />
            </MenuSubPopup>
          </MenuSub>
        )}
        <MenuItem disabled={batchBusy} onClick={() => onTogglePinned(thread)}>
          {thread.pinned ? "Unpin" : "Pin"}
          <MenuShortcut>P</MenuShortcut>
        </MenuItem>
        <MenuItem
          disabled={batchBusy || (!unread && !canMarkUnread)}
          onClick={() => (unread ? onMarkRead(thread) : onMarkUnread(thread))}
        >
          {unread ? "Mark as read" : "Mark as unread"}
          <MenuShortcut>U</MenuShortcut>
        </MenuItem>
        <MenuSeparator />
        {onNewThreadInProject === undefined || project.label === NO_PROJECT_LABEL ? null : (
          <MenuItem onClick={() => onNewThreadInProject(thread)}>
            <MenuItemLabel>
              New thread in <bdi>{project.label}</bdi>
            </MenuItemLabel>
          </MenuItem>
        )}
        <MenuItem onClick={() => onOpenThread(thread)}>
          Open full thread
          <MenuShortcut>O</MenuShortcut>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export interface GroupHeaderContextMenuProps {
  readonly open: boolean;
  readonly anchor: OutlineMenuAnchor;
  readonly onOpenChange: (open: boolean) => void;
  readonly row: GroupRow | null;
  /** The whole text of the item, such as "New thread in t3code". Null leaves the item out. */
  readonly newThreadLabel: string | null;
  readonly onNewThread?: ((row: GroupRow) => void) | undefined;
  /** Whether the filter already shows only this group. */
  readonly filtered: boolean;
  /** Sets the filter to this group, or clears it when `filtered`. */
  readonly onFilterGroup: (row: GroupRow) => void;
  /** How many threads of this group a review would offer. */
  readonly eligibleSettleCount?: number | undefined;
  /** Opens the review of those threads. Without it the item is left out. */
  readonly onReviewEligible?: ((row: GroupRow) => void) | undefined;
  readonly onToggleOpen: (row: GroupRow) => void;
  readonly onExpandAll: () => void;
  readonly onCollapseAll: () => void;
  readonly hasCustomExpansion: boolean;
  readonly onResetExpansion: () => void;
}

export function GroupHeaderContextMenu({
  open,
  anchor,
  onOpenChange,
  row: current,
  newThreadLabel,
  onNewThread,
  filtered,
  onFilterGroup,
  eligibleSettleCount = 0,
  onReviewEligible,
  onToggleOpen,
  onExpandAll,
  onCollapseAll,
  hasCustomExpansion,
  onResetExpansion,
}: GroupHeaderContextMenuProps) {
  const row = useHeld(current);
  if (row === null) return null;
  const { group } = row;
  // Pinned mixes projects and accounts, so it can only be folded.
  const isPinned = isPinnedGroup(group);
  return (
    <Menu open={open && current !== null} onOpenChange={(next) => onOpenChange(next)}>
      <MenuPopup align="start" className="w-60" {...popupAnchor(anchor)}>
        {isPinned ? null : (
          <>
            {newThreadLabel === null || onNewThread === undefined ? null : (
              <MenuItem onClick={() => onNewThread(row)}>
                <MenuItemLabel>{newThreadLabel}</MenuItemLabel>
              </MenuItem>
            )}
            <MenuItem onClick={() => onFilterGroup(row)}>
              <MenuItemLabel>
                {filtered ? (
                  `Clear ${DIMENSION_LABELS[group.dimension]} filter`
                ) : (
                  <>
                    Show only <bdi>{group.label}</bdi>
                  </>
                )}
              </MenuItemLabel>
            </MenuItem>
            {onReviewEligible === undefined ? null : (
              <MenuItem disabled={eligibleSettleCount === 0} onClick={() => onReviewEligible(row)}>
                {eligibleSettleCount === 0
                  ? "No eligible threads"
                  : `Review ${eligibleSettleCount} eligible ${eligibleSettleCount === 1 ? "thread" : "threads"}…`}
              </MenuItem>
            )}
          </>
        )}
        <MenuItem onClick={() => onToggleOpen(row)}>{row.open ? "Collapse" : "Expand"}</MenuItem>
        {isPinned ? null : <MenuSeparator />}
        <MenuItem onClick={() => onExpandAll()}>Expand all</MenuItem>
        <MenuItem onClick={() => onCollapseAll()}>Collapse all</MenuItem>
        {hasCustomExpansion ? (
          <MenuItem onClick={() => onResetExpansion()}>Reset expansion</MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

export interface AccountProjectPickerPopoverProps {
  readonly open: boolean;
  readonly anchor: OutlineMenuAnchor;
  readonly onOpenChange: (open: boolean) => void;
  readonly accountLabel: string;
  /** Every project the account can start in, with or without threads. */
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly onSelect: (project: EnvironmentProject) => void;
}

export function AccountProjectPickerPopover({
  open,
  anchor,
  onOpenChange,
  accountLabel,
  projects,
  onSelect,
}: AccountProjectPickerPopoverProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Popover open={open} onOpenChange={(next) => onOpenChange(next)}>
      <PopoverPopup
        align="start"
        width="sm"
        padding="none"
        aria-label={`New thread using ${accountLabel}`}
        initialFocus={input}
        {...popupAnchor(anchor)}
      >
        <ProjectPicker
          input={input}
          accountLabel={accountLabel}
          projects={projects}
          onSelect={(project) => {
            onOpenChange(false);
            onSelect(project);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}

/** Mounted only while the popover is open, so each opening starts with an empty search. */
function ProjectPicker({
  input,
  accountLabel,
  projects,
  onSelect,
}: {
  input: RefObject<HTMLInputElement | null>;
  accountLabel: string;
  projects: ReadonlyArray<EnvironmentProject>;
  onSelect: (project: EnvironmentProject) => void;
}) {
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(0);

  const wanted = query.trim().toLowerCase();
  const shown = projects.filter((project) => project.title.toLowerCase().includes(wanted));
  const active = Math.min(picked, shown.length - 1);
  const titles = projects.map((project) => project.title);
  const isAmbiguous = (title: string) => titles.indexOf(title) !== titles.lastIndexOf(title);

  const moveTo = (index: number) => {
    setPicked(index);
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="flex flex-col">
      <p className="truncate px-3 pt-2.5 pb-1.5 text-xs font-medium text-muted-foreground">
        New thread using <bdi>{accountLabel}</bdi>
      </p>
      <label className="flex h-8 items-center gap-1.5 border-b border-border/70 px-3 focus-within:border-ring">
        <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Search projects"
          aria-autocomplete="list"
          aria-expanded={shown.length > 0}
          aria-controls={listId}
          aria-activedescendant={active < 0 ? undefined : `${listId}-${active}`}
          placeholder="Search projects…"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setPicked(0);
            list.current?.scrollTo({ top: 0 });
          }}
          onKeyDown={(event) => {
            // Safari ends the composition before the Enter that accepts it, which still says 229.
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            // Escape is the popover's own.
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (shown.length === 0) return;
              const step = event.key === "ArrowDown" ? 1 : -1;
              moveTo((active + step + shown.length) % shown.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              const project = shown[active];
              if (project !== undefined) onSelect(project);
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
      </label>
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label="Projects"
        // Keeps the focus in the search, where the keys work.
        onMouseDown={(event) => event.preventDefault()}
        className={cn("max-h-64 overflow-y-auto overscroll-contain p-1", active < 0 && "hidden")}
      >
        {shown.map((project, index) => (
          <button
            key={`${project.environmentId}:${project.id}`}
            id={`${listId}-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={index === active}
            onPointerMove={(event) => {
              // Rows that scroll past a resting pointer must not take the pick from the keys.
              if (event.movementX !== 0 || event.movementY !== 0) setPicked(index);
            }}
            onClick={() => onSelect(project)}
            className={cn(
              "flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left text-xs text-foreground outline-none",
              index === active && "bg-accent text-accent-foreground",
            )}
          >
            <ProjectFavicon project={project} className="size-3.5 shrink-0" defer />
            <span dir="auto" className="min-w-0 flex-1 truncate">
              {project.title}
            </span>
            {isAmbiguous(project.title) ? (
              <span className="max-w-28 truncate text-2xs text-muted-foreground">
                {project.workspaceRoot}
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {active < 0 ? (
        <p role="status" className="px-3 py-2.5 text-xs text-muted-foreground">
          {projects.length === 0 ? "No projects for this account" : "No matching projects"}
        </p>
      ) : null}
    </div>
  );
}

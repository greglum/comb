/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import {
  BotIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleUserIcon,
  FolderIcon,
} from "lucide-react";

import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { QUEUE_GROUPS } from "../cuts";
import type { CombSettings } from "../combSettings";
import { DIMENSION_LABELS, SORT_LABELS } from "../labels";
import type { CombDimension, CombSort } from "../types";
import { combShortcutLabel } from "../useCombSidebar";

const GROUP_ICONS = {
  state: CircleAlertIcon,
  project: FolderIcon,
  account: CircleUserIcon,
  agent: BotIcon,
} as const satisfies Record<(typeof QUEUE_GROUPS)[number], unknown>;

/** Older cuts may still store "oldest" or "title"; they keep working but are not offered. */
const MENU_SORTS = ["attention", "recent"] as const satisfies ReadonlyArray<CombSort>;

/** What Comb's own keys do, as a legend. The keys themselves live in `useCombKeys`. */
const COMB_SHORTCUTS = [
  ["J / K", "Move"],
  ["Enter", "Focus / Expand"],
  ["O", "Open full thread"],
  ["E", "Settle"],
  ["S", "Snooze"],
  ["P", "Pin"],
  ["U", "Read / Unread"],
  ["/", "Search"],
  ["G", "Group & display"],
  ["V", "Urgency / Project"],
  ["N", "New thread"],
  ["Shift+N", "New thread in…"],
  ["Space", "Focus view"],
  ["Esc", "Back"],
] as const;

export interface DisplayMenuProps {
  readonly settings: CombSettings;
  readonly unreadCount: number;
  readonly onMarkAllRead: () => void;
  /** Opens the review of what can be settled in the current view. Without it the item is left out. */
  readonly onReviewSettle?: (() => void) | undefined;
  readonly eligibleSettleCount?: number | undefined;
  readonly onResetLayout: () => void;
  /** Leave out to let the menu open and close by itself. */
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  /** Whether the outline has any heading that can close. */
  readonly hasCollapsibleGroups?: boolean | undefined;
  /** Whether any group was opened or closed against its default. */
  readonly hasCustomExpansion?: boolean | undefined;
  readonly onExpandAll?: (() => void) | undefined;
  readonly onCollapseAll?: (() => void) | undefined;
  readonly onResetExpansion?: (() => void) | undefined;
}

export function DisplayMenu({
  settings,
  unreadCount,
  onMarkAllRead,
  onReviewSettle,
  eligibleSettleCount,
  onResetLayout,
  open,
  onOpenChange,
  hasCollapsibleGroups = false,
  hasCustomExpansion = false,
  onExpandAll,
  onCollapseAll,
  onResetExpansion,
}: DisplayMenuProps) {
  const { cut } = settings;
  const groupBy = cut.groupBy[0];
  const isFamily = groupBy === "agent";
  const groupLabel = DIMENSION_LABELS[groupBy];
  const canResetExpansion = hasCustomExpansion && onResetExpansion !== undefined;
  const showExpansion =
    hasCollapsibleGroups &&
    (onExpandAll !== undefined || onCollapseAll !== undefined || canResetExpansion);

  return (
    <Menu
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined
        ? {}
        : { onOpenChange: (next: boolean) => onOpenChange(next) })}
    >
      <SharedTooltipTrigger
        label="Group & display options (G)"
        side="bottom"
        render={
          <MenuTrigger
            aria-label={`Group by: ${groupLabel}. Group & display options`}
            render={
              <button
                type="button"
                className="flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-sidebar-border/60 bg-sidebar-control-surface/70 px-2 text-xs text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-control-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-sidebar-control-surface"
              />
            }
          />
        }
      >
        <span className="max-w-20 truncate">{groupLabel}</span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
      </SharedTooltipTrigger>
      <MenuPopup align="end" className="w-60">
        <MenuGroup>
          <MenuGroupLabel>Group by</MenuGroupLabel>
          <MenuRadioGroup
            aria-label="Group by"
            value={groupBy}
            onValueChange={(next: CombDimension) => settings.editCut({ groupBy: [next] })}
          >
            {QUEUE_GROUPS.map((dimension) => {
              const Icon = GROUP_ICONS[dimension];
              return (
                <MenuRadioItem key={dimension} value={dimension} closeOnClick>
                  <span className="flex items-center gap-2">
                    <Icon
                      aria-hidden
                      className={cn(dimension !== groupBy && "text-muted-foreground")}
                    />
                    <span className="flex-1">{DIMENSION_LABELS[dimension]}</span>
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              );
            })}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>Sort</MenuGroupLabel>
          <MenuRadioGroup
            aria-label="Sort"
            value={cut.sort}
            onValueChange={(sort: CombSort) => settings.editCut({ sort })}
          >
            {MENU_SORTS.map((sort) => (
              <MenuRadioItem key={sort} value={sort} closeOnClick>
                <span className="flex items-center justify-between gap-3">
                  <span>{SORT_LABELS[sort]}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>Show</MenuGroupLabel>
          <MenuCheckboxItem
            checked={isFamily || cut.includeSubagents}
            disabled={isFamily}
            indicatorPlacement="end"
            onCheckedChange={(includeSubagents) => settings.editCut({ includeSubagents })}
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">Subagents</span>
              {isFamily ? <MenuItemDetail>On in Family</MenuItemDetail> : null}
            </span>
          </MenuCheckboxItem>
          <MenuCheckboxItem
            checked={cut.includeSettled}
            indicatorPlacement="end"
            onCheckedChange={(includeSettled) => settings.editCut({ includeSettled })}
          >
            Settled threads
          </MenuCheckboxItem>
        </MenuGroup>
        <MenuSeparator />
        {showExpansion ? (
          <>
            <MenuGroup aria-label="Expansion">
              {onExpandAll === undefined ? null : (
                <MenuItem onClick={() => onExpandAll()}>Expand all groups</MenuItem>
              )}
              {onCollapseAll === undefined ? null : (
                <MenuItem onClick={() => onCollapseAll()}>Collapse all groups</MenuItem>
              )}
              {canResetExpansion ? (
                <MenuItem onClick={() => onResetExpansion()}>Reset expansion</MenuItem>
              ) : null}
            </MenuGroup>
            <MenuSeparator />
          </>
        ) : null}
        {unreadCount > 0 ? (
          <MenuItem onClick={onMarkAllRead}>
            <span>Mark matching as read</span>
            <MenuItemDetail>{unreadCount}</MenuItemDetail>
          </MenuItem>
        ) : null}
        {onReviewSettle === undefined ? null : (
          <MenuItem onClick={() => onReviewSettle()}>
            <span>Review threads to settle…</span>
            {eligibleSettleCount === undefined ? null : (
              <MenuItemDetail>{eligibleSettleCount}</MenuItemDetail>
            )}
          </MenuItem>
        )}
        <MenuItem onClick={onResetLayout}>Reset column width</MenuItem>
        <MenuSeparator />
        <MenuSub>
          <MenuSubTrigger>Keyboard shortcuts</MenuSubTrigger>
          <MenuSubPopup className="w-56">
            {[...COMB_SHORTCUTS, [combShortcutLabel(), "Open / close Comb"] as const].map(
              ([keys, label]) => (
                // Items only so that the arrow keys and a screen reader can reach each line.
                <MenuItem key={keys} closeOnClick={false}>
                  <span className="min-w-0 truncate">{label}</span>
                  <kbd className="ms-auto font-sans text-xs font-medium tracking-widest text-popover-foreground/80">
                    {keys}
                  </kbd>
                </MenuItem>
              ),
            )}
          </MenuSubPopup>
        </MenuSub>
      </MenuPopup>
    </Menu>
  );
}

/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { canSnooze } from "@t3tools/client-runtime/state/thread-settled";
import {
  BotIcon,
  CheckIcon,
  EllipsisIcon,
  Maximize2Icon,
  Minimize2Icon,
  Undo2Icon,
} from "lucide-react";
import type { ReactNode } from "react";

import { isTrailingDoubleClick } from "../../components/Sidebar.logic";
import { canMarkLatestRunUnread } from "../../components/threadActionMenu.logic";
import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useQuietThreadShell } from "../../state/entities";
import { textDirection } from "../../textDirection";
import { canToggleSettled, prSummaryLabel, shownState, stateLabelOf } from "../cuts";
import type { CombData } from "../host";
import { CombProjectIcon, CombProviderIcon, StateMark } from "../marks";
import { PaneHeader, type PaneBack } from "../panes/PaneHeader";
import type { CombThread } from "../types";
import type { CombActions } from "../useCombActions";

function Action({
  label,
  shortcut,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  shortcut: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={`${label} (${shortcut})`}
      side="bottom"
      render={
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** The threads that work together with this one. */
function Family({
  thread,
  data,
  onOpenThread,
}: {
  thread: CombThread;
  data: CombData;
  onOpenThread: (key: string) => void;
}) {
  const family = data.threads
    .filter((each) => each.rootKey === thread.rootKey)
    .toSorted(
      (a, b) =>
        Number(b.key === b.rootKey) - Number(a.key === a.rootKey) || b.activityAt - a.activityAt,
    );
  if (family.length < 2) return null;
  return (
    <Menu>
      <MenuTrigger
        aria-label={`${family.length} agents`}
        render={<Button size="xs" variant="ghost-muted" />}
      >
        <BotIcon aria-hidden />
        <span className="tabular-nums">{family.length}</span>
      </MenuTrigger>
      <MenuPopup align="end" className="w-80">
        <div className="max-h-72 overflow-y-auto">
          {family.map((each) => (
            <MenuItem
              key={each.key}
              aria-current={each.key === thread.key ? "true" : undefined}
              onClick={() => onOpenThread(each.key)}
            >
              <StateMark state={shownState(each)} />
              <span className="sr-only">{stateLabelOf(each, shownState(each))}</span>
              <span
                dir={textDirection(each.title)}
                className={`min-w-0 flex-1 truncate ${each.key === each.rootKey ? "font-medium" : ""}`}
              >
                {each.title}
              </span>
              <CombProviderIcon thread={each} data={data} />
            </MenuItem>
          ))}
        </div>
      </MenuPopup>
    </Menu>
  );
}

function More({
  thread,
  data,
  actions,
  snoozed,
  canSnoozeNow,
  canMarkUnread,
  onSnooze,
}: {
  thread: CombThread;
  data: CombData;
  actions: CombActions;
  snoozed: boolean;
  canSnoozeNow: boolean;
  canMarkUnread: boolean;
  onSnooze: (thread: CombThread) => void;
}) {
  const { unread } = thread;
  const manyMachines = data.threads.some((each) => each.environment.key !== thread.environment.key);
  return (
    <Menu>
      <MenuTrigger aria-label="More" render={<Button size="icon-sm" variant="ghost-muted" />}>
        <EllipsisIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end" className="w-60">
        <MenuItem onClick={() => actions.togglePinned(thread)}>
          {thread.pinned ? "Unpin" : "Pin"}
          <MenuShortcut>P</MenuShortcut>
        </MenuItem>
        <MenuItem disabled={!snoozed && !canSnoozeNow} onClick={() => onSnooze(thread)}>
          {snoozed ? "Wake" : "Snooze"}
          <MenuShortcut>S</MenuShortcut>
        </MenuItem>
        <MenuItem
          disabled={!unread && !canMarkUnread}
          onClick={() => (unread ? actions.markRead(thread) : actions.markUnread(thread))}
        >
          {unread ? "Mark as read" : "Mark as unread"}
          <MenuShortcut>U</MenuShortcut>
        </MenuItem>
        <MenuItem onClick={() => actions.open(thread)}>
          Open full thread
          <MenuShortcut>O</MenuShortcut>
        </MenuItem>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>
            {[
              thread.model.label,
              thread.account.label,
              ...(manyMachines ? [thread.environment.label] : []),
            ].join(", ")}
          </MenuGroupLabel>
          {thread.prSummary !== undefined && thread.prSummary.total > 0 ? (
            <MenuGroupLabel>{prSummaryLabel(thread.prSummary)}</MenuGroupLabel>
          ) : null}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

function snoozedUntil(until: number): string {
  const when = new Date(until).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  return `Snoozed until ${when}`;
}

/** One line, like a Mac window title: what it is, where it runs, and what can be done with it. */
export function ThreadHeader({
  thread,
  data,
  actions,
  alerts,
  leftmost,
  back,
  focused,
  onFocus,
  onSettle,
  onSnooze,
  onOpenThread,
}: {
  thread: CombThread;
  data: CombData;
  actions: CombActions;
  /** What other threads need, where no list beside this one says it. */
  alerts: ReactNode;
  leftmost: boolean;
  back: PaneBack | null;
  focused: boolean;
  /** Null where the thread already has the whole window. */
  onFocus: (() => void) | null;
  onSettle: (thread: CombThread) => void;
  onSnooze: (thread: CombThread) => void;
  onOpenThread: (key: string) => void;
}) {
  const shell = useQuietThreadShell(thread.ref);
  const state = shownState(thread);
  const settled = state === "settled";
  const snoozed = state === "snoozed";
  const canSnoozeNow =
    shell !== null && canSnooze(shell, { now: new Date(data.now).toISOString() });
  return (
    <div className="relative shrink-0">
      <PaneHeader leftmost={leftmost} back={back}>
        <CombProjectIcon thread={thread} data={data} className="size-4" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2
            dir={textDirection(thread.title)}
            className="truncate text-sm leading-4 font-medium text-foreground"
          >
            {thread.title}
          </h2>
          <p dir="auto" className="truncate text-xs leading-4 text-muted-foreground">
            {thread.snoozedUntil
              ? snoozedUntil(thread.snoozedUntil)
              : [thread.project.label, thread.branch, thread.account.label, thread.model.label]
                  .filter(Boolean)
                  .join(" · ")}
          </p>
        </div>
        {alerts}
        <div role="group" aria-label="Thread actions" className="flex shrink-0 items-center gap-2">
          <div className="flex items-center gap-1">
            <Family thread={thread} data={data} onOpenThread={onOpenThread} />
            <More
              thread={thread}
              data={data}
              actions={actions}
              snoozed={snoozed}
              canSnoozeNow={canSnoozeNow}
              canMarkUnread={canMarkLatestRunUnread(shell?.latestRun, shell?.source)}
              onSnooze={onSnooze}
            />
            {onFocus === null ? null : (
              <Action
                label={focused ? "Show the list" : "Focus"}
                shortcut="Space"
                onClick={onFocus}
              >
                {focused ? <Minimize2Icon /> : <Maximize2Icon />}
              </Action>
            )}
          </div>
          {/* Being done with a thread is what Comb is for, so it alone looks like a button. */}
          {canToggleSettled(thread) ? (
            <SharedTooltipTrigger
              label={`${settled ? "Unsettle" : "Settle"} (E)`}
              side="bottom"
              render={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={(event) => {
                    // By the second click this can already be the header of the next thread.
                    if (!isTrailingDoubleClick(event.detail)) onSettle(thread);
                  }}
                />
              }
            >
              {settled ? <Undo2Icon aria-hidden /> : <CheckIcon aria-hidden />}
              {settled ? "Unsettle" : "Settle"}
            </SharedTooltipTrigger>
          ) : null}
        </div>
      </PaneHeader>
      {/* Laid over the header, so its height and drag region stay as they are. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 border-b border-border/40"
      />
    </div>
  );
}

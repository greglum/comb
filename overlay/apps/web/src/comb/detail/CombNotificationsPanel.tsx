/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { formatCompactRelativeElapsed } from "@t3tools/client-runtime/relative-time";
import { useMessages } from "gt-react";
import {
  BanIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleXIcon,
  ClockIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  UserPlusIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import type { CombData } from "../host";
import {
  clearHistory,
  dismiss,
  isUnreadNotification,
  markAllRead,
  markRead,
  type CombNotificationItem,
  type CombNotificationKind,
} from "../combNotifications";
import type { CombThread } from "../types";
import { useCombNotifications } from "../useCombNotifications";

type View = "unread" | "history";

const KINDS: Readonly<
  Record<
    CombNotificationKind,
    { readonly label: string; readonly icon: LucideIcon; readonly tone: string }
  >
> = {
  approval: { label: "Approval", icon: ShieldQuestionIcon, tone: "text-(--comb-attention-ink)" },
  question: {
    label: "Question",
    icon: MessageCircleQuestionIcon,
    tone: "text-(--comb-attention-ink)",
  },
  action: { label: "Action", icon: CircleAlertIcon, tone: "text-(--comb-attention-ink)" },
  request: { label: "Guest request", icon: UserPlusIcon, tone: "text-(--comb-attention-ink)" },
  failed: { label: "Failed", icon: CircleXIcon, tone: "text-foreground" },
  limited: { label: "Limit", icon: ClockIcon, tone: "text-(--comb-attention-ink)" },
  permission_denied: { label: "Permission denied", icon: BanIcon, tone: "text-foreground" },
  completed: { label: "Completed", icon: CircleCheckIcon, tone: "text-success-foreground" },
};

/**
 * Focuses the panel before the pressed control goes away. Focus left on the page would hand the
 * next key to the outline, which could open or settle another thread. The list box takes it, so
 * the arrow and page keys go on scrolling.
 */
const focusPanel = (from: Element) =>
  from
    .closest("[data-comb-panel]")
    ?.querySelector<HTMLElement>("[data-comb-panel-body]")
    ?.focus({ preventScroll: true });

/** Keeps the focus near a dismissed row, so several can be dismissed in turn from the keyboard. */
function focusAfterDismiss(from: Element, view: View) {
  const row = from.closest("li");
  const next =
    view === "history"
      ? row?.querySelector<HTMLElement>("button")
      : (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>(
          "[data-comb-dismiss]",
        );
  if (next == null) focusPanel(from);
  else next.focus();
}

function NotificationRow({
  item,
  thread,
  ready,
  view,
  nowMs,
  onOpenThread,
}: {
  readonly item: CombNotificationItem;
  /** Null once the thread is gone, or while its machine has not sent it yet. */
  readonly thread: CombThread | null;
  readonly ready: boolean;
  readonly view: View;
  readonly nowMs: number;
  readonly onOpenThread: (key: string) => void;
}) {
  const m = useMessages();
  const titleId = useId();
  const unread = isUnreadNotification(item);
  const unavailable = thread === null && ready;
  const title = thread?.title ?? (unavailable ? "Previous thread" : "Thread");
  const { label, icon: Icon, tone } = KINDS[item.kind];
  const hint = unread ? null : item.dismissedAt === null ? "Read" : "Dismissed";
  const inert = unavailable && !unread;

  return (
    <li
      className={cn(
        "flex min-w-0 items-center gap-1 transition-colors",
        !inert && "hover:bg-accent/50",
      )}
    >
      <button
        type="button"
        aria-disabled={inert || undefined}
        onClick={({ currentTarget }) => {
          if (unavailable && view === "unread") focusPanel(currentTarget);
          markRead(item.id);
          if (!unavailable) {
            onOpenThread(item.threadKey);
          }
        }}
        className={cn(
          "flex min-h-12 min-w-0 flex-1 items-start gap-3 px-2 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          inert ? "cursor-default" : "cursor-pointer",
        )}
      >
        <Icon
          aria-hidden
          className={cn("size-4 shrink-0", unread ? tone : "text-muted-foreground")}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-baseline justify-between gap-3">
            <span
              id={titleId}
              dir={textDirection(title)}
              className={cn(
                "min-w-0 truncate text-sm leading-4",
                unread ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {title}
            </span>
            <span className="flex max-w-[45%] shrink-0 text-xs leading-4 text-muted-foreground tabular-nums">
              <bdi className="min-w-0 truncate">{thread?.project.label ?? item.projectName}</bdi>
              <span className="shrink-0 whitespace-pre">
                {" · "}
                {formatCompactRelativeElapsed(Math.max(0, nowMs - item.occurredAt), m)}
              </span>
            </span>
          </span>
          <span className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs leading-4 text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              <span className={cn(unread && "font-medium text-foreground")}>{label}</span>
              {item.reason === null ? null : ` · ${item.reason}`}
            </span>
            <span className="shrink-0">
              {unavailable ? "Thread unavailable" : null}
              {unavailable && hint !== null ? " · " : null}
              {hint}
              {unread && view === "history" ? <span className="sr-only"> Unread</span> : null}
            </span>
          </span>
        </span>
      </button>
      {/* Kept in the history too, so the ages line up. */}
      <div className="flex w-8 shrink-0 items-center justify-center">
        {unread ? (
          <SharedTooltipTrigger
            label="Dismiss"
            side="left"
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                data-comb-dismiss=""
                aria-label="Dismiss notification"
                aria-describedby={titleId}
                onClick={({ currentTarget }) => {
                  focusAfterDismiss(currentTarget, view);
                  dismiss(item.id);
                }}
              />
            }
          >
            <XIcon aria-hidden />
          </SharedTooltipTrigger>
        ) : null}
      </div>
    </li>
  );
}

function ClearAll() {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button size="xs" variant="ghost-muted" onClick={() => setConfirming(true)}>
        Clear all
      </Button>
    );
  }
  return (
    <div
      role="group"
      aria-label="Clear all notifications?"
      className="flex flex-wrap items-center gap-1"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Comb's own Escape would step back from the picked status instead.
        event.preventDefault();
        focusPanel(event.currentTarget);
        setConfirming(false);
      }}
    >
      <span className="px-1 text-xs text-muted-foreground">Clear all?</span>
      <Button
        size="xs"
        variant="outline"
        onClick={({ currentTarget }) => {
          focusPanel(currentTarget);
          clearHistory();
        }}
      >
        Confirm
      </Button>
      <Button
        autoFocus
        size="xs"
        variant="ghost-muted"
        onClick={({ currentTarget }) => {
          focusPanel(currentTarget);
          setConfirming(false);
        }}
      >
        Cancel
      </Button>
    </div>
  );
}

const EMPTY_TEXT: Readonly<Record<View, { readonly title: string; readonly detail: string }>> = {
  unread: {
    title: "All caught up",
    detail: "New approvals, questions, failures and completions appear here.",
  },
  history: {
    title: "No notification history yet",
    detail: "Recent thread activity on this device will appear here.",
  },
};

/** What happened across the whole fleet, whatever the outline is filtered to. */
export function CombNotificationsPanel({
  data,
  onOpenThread,
}: {
  readonly data: CombData;
  /** Takes a key, since a thread can be opened before its machine has sent it. */
  readonly onOpenThread: (key: string) => void;
}) {
  const items = useCombNotifications();
  const [view, setView] = useState<View>("unread");
  const unread = items.filter(isUnreadNotification);
  const shown = view === "unread" ? unread : items;
  const threads = new Map(data.threads.map((thread) => [thread.key, thread] as const));

  return (
    <section
      aria-label="Notifications"
      data-comb-panel=""
      tabIndex={-1}
      className="mx-auto flex min-h-64 w-full max-w-5xl flex-1 flex-col px-4 pt-4 pb-8 outline-none @[448px]/cockpit:px-6 @[700px]/cockpit:min-h-0 @[700px]/cockpit:pt-6 @[1100px]/cockpit:px-8 @[1100px]/cockpit:pb-10"
    >
      <h2 className="sr-only">Notifications</h2>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-3">
        <ToggleGroup
          aria-label="Notifications shown"
          variant="default"
          size="sm"
          value={[view]}
          // Pressing the view already shown reports none, and one is always shown.
          onValueChange={([next]) => {
            if (next === "unread" || next === "history") setView(next);
          }}
        >
          <Toggle value="unread">Unread</Toggle>
          <Toggle value="history">History</Toggle>
        </ToggleGroup>
        {items.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1">
            {unread.length > 0 ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={({ currentTarget }) => {
                  focusPanel(currentTarget);
                  markAllRead();
                }}
              >
                Mark all read
              </Button>
            ) : null}
            <ClearAll />
          </div>
        ) : null}
      </div>

      {/* Positioned, or the screen reader text in rows out of sight would stretch the page. */}
      <div
        data-comb-panel-body=""
        tabIndex={-1}
        className="relative min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {shown.length === 0 ? (
          <div role="status" className="flex flex-col items-center gap-2 px-4 py-12 text-center">
            <p className="text-sm font-medium text-foreground">{EMPTY_TEXT[view].title}</p>
            <p className="max-w-sm text-sm text-muted-foreground">{EMPTY_TEXT[view].detail}</p>
          </div>
        ) : (
          <ul className="flex min-w-0 flex-col divide-y divide-border/40">
            {shown.map((item) => (
              <NotificationRow
                key={item.id}
                item={item}
                thread={threads.get(item.threadKey) ?? null}
                ready={data.ready}
                view={view}
                nowMs={data.now}
                onOpenThread={onOpenThread}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

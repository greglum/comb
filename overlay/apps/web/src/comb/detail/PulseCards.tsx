/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import * as Schema from "effect/Schema";
import { CheckIcon, ClockIcon } from "lucide-react";
import { useState } from "react";

import { isTrailingDoubleClick } from "../../components/Sidebar.logic";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import { canToggleSettled, isLimitStopped, shownState } from "../cuts";
import type { CombData } from "../host";
import { PULSE_LABELS } from "../labels";
import { StateMark } from "../marks";
import { outlinePaneTarget } from "../outline/outlineFocusTarget";
import { type FleetPulseAccount, LIVE_STATES, type CombCounts, type CombThread } from "../types";
import { type AccountCapacity, CAPACITY_TONE } from "./accountCapacity";
import { AccountIcon, type useAccountCapacity } from "./accountParts";
import { ACCOUNT_SORTS, sortAccountRows } from "./accountSort";
import { AccountSortMenu } from "./AccountSortMenu";
import { AttentionPreviewPanel, AttentionPreviewToggle } from "./AttentionPreview";
import { BentoCard } from "./BentoCard";
import { CapacityBar } from "./FleetCharts";

/** Rows drawn per card. The rest are one press away in the queue. */
const ATTENTION_LIMIT = 25;

function formatLimitResetTime(iso: string, nowMs: number): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  if (date.getTime() <= nowMs) return "Reset passed";
  const now = new Date(nowMs);
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "Limit · resets 4:30 PM", with `lead` in front of "Limit" or in its place. */
function limitLabel(lead: string, resetAt: string | null, nowMs: number): string {
  const reset = resetAt === null ? null : formatLimitResetTime(resetAt, nowMs);
  if (reset === "Reset passed") return `${lead} · Reset passed`;
  return reset === null ? lead : `${lead} · resets ${reset}`;
}

/** The text color of the info badge is too faint on the row of a picked account. */
function LimitText({ children }: { readonly children: string }) {
  return <span className="text-(--comb-attention-ink)">{children}</span>;
}

const settleButtonOf = (row: Element) => row.querySelector<HTMLElement>("[data-attention-settle]");

/**
 * A settled row takes its focused button with it, so the next row gets the focus. After the last
 * one it is the outline, or the pane around Home where a narrow window draws no outline. React runs
 * this cleanup just before it removes the row, also when the whole card goes, and a settle that
 * fails never gets here.
 */
function passFocusOnLeave(row: HTMLElement | null) {
  if (row === null) return;
  return () => {
    const button = settleButtonOf(row);
    if (button === null || button !== document.activeElement) return;
    const next = row.nextElementSibling ?? row.previousElementSibling;
    const target =
      next === null
        ? (outlinePaneTarget() ?? row.closest<HTMLElement>('[data-comb-column="detail"]'))
        : (settleButtonOf(next) ?? next.querySelector("button"));
    target?.focus({ preventScroll: next === null });
  };
}

function AttentionRow({
  thread,
  expanded,
  onExpand,
  kind,
  nowMs,
  onOpen,
  onSettle,
}: {
  readonly thread: CombThread;
  readonly expanded: boolean;
  readonly onExpand: (open: boolean) => void;
  readonly kind: "needsYou" | "blocked";
  readonly nowMs: number;
  readonly onOpen: (thread: CombThread) => void;
  /** Left out where settling would throw away a recovery the thread still offers. */
  readonly onSettle?: (thread: CombThread) => void;
}) {
  const state = shownState(thread);
  const limitStopped = kind === "blocked" && isLimitStopped(thread);
  const noteText = limitStopped && thread.note === "Usage limit reached" ? null : thread.note;

  return (
    <div ref={passFocusOnLeave} data-attention-preview={expanded ? "" : undefined}>
      <div
        className="group/row flex items-center gap-1 rounded-md transition-colors hover:bg-accent/50"
        // Settling moves the next row under the pointer, and the second click is not for that one.
        onClickCapture={(event) => {
          if (isTrailingDoubleClick(event.detail)) event.stopPropagation();
        }}
      >
        <button
          type="button"
          onClick={() => onOpen(thread)}
          className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {kind === "needsYou" ? null : limitStopped ? (
            <ClockIcon aria-hidden className="mt-1 size-3 shrink-0 text-(--comb-attention-ink)" />
          ) : (
            <StateMark state={state} className="mt-1" />
          )}
          <span className="sr-only">{limitStopped ? "Usage limit" : PULSE_LABELS[state]}</span>
          <span className={cn("flex min-w-0 flex-1 flex-col", kind === "needsYou" && "ps-5")}>
            <span className="flex min-w-0 items-center justify-between gap-2">
              <span
                dir={textDirection(thread.title)}
                className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
              >
                {thread.title}
              </span>
              <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
                <bdi>{thread.project.label}</bdi>
                <span className="hidden @md:inline">
                  {" · "}
                  <bdi>{thread.account.label}</bdi>
                </span>
              </span>
            </span>
            {kind === "blocked" || noteText !== null ? (
              <span className="flex min-w-0 items-center gap-1.5">
                {kind !== "blocked" ? null : limitStopped ? (
                  <Badge size="sm" variant="info">
                    <LimitText>{limitLabel("Limit", thread.limitResetAt, nowMs)}</LimitText>
                  </Badge>
                ) : (
                  <Badge size="sm" variant="outline">
                    Failed
                  </Badge>
                )}
                {noteText === null ? null : (
                  <span dir="auto" className="min-w-0 truncate text-xs text-muted-foreground">
                    {noteText}
                  </span>
                )}
              </span>
            ) : null}
          </span>
        </button>
        {kind === "needsYou" ? (
          <AttentionPreviewToggle thread={thread} open={expanded} onOpenChange={onExpand} />
        ) : null}
        {onSettle === undefined ? null : !canToggleSettled(thread) ? (
          // As wide as the button below, so the project names line up.
          <span className="me-1 w-7 shrink-0 sm:w-6" />
        ) : (
          <div className="me-1 flex w-7 shrink-0 justify-end opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 sm:w-6 pointer-coarse:opacity-100">
            <SharedTooltipTrigger
              label="Settle"
              side="left"
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  data-attention-settle=""
                  aria-label={`Settle ${thread.title}`}
                  // The next row's button gets the focus, and a held Enter must not go on to it.
                  onKeyDown={(event) => {
                    if (event.repeat && event.key === "Enter") event.preventDefault();
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSettle(thread);
                  }}
                />
              }
            >
              <CheckIcon aria-hidden />
            </SharedTooltipTrigger>
          </div>
        )}
      </div>
      {expanded ? <AttentionPreviewPanel thread={thread} onOpen={onOpen} /> : null}
    </div>
  );
}

/** The threads that wait on the user, newest first. */
export function AttentionSection({
  title,
  state,
  threads,
  kind,
  nowMs,
  onShowAll,
  onOpen,
  onSettle,
}: {
  readonly title: string;
  readonly state: "needsYou" | "failed";
  readonly threads: ReadonlyArray<CombThread>;
  readonly kind: "needsYou" | "blocked";
  readonly nowMs: number;
  readonly onShowAll: () => void;
  readonly onOpen: (thread: CombThread) => void;
  readonly onSettle?: (thread: CombThread) => void;
}) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  return (
    <BentoCard
      title={title}
      lead={<StateMark state={state} />}
      count={<span className="text-xs text-muted-foreground tabular-nums">{threads.length}</span>}
      aside={
        <Button size="xs" variant="ghost-muted" onClick={onShowAll}>
          Filter in queue<span className="sr-only">: {title}</span>
        </Button>
      }
    >
      <div className="flex flex-col gap-0.5">
        {threads.slice(0, ATTENTION_LIMIT).map((thread) => (
          <AttentionRow
            key={thread.key}
            thread={thread}
            expanded={expandedKey === thread.key}
            onExpand={(open) => setExpandedKey(open ? thread.key : null)}
            kind={kind}
            nowMs={nowMs}
            onOpen={onOpen}
            {...(onSettle === undefined ? {} : { onSettle })}
          />
        ))}
      </div>
      {threads.length > ATTENTION_LIMIT ? (
        <p className="px-2 py-1 text-xs text-muted-foreground tabular-nums">
          Showing {ATTENTION_LIMIT} of {threads.length}. Filter in queue to see the rest.
        </p>
      ) : null}
    </BentoCard>
  );
}

function LiveCounts({ counts }: { readonly counts: CombCounts }) {
  return (
    <span className="flex shrink-0 items-center gap-2 tabular-nums">
      {LIVE_STATES.filter((state) => counts[state] > 0).map((state) => (
        <span key={state} className="flex items-center gap-1 text-xs text-(--comb-capacity-ink)">
          <StateMark state={state} />
          {counts[state]}
          <span className="sr-only"> {PULSE_LABELS[state]}</span>
        </span>
      ))}
    </span>
  );
}

const wordsUsed = (capacity: AccountCapacity | null) =>
  capacity !== null && capacity.label.endsWith(" used");

/** The card's header says "left" once for every row; a share that is used always says so itself. */
function CapacityLabel({ capacity }: { readonly capacity: AccountCapacity }) {
  const { label, resetsIn } = capacity;
  const isLeft = label.endsWith(" left");
  return (
    <SharedTooltipTrigger
      label={capacity.detail}
      className="whitespace-pre-line"
      side="top"
      render={
        <span
          className={cn(
            "col-start-5 row-start-1 min-w-9 text-right text-xs whitespace-nowrap tabular-nums",
            CAPACITY_TONE[capacity.tone],
          )}
        />
      }
    >
      {isLeft ? label.slice(0, -" left".length) : label}
      {isLeft ? <span className="sr-only"> left</span> : null}
      {resetsIn === null ? null : (
        <>
          <span className="hidden @[440px]:inline"> · {resetsIn}</span>
          <span className="sr-only @[440px]:hidden"> · {resetsIn}</span>
        </>
      )}
    </SharedTooltipTrigger>
  );
}

/**
 * One account that filters the outline, in one line unless some of its threads are stopped. Its
 * tracks come from the list, so every bar lines up.
 */
function AccountRow({
  account,
  capacity,
  active,
  data,
  onClick,
}: {
  readonly account: FleetPulseAccount;
  readonly capacity: AccountCapacity | null;
  readonly active: boolean;
  readonly data: CombData;
  readonly onClick: () => void;
}) {
  const idle = LIVE_STATES.every((state) => account.counts[state] === 0);
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "col-span-full grid min-w-0 cursor-pointer grid-cols-subgrid content-center items-center rounded-md px-2 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        account.limitStopped > 0 ? "min-h-12 py-1" : "h-8 min-h-8",
        active && "bg-accent hover:bg-accent",
      )}
    >
      <span className="col-start-1 row-start-1 flex size-4 items-center justify-center">
        <AccountIcon account={account} data={data} />
      </span>
      <span className="col-start-2 row-start-1 flex min-w-0">
        <SharedTooltipTrigger
          label={account.label}
          side="top"
          render={
            <span
              dir={textDirection(account.label)}
              className="min-w-0 truncate text-sm text-foreground"
            />
          }
        >
          {account.label}
        </SharedTooltipTrigger>
        {idle ? <span className="sr-only">, 0 active</span> : null}
      </span>
      {idle ? null : (
        <span className="col-start-3 row-start-1 flex justify-end">
          <LiveCounts counts={account.counts} />
        </span>
      )}
      {capacity !== null ? (
        <>
          <span className="col-start-4 row-start-1 hidden @[340px]:block">
            <CapacityBar capacity={capacity} size="tight" />
          </span>
          <CapacityLabel capacity={capacity} />
        </>
      ) : data.ready ? (
        // Said only to a screen reader, as the same words in every such row are noise to the eye.
        <span className="sr-only">No limit data</span>
      ) : null}
      {account.limitStopped > 0 ? (
        <span className="col-start-2 -col-end-1 row-start-2 flex">
          <Badge size="sm" variant="info">
            <LimitText>
              {limitLabel(`${account.limitStopped} stopped`, account.nextLimitResetAt, data.now)}
            </LimitText>
          </Badge>
        </span>
      ) : null}
    </button>
  );
}

const accountSortSchema = Schema.Literals(ACCOUNT_SORTS);

export function AccountsSection({
  accounts,
  capacityOf,
  activeAccounts,
  data,
  onFilterAccount,
}: {
  readonly accounts: ReadonlyArray<FleetPulseAccount>;
  readonly capacityOf: ReturnType<typeof useAccountCapacity>;
  readonly activeAccounts: ReadonlyArray<string>;
  readonly data: CombData;
  readonly onFilterAccount: (accountKey: string) => void;
}) {
  const [sort, setSort] = useLocalStorage("t3comb:account-sort:v1", "default", accountSortSchema);
  const rows = sortAccountRows(
    accounts.map((account) => ({ account, capacity: capacityOf(account) })),
    sort,
    data.now,
  );
  const showsUsed = rows.some(({ capacity }) => wordsUsed(capacity));
  const hasBars = rows.some(({ capacity }) => typeof capacity?.remainingPct === "number");
  return (
    <BentoCard
      title="Accounts"
      count={
        rows.length === 0 ? null : (
          <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
        )
      }
      aside={
        <div className="flex min-w-0 items-center gap-1">
          {showsUsed || hasBars ? (
            <span className="min-w-0 text-2xs text-muted-foreground">
              {showsUsed ? "Limit used · bars show remaining" : "Limit left"}
            </span>
          ) : null}
          {rows.length > 1 ? <AccountSortMenu sort={sort} onSortChange={setSort} /> : null}
        </div>
      }
    >
      {rows.length === 0 ? (
        <p className="px-2 py-1 text-sm text-muted-foreground">
          {data.ready ? "No accounts" : "Loading accounts…"}
        </p>
      ) : (
        // The icon track is `auto`, because a row's own padding counts against its first track.
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] gap-x-2 gap-y-0.5">
          {rows.map(({ account, capacity }) => (
            <AccountRow
              key={account.key}
              account={account}
              capacity={capacity}
              active={activeAccounts.includes(account.key)}
              data={data}
              onClick={() => onFilterAccount(account.key)}
            />
          ))}
        </div>
      )}
    </BentoCard>
  );
}

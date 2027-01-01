/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ArrowLeftIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { shortAge } from "../outline/OutlineThreadRow";
import type { CombThread } from "../types";
import { RunHistory } from "./RunHistory";

export const labels = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** The picked thread: over the list in a wide History, and instead of it in a narrow one. */
export function FleetHistoryDetails({
  thread,
  parent,
  accounts,
  now,
  className,
  onPick,
  onOpen,
  onBack,
  onFamily,
}: {
  readonly thread: CombThread;
  readonly parent: CombThread | undefined;
  readonly accounts: ComponentProps<typeof RunHistory>["accounts"];
  readonly now: number;
  readonly className: string;
  readonly onPick: (thread: CombThread) => void;
  readonly onOpen: (thread: CombThread) => void;
  readonly onBack: () => void;
  /** Left out where the family is already listed. */
  readonly onFamily: (() => void) | undefined;
}) {
  return (
    <div
      data-history-spot="details"
      role="group"
      aria-label="Thread details"
      tabIndex={-1}
      className={cn(
        "min-h-0 overflow-y-auto border-border/50 p-3 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @[720px]/history:max-h-[65%] @[720px]/history:border-b",
        className,
      )}
    >
      <Button
        size="xs"
        variant="ghost"
        className="-ms-2 mb-1 @[720px]/history:hidden"
        onClick={onBack}
      >
        <ArrowLeftIcon aria-hidden />
        All threads
      </Button>
      <p className="line-clamp-2 font-medium text-foreground">{thread.title}</p>
      <p>
        {thread.account.label} · {thread.model.label}
      </p>
      <p>
        {thread.project.label} · {labels.format(thread.activityAt)}
      </p>
      {parent ? (
        <button
          type="button"
          className="block w-full truncate text-left hover:underline"
          onClick={() => onPick(parent)}
        >
          Parent · {parent.title}
        </button>
      ) : null}
      {thread.createdAt ? (
        <p>
          Created {labels.format(thread.createdAt)}
          {!thread.archived && thread.state !== "settled"
            ? " · Age " + shortAge(now - thread.createdAt)
            : ""}
        </p>
      ) : null}
      {thread.waitingSince ? <p>Waiting for you · {shortAge(now - thread.waitingSince)}</p> : null}
      <RunHistory key={thread.key} thread={thread} accounts={accounts} />
      <div className="mt-2 flex items-center gap-2">
        {thread.archived ? (
          "Archived"
        ) : (
          <Button size="xs" variant="secondary" onClick={() => onOpen(thread)}>
            Open thread
          </Button>
        )}
        {onFamily ? (
          <Button data-history-spot="family" size="xs" variant="ghost" onClick={onFamily}>
            View family
          </Button>
        ) : null}
      </div>
    </div>
  );
}

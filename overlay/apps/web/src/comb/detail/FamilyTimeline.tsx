/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { textDirection } from "@t3tools/shared/textDirection";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { familyRunsAtom, familyRunsQuery } from "../rpc/familyTimeline";
import type { CombThread } from "../types";
import {
  isOlder,
  runDuration,
  threadsToLoad,
  timelineOf,
  type TimelineEvent,
} from "./familyTimelineModel";

const THREAD_PAGE = 12;
const RUN_PAGE = 100;

const timeLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

const queryOf = ({ ref }: CombThread) =>
  familyRunsQuery({ environmentId: ref.environmentId, input: ref.threadId });

interface Props {
  /** Every thread of the family that matches. */
  readonly threads: readonly CombThread[];
  /** Account labels by `environmentId:providerInstanceId`. */
  readonly accounts: ReadonlyMap<string, string>;
  readonly selected: string | null;
  readonly onPick: (thread: CombThread) => void;
  readonly now: number;
}

// A hook of its own, so that React Compiler takes the threads and the timeline as final and caches
// each, not both with the JSX.
function useTimeline(loaded: readonly CombThread[], limit: number) {
  const results = useAtomValue(familyRunsAtom(loaded.map((thread) => thread.ref)));
  return timelineOf(loaded, results, limit);
}

export function FamilyTimeline({ threads, accounts, selected, onPick, now }: Props) {
  const [threadLimit, setThreadLimit] = useState(THREAD_PAGE);
  const [runLimit, setRunLimit] = useState(RUN_PAGE);
  // Picking a thread that is already loaded leaves the timeline as it is.
  const older = selected !== null && isOlder(threads, selected, threadLimit) ? selected : null;
  const loaded = threadsToLoad(threads, older, threadLimit);
  const titles = new Map(threads.map((thread) => [thread.key, thread.title]));
  const { events, failed, empty, loading, days } = useTimeline(loaded, runLimit);
  const moreThreads = Math.min(THREAD_PAGE, threads.length - loaded.length);

  return (
    <section
      data-history-spot="timeline"
      aria-label="Family timeline"
      tabIndex={-1}
      className="flex h-full min-h-0 min-w-0 flex-col text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {loaded.map((thread) => (
        <KeepRuns key={thread.key} thread={thread} />
      ))}
      <p
        role="status"
        className="border-b border-border/50 px-3 py-2 text-muted-foreground tabular-nums"
      >
        {loading > 0
          ? `Loading runs… ${loaded.length - loading} of ${loaded.length} threads`
          : `${events.length.toLocaleString()} ${events.length === 1 ? "run" : "runs"} · ${loaded.length} of ${threads.length.toLocaleString()} threads checked`}
        {failed.length > 0 ? ` · ${failed.length} unavailable` : null}
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
        {days.map((day) => (
          <section key={day.label} aria-label={day.label}>
            <h3 className="sticky top-0 z-10 bg-background px-3 py-1.5 font-medium text-muted-foreground">
              {day.label}
            </h3>
            <ol>
              {day.events.map((event) => (
                <RunRow
                  key={event.key}
                  event={event}
                  accounts={accounts}
                  parentTitle={
                    event.run.ordinal === 1 && event.thread.parentKey !== null
                      ? (titles.get(event.thread.parentKey) ?? "a thread not shown here")
                      : null
                  }
                  selected={event.thread.key === selected}
                  onPick={onPick}
                  now={now}
                />
              ))}
            </ol>
          </section>
        ))}
        {threads.length === 0 ? (
          <p className="p-3 text-muted-foreground">No threads in this family</p>
        ) : null}
        <ThreadNotes
          label="Run history unavailable"
          threads={failed}
          selected={selected}
          onPick={onPick}
        />
        <ThreadNotes label="No recorded runs" threads={empty} selected={selected} onPick={onPick} />
        <div className="flex flex-wrap gap-1 px-3 pt-2">
          {events.length > runLimit ? (
            <Button
              size="xs"
              variant="secondary"
              onClick={() => setRunLimit((limit) => limit + RUN_PAGE)}
            >
              Show {Math.min(RUN_PAGE, events.length - runLimit)} older runs
            </Button>
          ) : null}
          {moreThreads > 0 ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={loading > 0}
              onClick={() => setThreadLimit((limit) => limit + THREAD_PAGE)}
            >
              Load {moreThreads} more {moreThreads === 1 ? "thread" : "threads"}
            </Button>
          ) : null}
          {failed.length > 0 ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                for (const thread of failed) appAtomRegistry.refresh(queryOf(thread));
              }}
            >
              Retry unavailable
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** Holds a loaded thread's runs while the set around it changes, so loading more fetches only new ones. */
function KeepRuns({ thread }: { readonly thread: CombThread }) {
  useAtomMount(queryOf(thread));
  return null;
}

function RunRow({
  event: { thread, run, at, handedFrom, continuation },
  accounts,
  parentTitle,
  selected,
  onPick,
  now,
}: {
  readonly event: TimelineEvent;
  readonly accounts: ReadonlyMap<string, string>;
  readonly parentTitle: string | null;
  readonly selected: boolean;
  readonly onPick: (thread: CombThread) => void;
  readonly now: number;
}) {
  const account = (id: string) => accounts.get(thread.ref.environmentId + ":" + id) ?? id;
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        className={cn(
          "group flex w-full gap-2 px-3 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          selected && "bg-accent",
        )}
        onClick={() => onPick(thread)}
      >
        <time
          dateTime={new Date(at).toISOString()}
          className="w-14 shrink-0 py-2 text-right text-muted-foreground tabular-nums"
        >
          {timeLabel.format(at)}
        </time>
        <span aria-hidden className="relative w-3 shrink-0">
          <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border" />
          <span
            className={cn(
              "absolute top-3 left-1/2 size-2 -translate-x-1/2 rounded-full border border-muted-foreground bg-background",
              (handedFrom !== null || run.contextHandoff) && "rotate-45 rounded-none",
              selected && "border-primary bg-primary",
            )}
          />
        </span>
        <span className="min-w-0 flex-1 py-2">
          <span className="flex items-baseline gap-2">
            <span
              dir={textDirection(thread.title)}
              className="min-w-0 flex-1 truncate font-medium text-foreground"
            >
              {thread.title}
            </span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {runDuration(run, now)}
            </span>
          </span>
          <span className="block wrap-anywhere text-muted-foreground">
            <bdi>{account(run.accountId)}</bdi> · <bdi>{run.model}</bdi>
          </span>
          <span className="block text-muted-foreground">
            Run {run.ordinal} · {run.status.replace("_", " ")}
            {run.startedAt === null ? " · time requested" : null}
          </span>
          {parentTitle !== null ? (
            <span className="block truncate text-foreground">
              ↳ Child of <bdi>{parentTitle}</bdi>
            </span>
          ) : null}
          {handedFrom !== null ? (
            <span className="block wrap-anywhere text-foreground">
              Handed off from <bdi>{account(handedFrom)}</bdi>
            </span>
          ) : run.contextHandoff ? (
            <span className="block text-foreground">Context handed off</span>
          ) : null}
          {continuation !== null ? (
            <span className="block text-foreground">{continuation}</span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function ThreadNotes({
  label,
  threads,
  selected,
  onPick,
}: {
  readonly label: string;
  readonly threads: readonly CombThread[];
  readonly selected: string | null;
  readonly onPick: (thread: CombThread) => void;
}) {
  if (threads.length === 0) return null;
  return (
    <section aria-label={label} className="pt-2">
      <h3 className="px-3 py-1 font-medium text-muted-foreground">{label}</h3>
      <ul>
        {threads.map((thread) => (
          <li key={thread.key}>
            <button
              type="button"
              aria-current={thread.key === selected ? "true" : undefined}
              className={cn(
                "block w-full truncate px-3 py-1.5 text-left text-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                thread.key === selected && "bg-accent",
              )}
              dir={textDirection(thread.title)}
              onClick={() => onPick(thread)}
            >
              {thread.title}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

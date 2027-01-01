/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES as OPEN } from "@t3tools/contracts/orchestrationV2";
import type { RecordedRun } from "../rpc/familyTimeline";
import type { CombThread } from "../types";

export interface TimelineEvent {
  readonly key: string;
  readonly thread: CombThread;
  readonly run: RecordedRun;
  readonly at: number;
  /** The account of the last started run before it in the same thread, when that was another one. */
  readonly handedFrom: string | null;
  readonly continuation: string | null;
}

const newestFirst = (a: CombThread, b: CombThread) =>
  b.activityAt - a.activityAt || a.key.localeCompare(b.key);

/** Whether the selected thread is too old to be among the newest `limit`. */
export function isOlder(threads: readonly CombThread[], selected: string, limit: number) {
  const picked = threads.find((thread) => thread.key === selected);
  if (picked === undefined) return false;
  return threads.filter((thread) => newestFirst(thread, picked) < 0).length >= limit;
}

/** The newest threads up to `limit`, and the selected one even when it is older. */
export function threadsToLoad(
  threads: readonly CombThread[],
  selected: string | null,
  limit: number,
) {
  const newest = threads.toSorted(newestFirst);
  const loaded = newest.slice(0, limit);
  const picked = newest.slice(limit).find((thread) => thread.key === selected);
  return picked ? [...loaded, picked] : loaded;
}

function continuation(run: RecordedRun, ordinals: ReadonlyMap<string, number>) {
  const [id, why] =
    run.limitOf !== null
      ? [run.limitOf, " after a usage limit"]
      : run.restartOf !== null
        ? [run.restartOf, " after a restart"]
        : [run.resumeOf, ""];
  if (id === null) return run.freshContext ? "Fresh context" : null;
  const ordinal = ordinals.get(id);
  return `Continues ${ordinal === undefined ? "an unavailable run" : `run ${ordinal}`}${why}`;
}

/** Every run of a thread, newest first. */
export function threadEvents(thread: CombThread, recorded: readonly RecordedRun[]) {
  const runs = recorded.toSorted((a, b) => a.ordinal - b.ordinal);
  const ordinals = new Map<string, number>(runs.map((run) => [run.id, run.ordinal]));
  let previous: string | null = null;
  return runs
    .map((run): TimelineEvent => {
      // A run that never started never reached its account, so it is not a handoff.
      const before = run.startedAt === null ? null : previous;
      if (run.startedAt !== null) previous = run.accountId;
      return {
        key: thread.key + ":" + run.id,
        thread,
        run,
        at: run.startedAt ?? run.requestedAt,
        handedFrom: before !== null && before !== run.accountId ? before : null,
        continuation: continuation(run, ordinals),
      };
    })
    .reverse();
}

const dayLabel = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** The newest `limit` runs by day, and the threads that have none to show. */
export function timelineOf(
  loaded: readonly CombThread[],
  results: readonly (readonly RecordedRun[] | "loading" | "failed")[],
  limit: number,
) {
  const events: TimelineEvent[] = [];
  const failed: CombThread[] = [];
  const empty: CombThread[] = [];
  let loading = 0;
  loaded.forEach((thread, i) => {
    const runs = results[i];
    if (runs === undefined || runs === "loading") loading++;
    else if (runs === "failed") failed.push(thread);
    else if (runs.length === 0) empty.push(thread);
    else events.push(...threadEvents(thread, runs));
  });
  events.sort((a, b) => b.at - a.at || b.run.ordinal - a.run.ordinal);

  const days: { label: string; events: TimelineEvent[] }[] = [];
  for (const event of events.slice(0, limit)) {
    const label = dayLabel.format(event.at);
    const last = days.at(-1);
    if (last?.label === label) last.events.push(event);
    else days.push({ label, events: [event] });
  }
  return { events, failed, empty, loading, days };
}

export function runDuration(run: RecordedRun, now: number) {
  const open = (OPEN as readonly string[]).includes(run.status);
  if (run.startedAt === null) return open ? "Not started" : "Duration unavailable";
  // `now` keeps ticking after the status was read, and the run may have ended since.
  const end = open ? Math.min(now, run.checkedAt) : run.completedAt;
  if (end === null || (!open && end < run.startedAt)) return "Duration unavailable";
  // Seconds are noise on a run of hours, and `now` can be a little behind a run that just started.
  const ms = Math.max(0, end - run.startedAt);
  const text = formatDuration(ms >= 3_600_000 ? Math.floor(ms / 60_000) * 60_000 : ms);
  return (ms >= 3_600_000 ? text.replace(/ 0s$/u, "") : text) + (open ? " so far" : "");
}

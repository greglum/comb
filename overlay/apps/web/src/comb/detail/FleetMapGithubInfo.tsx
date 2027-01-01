/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { PullRequestGlyph } from "../../components/pullRequest/pullRequestIcons";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import type { MapGithubAlert, ProjectGithubSummary, ThreadGithubSignal } from "./fleetMapTypes";

const PrIcon = PullRequestGlyph.pullRequest;
const MAX_PROJECT_ALERTS = 3;

const KIND_LABELS: Readonly<Record<MapGithubAlert["kind"], string>> = {
  PullRequest: "Pull request",
  Issue: "Issue",
  Discussion: "Discussion",
  Commit: "Commit",
  Release: "Release",
  Other: "Notification",
};

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function AlertLink({ alert }: { readonly alert: MapGithubAlert }) {
  const { number, kind, reasonText, title, url } = alert;
  return (
    <SharedTooltipTrigger
      label={title}
      side="top"
      render={
        <a
          href={url}
          target="_blank"
          rel="noreferrer noopener"
          className="min-w-0 truncate rounded-sm text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        />
      }
    >
      {number === null ? KIND_LABELS[kind] : `#${number}`} · {reasonText}
      <span className="sr-only"> (opens GitHub)</span>
    </SharedTooltipTrigger>
  );
}

/** The pull requests of one thread, and the first notification about one of its links. */
export function FleetMapThreadGithubBadge({
  signal,
}: {
  readonly signal: ThreadGithubSignal | undefined;
}) {
  if (!signal || (!signal.hasActiveSignal && signal.mergedPrs === 0)) return null;
  const { openPrs, mergedPrs, alerts } = signal;
  const [alert] = alerts;
  const count =
    openPrs > 0 ? plural(openPrs, "open PR") : mergedPrs > 0 ? `${mergedPrs} merged` : null;
  return (
    <div className="flex max-w-full min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <PrIcon aria-hidden className="size-3 shrink-0" />
      {count === null ? null : <span className="shrink-0 tabular-nums">{count}</span>}
      {alert === undefined ? null : <AlertLink alert={alert} />}
    </div>
  );
}

/** Counts threads and not pull requests by state, since two threads can share one. */
export function FleetMapProjectGithubSummary({
  summary,
}: {
  readonly summary: ProjectGithubSummary | undefined;
}) {
  if (!summary) return null;
  const { threadsWithOpenPrs, threadsWithMergedPrs, distinctPrCount, alerts, stale } = summary;
  const byState = [
    ...(threadsWithOpenPrs > 0 ? [`${plural(threadsWithOpenPrs, "thread")} with open PRs`] : []),
    ...(threadsWithMergedPrs > 0
      ? [`${plural(threadsWithMergedPrs, "thread")} with merged PRs`]
      : []),
  ];
  const counts =
    byState.length === 0 && distinctPrCount > 0 ? [plural(distinctPrCount, "linked PR")] : byState;
  if (counts.length === 0 && alerts.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      <p className="flex min-w-0 items-center gap-2">
        <PrIcon aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 tabular-nums">
          {counts.length === 0 ? "GitHub notifications" : counts.join(" · ")}
        </span>
        {/* Only the notifications come from the snapshot. The counts are live. */}
        {stale && alerts.length > 0 ? <span className="ms-auto shrink-0">Cached</span> : null}
      </p>
      {alerts.length === 0 ? null : (
        <ul aria-label="GitHub notifications" className="flex min-w-0 flex-col gap-1 ps-5">
          {alerts.slice(0, MAX_PROJECT_ALERTS).map((alert) => (
            <li key={alert.id} className="flex min-w-0">
              <AlertLink alert={alert} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

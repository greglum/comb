/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { ThreadPullRequestSnapshot } from "@t3tools/contracts/threadPullRequest";
import { useId, useState } from "react";

import { PULL_REQUEST_STATE_PRESENTATION } from "../../components/pullRequest/pullRequestIcons";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { textDirection } from "../../textDirection";
import type { CombData, CombPullRequestLinks } from "../host";
import { shownState, stateLabelOf } from "../cuts";
import { StateMark } from "../marks";
import type { CombThread } from "../types";
import { type ProjectPullRequest, projectPullRequests } from "./linkedPullRequests";

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const INK = "text-(--comb-capacity-ink)";
const PULL_REQUESTS_AT_FIRST = 6;
const THREADS_AT_FIRST = 2;
const STEP = 25;

const STATE = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" } as const;
const CHECKS = {
  passing: "Checks passing",
  pending: "Checks pending",
  failing: "Checks failing",
} as const;
const REVIEW = {
  approved: "Approved",
  "changes-requested": "Changes requested",
  "review-required": "Awaiting review",
} as const;

const pullRequestState = ({ state, isDraft }: ThreadPullRequestSnapshot) =>
  state === "open" && isDraft ? "draft" : state;

/** Checks and review only while it is open, and only when known. */
function statusOf(snapshot: ThreadPullRequestSnapshot | null): string {
  if (snapshot === null) return "State unknown";
  const { state, checksState, reviewDecision } = snapshot;
  const parts: string[] = [STATE[pullRequestState(snapshot)]];
  if (state === "open") {
    if (checksState) parts.push(CHECKS[checksState]);
    if (reviewDecision) parts.push(REVIEW[reviewDecision]);
  }
  return parts.join(" · ");
}

/** Shows a step more each time, as a project can hold thousands, and then the first few again. */
function MoreButton({
  noun,
  total,
  shown,
  first,
  onShow,
}: {
  /** Names what the button shows, for `count` of them. */
  readonly noun: (count: number) => string;
  readonly total: number;
  readonly shown: number;
  readonly first: number;
  readonly onShow: (count: number) => void;
}) {
  if (total <= first) return null;
  const more = Math.min(STEP, total - shown);
  return (
    <button
      type="button"
      onClick={() => onShow(more > 0 ? shown + more : first)}
      className={cn(
        "h-6 cursor-pointer self-start rounded-sm px-1 text-xs hover:text-foreground",
        INK,
        FOCUS_RING,
      )}
    >
      {more > 0 ? `Show ${more} more` : "Show fewer"}
      <span className="sr-only"> {noun(more > 0 ? more : first)}</span>
    </button>
  );
}

/** Tells threads of one title apart, for a screen reader. Empty when the title is the only one. */
function placeOf(thread: CombThread, threads: ReadonlyArray<CombThread>): string {
  const alike = threads.filter((each) => each.title === thread.title);
  return alike.length < 2
    ? ""
    : `, ${alike.indexOf(thread) + 1} of ${alike.length} with this title`;
}

function PullRequestRow({
  pullRequest,
  showsRepository,
  onOpenThread,
}: {
  readonly pullRequest: ProjectPullRequest;
  readonly showsRepository: boolean;
  readonly onOpenThread: (thread: CombThread) => void;
}) {
  const [count, setCount] = useState(THREADS_AT_FIRST);
  const { number, repository, snapshot, threads, url } = pullRequest;
  const title = snapshot?.title ?? null;
  const { Icon } =
    PULL_REQUEST_STATE_PRESENTATION[snapshot === null ? "open" : pullRequestState(snapshot)];
  const direction = title === null ? undefined : textDirection(title);
  const name = (
    <>
      <span className="shrink-0 tabular-nums">#{number}</span>{" "}
      {showsRepository ? <span className="sr-only"> in {repository}</span> : null}{" "}
      {title === null ? null : (
        <span dir={direction} className="min-w-0 truncate">
          {title}
        </span>
      )}
    </>
  );
  const shown = threads.slice(0, count);
  return (
    <li className="flex min-w-0 gap-2 px-2 py-1.5">
      <Icon aria-hidden className={cn("mt-1 size-3 shrink-0", INK)} />
      <div className="flex min-w-0 flex-1 flex-col">
        {url === null ? (
          <span className="flex min-w-0 gap-1 text-sm text-foreground">{name}</span>
        ) : (
          <SharedTooltipTrigger
            label={title === null ? url : <span dir={direction}>{title}</span>}
            side="top"
            render={
              <a
                href={url}
                target="_blank"
                rel="noreferrer noopener"
                className={cn(
                  "flex max-w-full min-w-0 gap-1 self-start rounded-sm text-sm text-foreground underline-offset-2 hover:underline",
                  FOCUS_RING,
                )}
              />
            }
          >
            {name}
            <span className="sr-only"> (opens the pull request in a new tab)</span>
          </SharedTooltipTrigger>
        )}
        <p className={cn("text-xs wrap-anywhere", INK)}>
          {statusOf(snapshot)}
          {showsRepository ? ` · ${repository}` : null}
        </p>
        <ul
          aria-label={`Threads linked to ${repository}#${number}`}
          className="-ms-1 flex min-w-0 flex-col"
        >
          {shown.map((thread) => (
            <li key={thread.key} className="flex min-w-0">
              <button
                type="button"
                onClick={() => onOpenThread(thread)}
                className={cn(
                  "flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-sm px-1 text-xs hover:text-foreground hover:underline",
                  INK,
                  FOCUS_RING,
                )}
              >
                <StateMark state={shownState(thread)} />
                <span className="sr-only">
                  Open thread of {showsRepository ? repository : null}#{number},{" "}
                  {stateLabelOf(thread, shownState(thread))}:{" "}
                </span>
                <span dir={textDirection(thread.title)} className="truncate">
                  {thread.title}
                </span>
                <span className="sr-only">{placeOf(thread, threads)}</span>
              </button>
            </li>
          ))}
        </ul>
        <MoreButton
          noun={(count) => `${count === 1 ? "thread" : "threads"} of ${repository}#${number}`}
          total={threads.length}
          shown={shown.length}
          first={THREADS_AT_FIRST}
          onShow={setCount}
        />
      </div>
    </li>
  );
}

function PullRequestList({
  pullRequests,
  ready,
  onOpenThread,
}: {
  readonly pullRequests: ReadonlyArray<ProjectPullRequest>;
  readonly ready: boolean;
  readonly onOpenThread: (thread: CombThread) => void;
}) {
  const headingId = useId();
  const [count, setCount] = useState(PULL_REQUESTS_AT_FIRST);
  const repositories = new Set(pullRequests.map((each) => each.repository.toLowerCase()));
  const shown = pullRequests.slice(0, count);
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col">
      <h3 id={headingId} className={cn("px-2 pb-1 text-xs font-medium", INK)}>
        Pull requests linked to threads
        {pullRequests.length === 0 ? null : (
          <span className="font-normal tabular-nums"> · {pullRequests.length}</span>
        )}
      </h3>
      {pullRequests.length === 0 ? (
        <p className={cn("px-2 py-1 text-xs", INK)}>
          {ready ? "None linked yet" : "Loading pull requests…"}
        </p>
      ) : (
        <ul aria-labelledby={headingId} className="flex min-w-0 flex-col">
          {shown.map((pullRequest) => (
            <PullRequestRow
              key={pullRequest.key}
              pullRequest={pullRequest}
              showsRepository={repositories.size > 1}
              onOpenThread={onOpenThread}
            />
          ))}
        </ul>
      )}
      <div className="flex px-1">
        <MoreButton
          noun={(count) => (count === 1 ? "pull request" : "pull requests")}
          total={pullRequests.length}
          shown={shown.length}
          first={PULL_REQUESTS_AT_FIRST}
          onShow={setCount}
        />
      </div>
    </section>
  );
}

/**
 * The pull requests linked to threads of the picked projects. Mount it only while one is picked,
 * and key it by them, so nothing is derived before and a long list closes again.
 */
export function ProjectPullRequests({
  data,
  projectKeys,
  onOpenThread,
}: {
  readonly data: CombData;
  readonly projectKeys: ReadonlyArray<string>;
  readonly onOpenThread: (thread: CombThread) => void;
}) {
  // Nothing else belongs here. What is drawn changes on every key typed in the search, and React
  // Compiler would put it in one cache entry with this, which can take a while.
  const links: CombPullRequestLinks = data.readPullRequestLinks?.() ?? new Map();
  const pullRequests = projectPullRequests(data.threads, links, projectKeys);
  return (
    <PullRequestList pullRequests={pullRequests} ready={data.ready} onOpenThread={onOpenThread} />
  );
}

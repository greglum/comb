import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { launchProjectKey } from "../launch/resolveLaunchTarget";
import { verifiedGithubRepo } from "./githubInbox";
import {
  compareKeys,
  countOf,
  DAY_MS,
  formatCount,
  type GithubProfileDay,
  type GithubShipping,
  isShippingRepoName,
  LOGIN_PATTERN,
  SHIPPING_WEEKS,
  type ShippingRepo,
  type ShippingWeek,
  type ShippingWeekData,
  shippingWeeks,
  utcMs,
} from "./githubProfile";

export type ShippingLevel = 0 | 1 | 2 | 3 | 4;

/** Zero, thirds of the highest total on show, and that highest total itself. */
export function shippingLevel(total: number, maxTotal: number): ShippingLevel {
  if (total <= 0) return 0;
  if (total >= maxTotal) return 4;
  const third = Math.ceil((total / maxTotal) * 3);
  return third <= 1 ? 1 : third === 2 ? 2 : 3;
}

const SHORT_DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const LONG_DAY_FORMAT = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

/** For example "Sep 13". */
const shortDate = (date: string): string => SHORT_DAY_FORMAT.format(new Date(utcMs(date)));

type WeekRange = Pick<ShippingWeek, "startDate" | "endDate">;

/** For example "Sep 13–19", "Nov 29 – Dec 5", or "Dec 27" for a single day. */
export function weekRange({ startDate, endDate }: WeekRange): string {
  const start = shortDate(startDate);
  if (startDate === endDate) return start;
  return startDate.slice(0, 7) === endDate.slice(0, 7)
    ? `${start}–${Number(endDate.slice(8))}`
    : `${start} – ${shortDate(endDate)}`;
}

function longRange({ startDate, endDate }: WeekRange): string {
  const start = LONG_DAY_FORMAT.format(new Date(utcMs(startDate)));
  const end = LONG_DAY_FORMAT.format(new Date(utcMs(endDate)));
  return startDate === endDate ? start : `${start} to ${end}`;
}

/** Whether `nowMs` is still in the week, which it is not once the snapshot is old. */
export const isCurrentWeek = ({ endDate }: WeekRange, nowMs: number): boolean => {
  const endMs = utcMs(endDate);
  return nowMs < endMs + (7 - new Date(endMs).getUTCDay()) * DAY_MS;
};

interface GithubShippingUrls {
  readonly profile: string;
  readonly open: string;
  readonly merged: string;
}

/** The searches cover all the signed-in user can see. Null for a login that is not one. */
export function githubShippingUrls(login: string): GithubShippingUrls | null {
  if (!LOGIN_PATTERN.test(login)) return null;
  return {
    profile: `https://github.com/${login}`,
    open: `https://github.com/pulls?q=is%3Apr+is%3Aopen+author%3A${login}`,
    merged: `https://github.com/pulls?q=is%3Apr+is%3Amerged+author%3A${login}`,
  };
}

/** The author's pull requests in one repository, or null when either name is not a plain one. */
export const githubRepoPrsUrl = (repo: string, login: string): string | null =>
  isShippingRepoName(repo) && LOGIN_PATTERN.test(login)
    ? `https://github.com/${repo}/pulls?q=is%3Apr+author%3A${login}`
    : null;

export interface ShippingRepoMatch {
  /** Every live project of the repository, by key. */
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** The only one the queue is filtered to, or else the first. */
  readonly projectKey: string;
  /** Whether there are several and the filter does not single one out. */
  readonly ambiguous: boolean;
}

/** The local projects of a repository by their verified identity, or null when there are none. */
export function matchShippingRepoProjects(
  repo: string,
  projects: ReadonlyArray<EnvironmentProject>,
  activeProjects: ReadonlyArray<string>,
): ShippingRepoMatch | null {
  const name = repo.toLowerCase();
  const matching = projects
    .filter(
      (project) =>
        project.archivedAt == null && verifiedGithubRepo(project)?.toLowerCase() === name,
    )
    .toSorted((a, b) => compareKeys(launchProjectKey(a), launchProjectKey(b)));
  const keys = matching.map(launchProjectKey);
  const [firstKey] = keys;
  if (firstKey === undefined) return null;
  const active = keys.filter((key) => activeProjects.includes(key));
  const soleActive = active.length === 1 ? active[0] : undefined;
  return {
    projects: matching,
    projectKey: soleActive ?? firstKey,
    ambiguous: keys.length > 1 && soleActive === undefined,
  };
}

/** Whether every merge of the 12 weeks and every open pull request was read. */
export const shippingCoverage = ({ weeks, openSampled, openPublic }: GithubShipping) => ({
  mergedExact: weeks.every((week) => week.sampled === week.merged),
  openExact: openSampled === openPublic,
});

/** "12", or "≥12" when there may be more. */
export const boundedCount = (count: number, exact: boolean): string =>
  `${exact ? "" : "≥"}${formatCount(count)}`;

const spokenBound = (count: string, exact: boolean) => (exact ? count : `at least ${count}`);

/** A week's pull requests along with its dates and contributions. */
export interface EnrichedShippingWeek extends ShippingWeek, ShippingWeekData {
  readonly reposExact: boolean;
  readonly stillOpenExact: boolean;
}

export function enrichedShippingWeeks(
  calendar: ReadonlyArray<GithubProfileDay>,
  shipping: GithubShipping,
): ReadonlyArray<EnrichedShippingWeek> {
  const { openExact } = shippingCoverage(shipping);
  const byStart = new Map(shipping.weeks.map((week) => [week.startDate, week]));
  return shippingWeeks(calendar, SHIPPING_WEEKS).flatMap((week) => {
    const data = byStart.get(week.startDate);
    return data === undefined
      ? []
      : [
          {
            ...week,
            ...data,
            reposExact: data.sampled === data.merged,
            stillOpenExact: openExact,
          },
        ];
  });
}

/** What a week shipped, one part each, for its tooltip and for a screen reader. */
export const enrichedWeekDetails = (week: EnrichedShippingWeek): ReadonlyArray<string> => [
  countOf(week.merged, "merged pull request"),
  spokenBound(countOf(week.repos, "repository", "repositories"), week.reposExact),
  `${spokenBound(formatCount(week.stillOpen), week.stillOpenExact)} opened that week and still open`,
  countOf(week.total, "contribution"),
];

export function enrichedWeekLabel(week: EnrichedShippingWeek): string {
  return [`${longRange(week)}${week.partial ? " so far" : ""}`, ...enrichedWeekDetails(week)].join(
    ", ",
  );
}

/** A repository's counts in words. */
export const shippingRepoDetails = (
  { mergedPrs, openPrs }: ShippingRepo,
  { mergedExact, openExact }: ReturnType<typeof shippingCoverage>,
): string =>
  `${spokenBound(formatCount(mergedPrs), mergedExact)} merged in 12 weeks, ${spokenBound(formatCount(openPrs), openExact)} open now`;

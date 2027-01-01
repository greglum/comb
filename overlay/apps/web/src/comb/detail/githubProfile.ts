/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { isSafeGithubRepo } from "./githubInbox";

const PROFILE_POLL_SEC = 900;
/** Three missed checks. */
const STALE_AFTER_MS = 3 * PROFILE_POLL_SEC * 1_000;
const CLOCK_TOLERANCE_MS = 5 * 60_000;
export const DAY_MS = 24 * 60 * 60_000;
const PROFILE_CALENDAR_DAYS = 364;
export const SHIPPING_WEEKS = 12;
const MAX_SHIPPING_REPOS = 10;

/** The collector's own rule. Ignoring case with `u` would also let in lookalikes such as the Kelvin sign. */
export const LOGIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

const STALE_REASONS = [
  "GitHub sign-in required",
  "GitHub rate limit reached",
  "GitHub request timed out",
  "GitHub unavailable",
  "Invalid GitHub response",
  // Kept on purpose: the public repo's collector (`lib/github-profile.mjs`) still writes this one.
  "gh was not found",
] as const;
export type GithubProfileStaleReason = (typeof STALE_REASONS)[number];

const COUNT_FIELDS = [
  "commits",
  "prs",
  "reviews",
  "issues",
  "totalContributions",
  "mergedPrsTotal",
  "externalMergedPrs",
  "distinctExternalRepos",
  "currentStreak",
  "bestStreak",
] as const;

const SHIPPING_COUNT_FIELDS = [
  "openTotal",
  "openPublic",
  "mergedPublic",
  "openSampled",
  "openBefore",
  "repoCount",
] as const;

export interface GithubProfileDay {
  /** A UTC date, as `YYYY-MM-DD`. */
  readonly date: string;
  readonly count: number;
}

/** Merges are lifetime totals; everything else covers the 364 days of the calendar. */
export interface GithubProfileStats extends Readonly<
  Record<(typeof COUNT_FIELDS)[number], number>
> {
  readonly activeToday: boolean;
  /** False when only the newest external merges were read, so the count is a lower bound. */
  readonly distinctExternalReposExact: boolean;
}

/** The public pull requests of one UTC week, Sunday to Saturday. */
export interface ShippingWeekData {
  readonly startDate: string;
  /** As GitHub counts them. */
  readonly merged: number;
  /** How many of them were read. Below `merged`, `repos` is a lower bound. */
  readonly sampled: number;
  readonly repos: number;
  /** Opened in this week and open today, among those read. Not how many were open back then. */
  readonly stillOpen: number;
}

export interface ShippingRepo {
  /** `owner/repo`, in the case GitHub sent. */
  readonly repo: string;
  readonly openPrs: number;
  /** Merges read in the 12 weeks, never a lifetime total. */
  readonly mergedPrs: number;
  /** The same merges by week, oldest first. */
  readonly recentMerged12w: ReadonlyArray<number>;
  readonly lastMergedAt: string | null;
}

/** Public pull requests, `openTotal` aside, which counts all the account can reach. */
export interface GithubShipping {
  readonly openTotal: number;
  readonly openPublic: number;
  readonly mergedPublic: number;
  /** How many of `openPublic` were read. */
  readonly openSampled: number;
  /** How many of those were opened before the first week. */
  readonly openBefore: number;
  readonly repoCount: number;
  readonly weeks: ReadonlyArray<ShippingWeekData>;
  /** At most ten, the most active first. */
  readonly repos: ReadonlyArray<ShippingRepo>;
}

export interface GithubProfileSnapshot {
  readonly checkedAt: string;
  readonly staleReason: GithubProfileStaleReason | null;
  readonly login: string;
  readonly profileUrl: string;
  /** 364 consecutive days, oldest first, ending on the UTC date of `checkedAt`. */
  readonly calendar: ReadonlyArray<GithubProfileDay>;
  readonly stats: GithubProfileStats;
  readonly shipping: GithubShipping;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const hasCounts = (value: Readonly<Record<string, unknown>>, fields: ReadonlyArray<string>) =>
  fields.every((field) => isCount(value[field]));

const isTimestamp = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

export const utcMs = (date: string) => Date.parse(`${date}T00:00:00.000Z`);

const isDate = (value: unknown): value is string =>
  typeof value === "string" && DATE_PATTERN.test(value) && !Number.isNaN(utcMs(value));

const isListOf = <T>(
  value: unknown,
  length: number,
  isItem: (item: unknown) => item is T,
): value is ReadonlyArray<T> =>
  Array.isArray(value) && value.length === length && value.every(isItem);

const isDay = (value: unknown): value is GithubProfileDay =>
  isRecord(value) && isDate(value.date) && isCount(value.count);

const isStats = (value: unknown): value is GithubProfileStats =>
  isRecord(value) &&
  hasCounts(value, COUNT_FIELDS) &&
  typeof value.distinctExternalReposExact === "boolean" &&
  typeof value.activeToday === "boolean";

export const compareKeys = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** `owner/repo` where the owner is also a possible login, as every owner on GitHub is. */
export const isShippingRepoName = (repo: string): boolean =>
  isSafeGithubRepo(repo) && LOGIN_PATTERN.test(repo.slice(0, repo.indexOf("/")));

const isShippingWeek = (value: unknown): value is ShippingWeekData =>
  isRecord(value) &&
  isDate(value.startDate) &&
  hasCounts(value, ["merged", "sampled", "repos", "stillOpen"]);

const isShippingRepo = (value: unknown): value is ShippingRepo =>
  isRecord(value) &&
  typeof value.repo === "string" &&
  isShippingRepoName(value.repo) &&
  hasCounts(value, ["openPrs", "mergedPrs"]) &&
  isListOf(value.recentMerged12w, SHIPPING_WEEKS, isCount) &&
  (value.lastMergedAt === null || isTimestamp(value.lastMergedAt));

const isShipping = (value: unknown): value is GithubShipping =>
  isRecord(value) &&
  hasCounts(value, SHIPPING_COUNT_FIELDS) &&
  isListOf(value.weeks, SHIPPING_WEEKS, isShippingWeek) &&
  Array.isArray(value.repos) &&
  value.repos.length <= MAX_SHIPPING_REPOS &&
  value.repos.every(isShippingRepo);

/**
 * Null unless every part the cards draw or link to has the right shape. Whether the numbers agree
 * with each other is the collector's to check, and it does before it writes the file.
 */
export function parseGithubProfile(contents: string): GithubProfileSnapshot | null {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.version !== 2) return null;
  const { checkedAt, login, calendar, stats, shipping } = value;
  if (!isTimestamp(checkedAt) || typeof login !== "string" || !LOGIN_PATTERN.test(login)) {
    return null;
  }
  const staleReason = STALE_REASONS.find((reason) => reason === value.staleReason) ?? null;
  if (staleReason === null && value.staleReason !== null) return null;
  if (
    !isListOf(calendar, PROFILE_CALENDAR_DAYS, isDay) ||
    !isStats(stats) ||
    !isShipping(shipping)
  ) {
    return null;
  }
  const profileUrl = `https://github.com/${login}`;
  return { checkedAt, staleReason, login, profileUrl, calendar, stats, shipping };
}

/** A failed check says so itself; otherwise it is the age, or a clock too far ahead to believe. */
export function isGithubProfileStale(
  snapshot: Pick<GithubProfileSnapshot, "checkedAt" | "staleReason">,
  nowMs: number,
): boolean {
  const ageMs = nowMs - Date.parse(snapshot.checkedAt);
  return snapshot.staleReason !== null || !(ageMs >= -CLOCK_TOLERANCE_MS && ageMs < STALE_AFTER_MS);
}

/** The last copy read in one environment and project, which is its scope. */
export interface StoredSnapshot<T> {
  readonly scope: string | null;
  readonly snapshot: T | null;
  /** Whether the last read failed, which leaves an older snapshot in place. */
  readonly failed: boolean;
}

/** `read` is null for a file that is not there, and undefined for a read that failed. */
export function storeSnapshotRead<T>(
  last: StoredSnapshot<T>,
  scope: string,
  read: T | null | undefined,
): StoredSnapshot<T> {
  if (read !== undefined) return { scope, snapshot: read, failed: false };
  return { scope, snapshot: last.scope === scope ? last.snapshot : null, failed: true };
}

/** `missing` is a confirmed absence: the collector never ran, or its file was removed. */
export type HiddenReason = "missing" | "unavailable" | "loading";

/** Why a collector's file has nothing to show. A null `scope` means it cannot be read at all. */
export function hiddenReason(
  { scope: storedScope, failed }: Pick<StoredSnapshot<unknown>, "scope" | "failed">,
  scope: string | null,
): HiddenReason {
  if (scope === null) return "unavailable";
  if (storedScope !== scope) return "loading";
  return failed ? "unavailable" : "missing";
}

export type ProfileView =
  | { readonly status: "hidden"; readonly reason: HiddenReason }
  | {
      readonly status: "ready";
      readonly snapshot: GithubProfileSnapshot;
      readonly stale: boolean;
    };

/** A null `scope` means there is no project to read from, or no permission to. */
export function viewStoredProfile(
  stored: StoredSnapshot<GithubProfileSnapshot>,
  scope: string | null,
  nowMs: number,
): ProfileView {
  const { snapshot, failed } = stored;
  if (scope === null || stored.scope !== scope || snapshot === null) {
    return { status: "hidden", reason: hiddenReason(stored, scope) };
  }
  return { status: "ready", snapshot, stale: failed || isGithubProfileStale(snapshot, nowMs) };
}

const COUNT_FORMAT = new Intl.NumberFormat("en");
export const formatCount = (count: number): string => COUNT_FORMAT.format(count);

export const countOf = (count: number, one: string, many = `${one}s`): string =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

/** A streak as long as the calendar may have started before it. */
export const isStreakCapped = (days: number): boolean => days >= PROFILE_CALENDAR_DAYS;

export interface ShippingWeek {
  /** The first UTC date it covers, a Sunday unless the calendar starts later. */
  readonly startDate: string;
  /** The last UTC date it covers, which is the last day read in a week still going on. */
  readonly endDate: string;
  readonly total: number;
  /** Covers fewer than seven days. */
  readonly partial: boolean;
}

/** The last `count` weeks of the calendar, oldest first, where the last holds its last day. */
export function shippingWeeks(
  calendar: ReadonlyArray<GithubProfileDay>,
  count: number,
): ReadonlyArray<ShippingWeek> {
  const last = calendar.at(-1);
  if (last === undefined || count < 1) return [];
  const lastWeekDays = new Date(utcMs(last.date)).getUTCDay() + 1;
  const weeks: Array<ShippingWeek> = [];
  for (let back = 0; back < count; back += 1) {
    const end = calendar.length - (back === 0 ? 0 : lastWeekDays + (back - 1) * 7);
    if (end <= 0) break;
    const days = calendar.slice(Math.max(0, end - (back === 0 ? lastWeekDays : 7)), end);
    const [firstDay, lastDay] = [days[0], days.at(-1)];
    if (firstDay === undefined || lastDay === undefined) break;
    weeks.unshift({
      startDate: firstDay.date,
      endDate: lastDay.date,
      total: days.reduce((sum, day) => sum + day.count, 0),
      partial: days.length < 7,
    });
  }
  return weeks;
}

const GITHUB_BADGE_TIERS = ["bronze", "silver", "gold", "mythic"] as const;
type GithubBadgeTier = (typeof GITHUB_BADGE_TIERS)[number];

const TIER_LABELS: Readonly<Record<GithubBadgeTier, string>> = {
  bronze: "Bronze",
  silver: "Silver",
  gold: "Gold",
  mythic: "Mythic",
};

interface BadgeRule {
  readonly id: string;
  readonly name: string;
  /** In the order of `GITHUB_BADGE_TIERS`. */
  readonly thresholds: readonly [number, number, number, number];
  readonly value: (stats: GithubProfileStats) => number;
  /** Whether the true number may be higher than the value. */
  readonly atLeast?: (stats: GithubProfileStats) => boolean;
  readonly unit: readonly [one: string, many: string];
  /** What the metric covers, or a number that goes with it. */
  readonly context?: (stats: GithubProfileStats) => string;
  /** What to do first, shown in place of a metric of zero. `verb` words it for a screen reader. */
  readonly firstStep?: { readonly text: string; readonly verb: string };
}

const BADGE_RULES = [
  {
    id: "streak-flame",
    name: "Streak Flame",
    thresholds: [3, 7, 30, 100],
    value: (stats) => stats.currentStreak,
    atLeast: (stats) => isStreakCapped(stats.currentStreak),
    unit: ["active day", "active days"],
    context: ({ activeToday, bestStreak, currentStreak }) =>
      `Best streak in 52 weeks: ${isStreakCapped(bestStreak) ? "at least " : ""}${countOf(bestStreak, "day")}${currentStreak > 0 && !activeToday ? ". None yet today (UTC)" : ""}`,
  },
  {
    id: "multi-repo-voyager",
    name: "Multi-Repo Voyager",
    thresholds: [2, 10, 25, 50],
    value: (stats) => stats.distinctExternalRepos,
    atLeast: (stats) => !stats.distinctExternalReposExact,
    unit: ["external repository", "external repositories"],
    context: ({ distinctExternalRepos, distinctExternalReposExact }) =>
      distinctExternalReposExact
        ? "Public repositories outside your account that merged your pull requests"
        : `At least ${countOf(distinctExternalRepos, "repository", "repositories")} across up to 100 most recently updated external public merged PRs`,
  },
  {
    id: "pr-shipper",
    name: "PR Shipper",
    thresholds: [10, 100, 500, 1_000],
    value: (stats) => stats.mergedPrsTotal,
    unit: ["merged pull request", "merged pull requests"],
    context: () => "Lifetime total, private ones included",
  },
  {
    id: "code-reviewer",
    name: "Code Reviewer",
    thresholds: [5, 50, 250, 1_000],
    value: (stats) => stats.reviews,
    unit: ["review in 52 weeks", "reviews in 52 weeks"],
    context: ({ commits }) => `${countOf(commits, "commit")} in 52 weeks`,
  },
  {
    id: "open-source-crafter",
    name: "Open Source Crafter",
    thresholds: [1, 25, 250, 1_000],
    value: (stats) => stats.externalMergedPrs,
    unit: ["external public merge", "external public merges"],
  },
  {
    id: "first-merge",
    name: "First Merge",
    thresholds: [1, 5, 25, 100],
    value: (stats) => stats.mergedPrsTotal,
    unit: ["merged pull request", "merged pull requests"],
    firstStep: { text: "Merge your first pull request", verb: "Merge" },
  },
] as const satisfies ReadonlyArray<BadgeRule>;

export type GithubBadgeId = (typeof BADGE_RULES)[number]["id"];

export interface GithubBadgeProgress {
  readonly id: GithubBadgeId;
  readonly name: string;
  readonly tier: GithubBadgeTier | null;
  /** From 0 while locked to 4 at the highest tier. */
  readonly level: number;
  readonly tierLabel: string;
  readonly value: number;
  /** Null at the highest tier. */
  readonly next: { readonly tier: GithubBadgeTier; readonly threshold: number } | null;
  /** The metric and what is left, one line each. */
  readonly details: ReadonlyArray<string>;
  /** The details for a screen reader, which always include the metric. */
  readonly spokenDetails: ReadonlyArray<string>;
  /** What the metric covers, or a number that goes with it. */
  readonly context: string | null;
}

function badgeProgress(
  rule: BadgeRule & { readonly id: GithubBadgeId },
  stats: GithubProfileStats,
) {
  const value = rule.value(stats);
  const atLeast = rule.atLeast?.(stats) ?? false;
  const level = rule.thresholds.filter((threshold) => value >= threshold).length;
  const tier = GITHUB_BADGE_TIERS[level - 1] ?? null;
  const nextTier = GITHUB_BADGE_TIERS[level];
  const threshold = rule.thresholds[level];
  const next =
    nextTier === undefined || threshold === undefined ? null : { tier: nextTier, threshold };
  const metric = `${atLeast ? "At least " : ""}${countOf(value, ...rule.unit)}`;
  // What was not counted may already be past the threshold, so only a confirmed count is asked for.
  const progress =
    next === null
      ? "Highest tier"
      : `${formatCount(next.threshold - value)} more ${atLeast ? "confirmed " : ""}for ${TIER_LABELS[next.tier]}`;
  const details = [metric, progress];
  const firstStep = value === 0 && !atLeast ? rule.firstStep : undefined;
  return {
    id: rule.id,
    name: rule.name,
    tier,
    level,
    tierLabel: tier === null ? "Locked" : TIER_LABELS[tier],
    value,
    next,
    details: firstStep === undefined ? details : [firstStep.text],
    spokenDetails:
      firstStep === undefined || next === null
        ? details
        : [
            metric,
            `${firstStep.verb} ${formatCount(next.threshold)} for ${TIER_LABELS[next.tier]}.`,
          ],
    context: rule.context?.(stats) ?? null,
  } satisfies GithubBadgeProgress;
}

export const resolveGithubBadges = (
  stats: GithubProfileStats,
): ReadonlyArray<GithubBadgeProgress> => BADGE_RULES.map((rule) => badgeProgress(rule, stats));

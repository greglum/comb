/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { isSafeGithubRepo } from "./githubInbox";

const MAX_PROFILE_BYTES = 32 * 1024;
const PROFILE_POLL_SEC = 900;
/** Three missed checks. */
const STALE_AFTER_MS = 3 * PROFILE_POLL_SEC * 1_000;
const CLOCK_TOLERANCE_MS = 5 * 60_000;
export const DAY_MS = 24 * 60 * 60_000;
const PROFILE_CALENDAR_DAYS = 364;
export const SHIPPING_WEEKS = 12;
const MAX_SHIPPING_REPOS = 10;
/** One page of a GitHub search, which is all the collector reads of each. */
const MAX_SAMPLED_PRS = 100;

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

const SNAPSHOT_KEYS = [
  "version",
  "checkedAt",
  "pollIntervalSec",
  "staleReason",
  "login",
  "profileUrl",
  "calendar",
  "stats",
  "shipping",
];
const SHIPPING_COUNT_FIELDS = [
  "openTotal",
  "openPublic",
  "mergedPublic",
  "openSampled",
  "openBefore",
  "repoCount",
] as const;
const SHIPPING_KEYS = [...SHIPPING_COUNT_FIELDS, "weeks", "repos"];
const SHIPPING_WEEK_KEYS = ["startDate", "merged", "sampled", "repos", "stillOpen"];
const SHIPPING_REPO_KEYS = ["repo", "openPrs", "mergedPrs", "recentMerged12w", "lastMergedAt"];
const DAY_KEYS = ["date", "count"];
const STATS_KEYS = [...COUNT_FIELDS, "distinctExternalReposExact", "activeToday"];

export interface GithubProfileDay {
  /** A UTC date, as `YYYY-MM-DD`. */
  readonly date: string;
  readonly count: number;
}

export interface StreakStats {
  readonly currentStreak: number;
  readonly bestStreak: number;
  readonly activeToday: boolean;
}

/** Merges are lifetime totals; everything else covers the 364 days of the calendar. */
export interface GithubProfileStats
  extends Readonly<Record<(typeof COUNT_FIELDS)[number], number>>, StreakStats {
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

const hasExactly = (value: Readonly<Record<string, unknown>>, keys: ReadonlyArray<string>) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isCanonicalTimestamp = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const ms = Date.parse(value);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === value;
};

/** Days since the epoch, or null for a date that is not on the calendar. */
function dayOrdinal(date: string): number | null {
  if (!DATE_PATTERN.test(date)) return null;
  const ms = Date.parse(`${date}T00:00:00.000Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date) return null;
  return ms / DAY_MS;
}

function parseCalendar(value: unknown, lastDate: string): ReadonlyArray<GithubProfileDay> | null {
  const lastOrdinal = dayOrdinal(lastDate);
  if (!Array.isArray(value) || value.length !== PROFILE_CALENDAR_DAYS || lastOrdinal === null) {
    return null;
  }
  const days: Array<GithubProfileDay> = [];
  for (const [index, raw] of (value as ReadonlyArray<unknown>).entries()) {
    if (!isRecord(raw) || !hasExactly(raw, DAY_KEYS)) return null;
    const { date, count } = raw;
    if (typeof date !== "string" || !isCount(count)) return null;
    if (dayOrdinal(date) !== lastOrdinal - (PROFILE_CALENDAR_DAYS - 1 - index)) return null;
    days.push({ date, count });
  }
  return days;
}

/** Any contribution makes a day active. A quiet today does not end a streak that reached yesterday. */
export function computeStreaks(calendar: ReadonlyArray<GithubProfileDay>): StreakStats {
  let bestStreak = 0;
  let run = 0;
  let runBeforeToday = 0;
  let previousDay: number | null = null;
  for (const { date, count } of calendar) {
    const day = dayOrdinal(date);
    runBeforeToday = day !== null && day - 1 === previousDay ? run : 0;
    run = count > 0 ? runBeforeToday + 1 : 0;
    bestStreak = Math.max(bestStreak, run);
    previousDay = day;
  }
  const activeToday = run > 0;
  return { currentStreak: activeToday ? run : runBeforeToday, bestStreak, activeToday };
}

const isStats = (value: unknown): value is GithubProfileStats =>
  isRecord(value) &&
  hasExactly(value, STATS_KEYS) &&
  COUNT_FIELDS.every((field) => isCount(value[field])) &&
  typeof value.distinctExternalReposExact === "boolean" &&
  typeof value.activeToday === "boolean";

/** Whether the totals agree with each other and with the calendar they came with. */
function isConsistent(
  stats: GithubProfileStats,
  calendar: ReadonlyArray<GithubProfileDay>,
): boolean {
  const streaks = computeStreaks(calendar);
  return (
    stats.distinctExternalRepos <= stats.externalMergedPrs &&
    stats.externalMergedPrs <= stats.mergedPrsTotal &&
    calendar.reduce((sum, day) => sum + day.count, 0) === stats.totalContributions &&
    streaks.currentStreak === stats.currentStreak &&
    streaks.bestStreak === stats.bestStreak &&
    streaks.activeToday === stats.activeToday
  );
}

export const compareKeys = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const sumOf = (counts: ReadonlyArray<number>) => counts.reduce((sum, count) => sum + count, 0);

/** The most pull requests, then the most merges, then the latest merge, then the name. */
const compareShippingRepos = (a: ShippingRepo, b: ShippingRepo): number =>
  b.mergedPrs + b.openPrs - (a.mergedPrs + a.openPrs) ||
  b.mergedPrs - a.mergedPrs ||
  compareKeys(b.lastMergedAt ?? "", a.lastMergedAt ?? "") ||
  compareKeys(a.repo.toLowerCase(), b.repo.toLowerCase());

/** `owner/repo` where the owner is also a possible login, as every owner on GitHub is. */
export const isShippingRepoName = (repo: string): boolean =>
  isSafeGithubRepo(repo) && LOGIN_PATTERN.test(repo.slice(0, repo.indexOf("/")));

function parseShippingWeek(value: unknown, startDate: string | undefined): ShippingWeekData | null {
  if (!isRecord(value) || !hasExactly(value, SHIPPING_WEEK_KEYS)) return null;
  const { merged, sampled, repos, stillOpen } = value;
  if (startDate === undefined || value.startDate !== startDate) return null;
  if (!isCount(merged) || !isCount(sampled) || !isCount(repos) || !isCount(stillOpen)) return null;
  if (repos > sampled || sampled > merged || sampled > MAX_SAMPLED_PRS) return null;
  return { startDate, merged, sampled, repos, stillOpen };
}

/** The last merge has to be in the last of the `windows` that has any. */
function parseShippingRepo(
  value: unknown,
  windows: ReadonlyArray<Pick<ShippingWeek, "startDate" | "endDate">>,
): ShippingRepo | null {
  if (!isRecord(value) || !hasExactly(value, SHIPPING_REPO_KEYS)) return null;
  const { repo, openPrs, mergedPrs, recentMerged12w, lastMergedAt } = value;
  if (typeof repo !== "string" || !isShippingRepoName(repo)) return null;
  if (!isCount(openPrs) || !isCount(mergedPrs) || openPrs + mergedPrs === 0) return null;
  if (!Array.isArray(recentMerged12w) || recentMerged12w.length !== SHIPPING_WEEKS) return null;
  const recent: ReadonlyArray<unknown> = recentMerged12w;
  if (!recent.every(isCount) || sumOf(recent) !== mergedPrs) return null;
  if (lastMergedAt === null) {
    return mergedPrs === 0
      ? { repo, openPrs, mergedPrs, recentMerged12w: recent, lastMergedAt }
      : null;
  }
  if (!isCanonicalTimestamp(lastMergedAt) || mergedPrs === 0) return null;
  const lastWeek = windows[recent.findLastIndex((count) => count > 0)];
  const day = lastMergedAt.slice(0, 10);
  if (lastWeek === undefined || day < lastWeek.startDate || day > lastWeek.endDate) return null;
  return { repo, openPrs, mergedPrs, recentMerged12w: recent, lastMergedAt };
}

/** Counts are only compared when one search or sample gave both, since GitHub changes in between. */
function parseShipping(
  value: unknown,
  calendar: ReadonlyArray<GithubProfileDay>,
): GithubShipping | null {
  if (!isRecord(value) || !hasExactly(value, SHIPPING_KEYS)) return null;
  const { openTotal, openPublic, mergedPublic, openSampled, openBefore, repoCount } = value;
  if (
    !isCount(openTotal) ||
    !isCount(openPublic) ||
    !isCount(mergedPublic) ||
    !isCount(openSampled) ||
    !isCount(openBefore) ||
    !isCount(repoCount) ||
    !Array.isArray(value.weeks) ||
    value.weeks.length !== SHIPPING_WEEKS ||
    !Array.isArray(value.repos) ||
    value.repos.length !== Math.min(MAX_SHIPPING_REPOS, repoCount)
  ) {
    return null;
  }

  // The calendar ends on the day of the check, and so does the last window.
  const windows = shippingWeeks(calendar, SHIPPING_WEEKS);
  const weeks: Array<ShippingWeekData> = [];
  for (const [index, raw] of (value.weeks as ReadonlyArray<unknown>).entries()) {
    const week = parseShippingWeek(raw, windows[index]?.startDate);
    if (week === null || week.repos > repoCount) return null;
    weeks.push(week);
  }
  if (openSampled > Math.min(openPublic, MAX_SAMPLED_PRS)) return null;
  if (openBefore + sumOf(weeks.map((week) => week.stillOpen)) !== openSampled) return null;
  if (repoCount > openSampled + sumOf(weeks.map((week) => week.sampled))) return null;

  const repos: Array<ShippingRepo> = [];
  const names = new Set<string>();
  for (const raw of value.repos as ReadonlyArray<unknown>) {
    const repo = parseShippingRepo(raw, windows);
    if (repo === null || names.has(repo.repo.toLowerCase())) return null;
    const previous = repos.at(-1);
    if (previous !== undefined && compareShippingRepos(previous, repo) >= 0) return null;
    names.add(repo.repo.toLowerCase());
    repos.push(repo);
  }
  if (sumOf(repos.map((repo) => repo.openPrs)) > openSampled) return null;
  const overcounted = weeks.some((week, index) => {
    const merges = repos.map((repo) => repo.recentMerged12w[index] ?? 0);
    return sumOf(merges) > week.sampled || merges.filter((count) => count > 0).length > week.repos;
  });
  if (overcounted) return null;
  return {
    openTotal,
    openPublic,
    mergedPublic,
    openSampled,
    openBefore,
    repoCount,
    weeks,
    repos,
  };
}

/** Null unless every part of the file holds up. There is no partly trusted profile. */
export function parseGithubProfile(contents: string): GithubProfileSnapshot | null {
  if (new TextEncoder().encode(contents).byteLength > MAX_PROFILE_BYTES) return null;
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.version !== 2) return null;
  if (!hasExactly(value, SNAPSHOT_KEYS)) return null;
  if (value.pollIntervalSec !== PROFILE_POLL_SEC) return null;
  const { checkedAt, login, stats } = value;
  if (!isCanonicalTimestamp(checkedAt)) return null;
  if (typeof login !== "string" || !LOGIN_PATTERN.test(login)) return null;
  const profileUrl = `https://github.com/${login}`;
  if (value.profileUrl !== profileUrl) return null;
  const staleReason = STALE_REASONS.find((reason) => reason === value.staleReason) ?? null;
  if (staleReason === null && value.staleReason !== null) return null;
  const calendar = parseCalendar(value.calendar, checkedAt.slice(0, 10));
  if (calendar === null || !isStats(stats) || !isConsistent(stats, calendar)) return null;
  const shipping = parseShipping(value.shipping, calendar);
  if (shipping === null) return null;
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

export type StoredProfile = StoredSnapshot<GithubProfileSnapshot>;
export const storeProfileRead = storeSnapshotRead<GithubProfileSnapshot>;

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
  stored: StoredProfile,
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

export const utcMs = (date: string) => Date.parse(`${date}T00:00:00.000Z`);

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

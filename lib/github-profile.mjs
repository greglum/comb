import { closeSync, fchmodSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { GITHUB_PROFILE_FILE, GITHUB_PROFILE_STATE_FILE } from "./config.mjs";
import {
  GH_AUTH_EXIT,
  headerWaitSec,
  isObject,
  lockFile,
  parseGhHttpResponse,
  readJson,
  runGh,
  serializeJson,
  waitDetail,
  writePrivateJson,
} from "./github-inbox.mjs";

export const PROFILE_POLL_SEC = 900;
export const MAX_PROFILE_BYTES = 32 * 1024;

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 364;
const SEARCH_PAGE = 100;
const SHIPPING_WEEKS = 12;
const MAX_SHIPPING_REPOS = 10;
/** A full answer of 14 pages with 100 results each is about 630 KB. */
const MAX_GH_OUTPUT_BYTES = 1024 * 1024;
const MAX_BACKOFF_SEC = 60 * 60;
/** Longer than one whole run: up to 5 s of waiting for its turn and two gh calls of 15 s. */
const LOCK_WAIT_SEC = 40;
/** GitHub's own wait times are kept, but a broken one must not stop the collector for good. */
const MAX_WAIT_MS = DAY_MS;

/** The only failure texts that are stored or shown. gh output can quote private data. */
const SIGN_IN = "GitHub sign-in required";
const RATE_LIMITED = "GitHub rate limit reached";
const TIMED_OUT = "GitHub request timed out";
const UNAVAILABLE = "GitHub unavailable";
const NO_GH = "gh was not found";
const INVALID = "Invalid GitHub response";
const REASONS = new Set([SIGN_IN, RATE_LIMITED, TIMED_OUT, UNAVAILABLE, NO_GH, INVALID]);

const PROFILE_QUERY = `query ShippingProfile($from: DateTime!, $to: DateTime!) {
  viewer {
    login
    contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      totalIssueContributions
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
    pullRequests(first: 1, states: [MERGED]) { totalCount }
    open: pullRequests(first: 1, states: [OPEN]) { totalCount }
  }
  rateLimit { remaining resetAt }
}`;

const WEEK_ALIASES = Array.from({ length: SHIPPING_WEEKS }, (_, n) => `w${n}`);
const prSearch = (alias, variable, timeField) => `${alias}: search(query: $${variable}, type: ISSUE, first: ${SEARCH_PAGE}) {
    issueCount
    pageInfo { hasNextPage }
    nodes { ... on PullRequest { id ${timeField} repository { id nameWithOwner isPrivate visibility } } }
  }`;

// No variable can be called $query: gh keeps the field name "query" for the document itself.
const EXTERNAL_QUERY = `query ShippingExternal(${["searchQuery", "openQuery", "mergedQuery", ...WEEK_ALIASES]
  .map((name) => `$${name}: String!`)
  .join(", ")}) {
  viewer { login }
  external: search(query: $searchQuery, type: ISSUE, first: ${SEARCH_PAGE}) {
    issueCount
    pageInfo { hasNextPage }
    nodes { ... on PullRequest { repository { id isPrivate visibility } } }
  }
  ${prSearch("open", "openQuery", "createdAt")}
  merged: search(query: $mergedQuery, type: ISSUE, first: 1) { issueCount }
  ${WEEK_ALIASES.map((alias) => prSearch(alias, alias, "mergedAt")).join("\n  ")}
  rateLimit { remaining resetAt }
}`;

const SNAPSHOT_KEYS = ["version", "checkedAt", "pollIntervalSec", "staleReason", "login", "profileUrl", "calendar", "stats", "shipping"];
const COUNT_KEYS = [
  ...["commits", "prs", "reviews", "issues", "totalContributions"],
  ...["mergedPrsTotal", "externalMergedPrs", "distinctExternalRepos"],
];
const STAT_KEYS = [...COUNT_KEYS, "distinctExternalReposExact", "currentStreak", "bestStreak", "activeToday"];
const SHIPPING_COUNT_KEYS = ["openTotal", "openPublic", "mergedPublic", "openSampled", "openBefore", "repoCount"];
const SHIPPING_KEYS = [...SHIPPING_COUNT_KEYS, "weeks", "repos"];
const WEEK_COUNT_KEYS = ["merged", "sampled", "repos", "stillOpen"];
const REPO_KEYS = ["repo", "openPrs", "mergedPrs", "recentMerged12w", "lastMergedAt"];
const REPO_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isLogin = (value) => typeof value === "string" && LOGIN_RE.test(value);
const isId = (value) => typeof value === "string" && value !== "";
const hasExactKeys = (value, keys) =>
  isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const windowStart = (nowMs) => (Math.floor(nowMs / DAY_MS) - (WINDOW_DAYS - 1)) * DAY_MS;
const sum = (counts) => counts.reduce((total, count) => total + count, 0);
/** The size on disk, as writeProfile writes it. */
const fileBytes = (value) => Buffer.byteLength(serializeJson(value, { compact: true }));
const writeProfile = (path, snapshot) => writePrivateJson(path, snapshot, { compact: true });

function isCanonicalTime(value) {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return !Number.isNaN(ms) && new Date(ms).toISOString() === value;
}

function isRepoName(value) {
  const parts = typeof value === "string" ? value.split("/") : [];
  return parts.length === 2 && isLogin(parts[0]) && REPO_NAME_RE.test(parts[1]) && !/^\.+$/.test(parts[1]);
}

/** Only what GitHub explicitly calls public. A missing or unknown visibility counts as private. */
const isPublicRepo = (repo) => isId(repo?.id) && repo.isPrivate === false && repo.visibility === "PUBLIC";

/** Twelve UTC weeks from Sunday to Saturday, oldest first. The last one ends today. */
function shippingWindow(nowMs) {
  const today = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const thisSunday = today - new Date(today).getUTCDay() * DAY_MS;
  return WEEK_ALIASES.map((_, n) => {
    const start = thisSunday - (SHIPPING_WEEKS - 1 - n) * 7 * DAY_MS;
    return { startDate: isoDay(start), endDate: isoDay(Math.min(start + 6 * DAY_MS, today)) };
  });
}

/**
 * Streaks over an ascending list of UTC days, the last of which is today. A quiet today does not end
 * a streak yet, because the day is not over.
 */
export function computeStreaks(calendar) {
  let run = 0;
  let runBefore = 0;
  let bestStreak = 0;
  let previousDay = null;
  for (const { date, count } of calendar) {
    const day = Date.parse(`${date}T00:00:00Z`) / DAY_MS;
    runBefore = day - 1 === previousDay ? run : 0;
    run = count > 0 ? runBefore + 1 : 0;
    bestStreak = Math.max(bestStreak, run);
    previousDay = day;
  }
  const activeToday = (calendar.at(-1)?.count ?? 0) > 0;
  return { currentStreak: activeToday ? run : runBefore, bestStreak, activeToday };
}

/** Most active first. ISO times and lowercase ASCII names sort as plain text. */
function compareRepos(a, b) {
  const byActivity = b.mergedPrs + b.openPrs - (a.mergedPrs + a.openPrs) || b.mergedPrs - a.mergedPrs;
  if (byActivity) return byActivity;
  const [timeA, timeB] = [a.lastMergedAt ?? "", b.lastMergedAt ?? ""];
  if (timeA !== timeB) return timeA > timeB ? -1 : 1;
  const [nameA, nameB] = [a.repo.toLowerCase(), b.repo.toLowerCase()];
  return nameA === nameB ? 0 : nameA < nameB ? -1 : 1;
}

function isShippingRepo(row, window) {
  if (!hasExactKeys(row, REPO_KEYS) || !isRepoName(row.repo)) return false;
  const { openPrs, mergedPrs, recentMerged12w: recent, lastMergedAt } = row;
  if (!isCount(openPrs) || !isCount(mergedPrs) || openPrs + mergedPrs === 0) return false;
  if (!Array.isArray(recent) || recent.length !== SHIPPING_WEEKS || !recent.every(isCount)) return false;
  if (sum(recent) !== mergedPrs) return false;
  if (mergedPrs === 0) return lastMergedAt === null;
  if (!isCanonicalTime(lastMergedAt)) return false;
  const { startDate, endDate } = window[recent.findLastIndex((count) => count > 0)];
  const day = lastMergedAt.slice(0, 10);
  return day >= startDate && day <= endDate;
}

function isShipping(shipping, checkedMs) {
  if (!hasExactKeys(shipping, SHIPPING_KEYS) || !SHIPPING_COUNT_KEYS.every((key) => isCount(shipping[key]))) return false;
  const { openPublic, openSampled, openBefore, repoCount, weeks, repos } = shipping;
  const window = shippingWindow(checkedMs);
  if (!Array.isArray(weeks) || weeks.length !== SHIPPING_WEEKS) return false;
  const hasEveryWeek = weeks.every(
    (week, n) =>
      hasExactKeys(week, ["startDate", ...WEEK_COUNT_KEYS]) &&
      week.startDate === window[n].startDate &&
      WEEK_COUNT_KEYS.every((key) => isCount(week[key])) &&
      week.repos <= week.sampled &&
      week.sampled <= Math.min(week.merged, SEARCH_PAGE) &&
      week.repos <= repoCount,
  );
  if (!hasEveryWeek || openSampled > Math.min(openPublic, SEARCH_PAGE)) return false;
  if (openBefore + sum(weeks.map((week) => week.stillOpen)) !== openSampled) return false;
  if (repoCount > openSampled + sum(weeks.map((week) => week.sampled))) return false;

  if (!Array.isArray(repos) || repos.length !== Math.min(repoCount, MAX_SHIPPING_REPOS)) return false;
  if (!repos.every((row) => isShippingRepo(row, window))) return false;
  if (new Set(repos.map((row) => row.repo.toLowerCase())).size !== repos.length) return false;
  if (!repos.every((row, n) => n === 0 || compareRepos(repos[n - 1], row) < 0)) return false;
  // The rows are part of the samples, so they cannot add up to more.
  if (sum(repos.map((row) => row.openPrs)) > openSampled) return false;
  return weeks.every((week, n) => {
    const merges = repos.map((row) => row.recentMerged12w[n]);
    return sum(merges) <= week.sampled && merges.filter((count) => count > 0).length <= week.repos;
  });
}

/** Checks everything the client checks, so nothing it would reject is ever written or kept. */
function isProfile(snapshot) {
  if (!hasExactKeys(snapshot, SNAPSHOT_KEYS)) return false;
  if (!hasExactKeys(snapshot.stats, STAT_KEYS)) return false;
  const { checkedAt, login, calendar, stats, staleReason } = snapshot;
  if (snapshot.version !== 2 || snapshot.pollIntervalSec !== PROFILE_POLL_SEC) return false;
  if (staleReason !== null && !REASONS.has(staleReason)) return false;
  if (!isLogin(login) || snapshot.profileUrl !== `https://github.com/${login}`) return false;

  if (!isCanonicalTime(checkedAt)) return false;
  const checkedMs = Date.parse(checkedAt);
  if (!Array.isArray(calendar) || calendar.length !== WINDOW_DAYS) return false;
  const firstDay = windowStart(checkedMs);
  const hasEveryDay = calendar.every(
    (day, n) => hasExactKeys(day, ["date", "count"]) && day.date === isoDay(firstDay + n * DAY_MS) && isCount(day.count),
  );
  if (!hasEveryDay || !COUNT_KEYS.every((key) => isCount(stats[key]))) return false;
  if (typeof stats.distinctExternalReposExact !== "boolean") return false;
  if (stats.distinctExternalRepos > stats.externalMergedPrs || stats.externalMergedPrs > stats.mergedPrsTotal) return false;
  if (sum(calendar.map((day) => day.count)) !== stats.totalContributions) return false;
  if (!isShipping(snapshot.shipping, checkedMs)) return false;
  const { currentStreak, bestStreak, activeToday } = stats;
  return isDeepStrictEqual({ currentStreak, bestStreak, activeToday }, computeStreaks(calendar));
}

/** The pull requests of one search. Null unless every one is whole, listed once and in a public repository. */
function readPrs(search, timeField) {
  const nodes = search?.nodes;
  if (!isCount(search?.issueCount) || typeof search.pageInfo?.hasNextPage !== "boolean") return null;
  if (!Array.isArray(nodes) || nodes.length > Math.min(search.issueCount, SEARCH_PAGE)) return null;
  const prs = [];
  for (const node of nodes) {
    const repo = node?.repository;
    const ms = typeof node?.[timeField] === "string" ? Date.parse(node[timeField]) : NaN;
    if (!isId(node?.id) || Number.isNaN(ms) || !isPublicRepo(repo) || !isRepoName(repo.nameWithOwner)) return null;
    // GitHub leaves out the milliseconds. The snapshot has them everywhere.
    prs.push({ id: node.id, at: new Date(ms).toISOString(), repoId: repo.id, repo: repo.nameWithOwner });
  }
  return new Set(prs.map((pr) => pr.id)).size === prs.length ? prs : null;
}

/** The public pull requests by week and repository. Null when an answer cannot be trusted. */
function buildShipping(nowMs, openTotal, searches) {
  const window = shippingWindow(nowMs);
  const openPrs = readPrs(searches.open, "createdAt");
  const mergedPrs = WEEK_ALIASES.map((alias) => readPrs(searches[alias], "mergedAt"));
  if (!openPrs || mergedPrs.includes(null)) return null;
  const isInWeek = ({ at }, { startDate, endDate }) => at.slice(0, 10) >= startDate && at.slice(0, 10) <= endDate;
  if (!mergedPrs.every((prs, n) => prs.every((pr) => isInWeek(pr, window[n])))) return null;
  // The weeks do not overlap, so a merge can only be listed once.
  const mergedRepoByPrId = new Map(mergedPrs.flat().map((pr) => [pr.id, pr.repoId]));
  if (mergedRepoByPrId.size !== mergedPrs.flat().length) return null;
  // One opened later today, while this run was busy, still fits the last week. A later day does not.
  const today = isoDay(nowMs);
  if (openPrs.some((pr) => pr.at.slice(0, 10) > today)) return null;
  // One merged a moment ago can still be in the search for open ones, but only in the same repository.
  if (openPrs.some((pr) => mergedRepoByPrId.has(pr.id) && mergedRepoByPrId.get(pr.id) !== pr.repoId)) return null;
  const open = openPrs.filter((pr) => !mergedRepoByPrId.has(pr.id));

  const rows = new Map();
  const idByName = new Map();
  const rowOf = ({ repoId, repo }) => {
    const name = repo.toLowerCase();
    if (!rows.has(repoId)) {
      rows.set(repoId, { repo, openPrs: 0, mergedPrs: 0, recentMerged12w: Array(SHIPPING_WEEKS).fill(0), lastMergedAt: null });
    }
    if (!idByName.has(name)) idByName.set(name, repoId);
    return rows.get(repoId).repo === repo && idByName.get(name) === repoId ? rows.get(repoId) : null;
  };
  // A pull request dropped above still has to agree on its repository.
  if (![...openPrs, ...mergedPrs.flat()].every(rowOf)) return null;

  const stillOpen = Array(SHIPPING_WEEKS).fill(0);
  let openBefore = 0;
  for (const pr of open) {
    rowOf(pr).openPrs += 1;
    const week = window.findLastIndex(({ startDate }) => pr.at.slice(0, 10) >= startDate);
    if (week === -1) openBefore += 1;
    else stillOpen[week] += 1;
  }
  for (const [week, prs] of mergedPrs.entries()) {
    for (const pr of prs) {
      const row = rowOf(pr);
      row.mergedPrs += 1;
      row.recentMerged12w[week] += 1;
      if (row.lastMergedAt === null || pr.at > row.lastMergedAt) row.lastMergedAt = pr.at;
    }
  }
  return {
    openTotal,
    openPublic: searches.open.issueCount,
    mergedPublic: searches.merged?.issueCount,
    openSampled: open.length,
    openBefore,
    repoCount: rows.size,
    weeks: window.map(({ startDate }, n) => ({
      startDate,
      merged: searches[WEEK_ALIASES[n]].issueCount,
      sampled: mergedPrs[n].length,
      repos: new Set(mergedPrs[n].map((pr) => pr.repoId)).size,
      stillOpen: stillOpen[n],
    })),
    repos: [...rows.values()].sort(compareRepos).slice(0, MAX_SHIPPING_REPOS),
  };
}

/**
 * Turns the `data` of both answers into a snapshot. Null when anything is missing or does not add up.
 * Pull request and repository IDs are only compared and counted here, and never stored.
 */
export function buildGithubProfile({ nowMs, profile, external }) {
  const viewer = profile?.viewer;
  const activity = viewer?.contributionsCollection;
  const weeks = activity?.contributionCalendar?.weeks;
  const search = external?.external;
  if (!isLogin(viewer?.login) || external?.viewer?.login !== viewer.login) return null;
  if (!Array.isArray(weeks) || !weeks.every((week) => Array.isArray(week?.contributionDays))) return null;

  const repos = Array.isArray(search?.nodes) ? search.nodes.map((node) => node?.repository) : null;
  if (!repos || repos.length > SEARCH_PAGE || typeof search.pageInfo?.hasNextPage !== "boolean") return null;
  if (!repos.every(isPublicRepo)) return null;
  const shipping = buildShipping(nowMs, viewer.open?.totalCount, external);
  if (!shipping) return null;

  // The window can cut through its first and last week.
  const from = isoDay(windowStart(nowMs));
  const to = isoDay(nowMs);
  const calendar = weeks
    .flatMap((week) => week.contributionDays)
    .filter((day) => !(day?.date < from || day?.date > to))
    .map((day) => ({ date: day?.date, count: day?.contributionCount }));

  const snapshot = {
    version: 2,
    checkedAt: new Date(nowMs).toISOString(),
    pollIntervalSec: PROFILE_POLL_SEC,
    staleReason: null,
    login: viewer.login,
    profileUrl: `https://github.com/${viewer.login}`,
    calendar,
    stats: {
      commits: activity.totalCommitContributions,
      prs: activity.totalPullRequestContributions,
      reviews: activity.totalPullRequestReviewContributions,
      issues: activity.totalIssueContributions,
      totalContributions: activity.contributionCalendar.totalContributions,
      mergedPrsTotal: viewer.pullRequests?.totalCount,
      externalMergedPrs: search.issueCount,
      distinctExternalRepos: new Set(repos.map((repo) => repo.id)).size,
      distinctExternalReposExact: !search.pageInfo.hasNextPage && repos.length === search.issueCount,
      ...computeStreaks(calendar),
    },
    shipping,
  };
  return isProfile(snapshot) ? snapshot : null;
}

/** The client refuses a larger file before it parses it, so a padded one does not count here either. */
function readProfile(path, maxBytes = MAX_PROFILE_BYTES) {
  try {
    const raw = readFileSync(path);
    if (raw.length > maxBytes) return null;
    const snapshot = JSON.parse(raw.toString("utf8"));
    return isProfile(snapshot) ? snapshot : null;
  } catch {
    return null;
  }
}

const graphqlArgs = (query, variables) => [
  ...["api", "graphql", "--hostname", "github.com", "--include", "-f", `query=${query}`],
  ...Object.entries(variables).flatMap(([name, value]) => ["-f", `${name}=${value}`]),
];

function parseBody(text) {
  try {
    const body = JSON.parse(text);
    return isObject(body) ? body : null;
  } catch {
    return null;
  }
}

function failureReason(result, response, body, errors) {
  if (result.error?.code === "ETIMEDOUT") return TIMED_OUT;
  if (result.error?.code === "ENOBUFS") return INVALID;
  if (result.error?.code === "ENOENT") return NO_GH;
  if (!response) return !result.error && result.status === GH_AUTH_EXIT ? SIGN_IN : UNAVAILABLE;

  const { status, headers } = response;
  const says = (pattern) => [body, ...errors].some((part) => pattern.test(`${part?.type} ${part?.message}`));
  if (status === 200) {
    if (says(/rate.?limit/i)) return RATE_LIMITED;
    return says(/INSUFFICIENT_SCOPES|FORBIDDEN/) ? SIGN_IN : INVALID;
  }
  if (status === 401) return SIGN_IN;
  if (status === 429) return RATE_LIMITED;
  if (status === 403) {
    const isLimited = headers["retry-after"] || headers["x-ratelimit-remaining"] === "0" || says(/rate.?limit/i);
    return isLimited ? RATE_LIMITED : SIGN_IN;
  }
  return status >= 500 ? UNAVAILABLE : INVALID;
}

/**
 * One request. `reason` is null on success, and `waitUntil` is 0 unless GitHub asked us to hold off.
 * `viewerLogin` is kept next to an error too, because partial data can still name another account.
 */
function askGithub(args, exec, now) {
  const result = exec(args);
  const answeredAt = now();
  const response = result.error ? null : parseGhHttpResponse(result.stdout);
  const body = response && parseBody(response.body);
  // GraphQL reports most of its errors with HTTP 200, sometimes next to partial data.
  const errors = [body?.errors ?? []].flat();
  const isOk = response?.status === 200 && result.status === 0 && isObject(body?.data) && errors.length === 0;
  const reason = isOk ? null : failureReason(result, response, body, errors);

  const waits = [(headerWaitSec(response?.headers ?? {}, answeredAt) ?? 0) * 1000];
  const limit = body?.data?.rateLimit;
  if (limit?.remaining === 0 || reason === RATE_LIMITED) waits.push(Date.parse(limit?.resetAt) - answeredAt);
  const wait = Math.min(Math.max(...waits.filter(Number.isFinite)), MAX_WAIT_MS);
  const login = body?.data?.viewer?.login;
  return {
    data: isOk ? body.data : null,
    reason,
    waitUntil: wait > 0 ? answeredAt + wait : 0,
    viewerLogin: isLogin(login) ? login : null,
  };
}

/** Both requests. `login` is the newest account GitHub named, which matters even when the run fails. */
function fetchProfile(startedAt, maxBytes, exec, now) {
  const window = { from: new Date(windowStart(startedAt)).toISOString(), to: new Date(startedAt).toISOString() };
  const first = askGithub(graphqlArgs(PROFILE_QUERY, window), exec, now);
  const login = first.viewerLogin;
  if (first.reason) return { reason: first.reason, waitUntil: first.waitUntil, login };
  if (!login) return { reason: INVALID, waitUntil: first.waitUntil, login };
  // The first request can use up the limit. A second one would then break the wait GitHub asked for.
  if (first.waitUntil) return { reason: RATE_LIMITED, waitUntil: first.waitUntil, login };

  const merged = `is:pr is:merged is:public author:${login}`;
  const searches = {
    searchQuery: `${merged} -user:${login} sort:updated-desc`,
    openQuery: `is:pr is:open is:public author:${login} sort:created-desc`,
    mergedQuery: merged,
  };
  for (const [n, { startDate, endDate }] of shippingWindow(startedAt).entries()) {
    searches[WEEK_ALIASES[n]] = `${merged} merged:${startDate}..${endDate} sort:updated-desc`;
  }
  const second = askGithub(graphqlArgs(EXTERNAL_QUERY, searches), exec, now);
  const newestLogin = second.viewerLogin ?? login;
  if (second.reason) return { reason: second.reason, waitUntil: second.waitUntil, login: newestLogin };
  const snapshot = buildGithubProfile({ nowMs: startedAt, profile: first.data, external: second.data });
  return {
    snapshot,
    reason: snapshot && fileBytes(snapshot) <= maxBytes ? null : INVALID,
    waitUntil: second.waitUntil,
    login: newestLogin,
  };
}

const report = (status, snapshot, reason = null) => ({ status, reason, stats: snapshot?.stats ?? null });

/** Runs one collection at a time, so an overlapping run cannot overwrite a wait that GitHub asked for. */
export async function syncGithubProfile({
  force = false,
  lockWaitSec = LOCK_WAIT_SEC,
  statePath = GITHUB_PROFILE_STATE_FILE,
  snapshotPath = GITHUB_PROFILE_FILE,
  ...options
} = {}) {
  const lastCheckedAt = () => readJson(statePath)?.lastCheckedAt;
  const checkedBefore = lastCheckedAt();
  // Beside the state it guards, so every caller of that state shares it.
  mkdirSync(dirname(statePath), { recursive: true });
  const fd = openSync(join(dirname(statePath), "github-profile.lock"), "a", 0o600);
  try {
    fchmodSync(fd, 0o600);
    if (!(await lockFile(fd, lockWaitSec, "profile"))) {
      return report("skipped", readProfile(snapshotPath), "another check is still running");
    }
    // If another run collected while this one waited, `force` has what it wanted and the timer counts again.
    const isForced = force && lastCheckedAt() === checkedBefore;
    return await collectGithubProfile({ ...options, force: isForced, statePath, snapshotPath });
  } finally {
    closeSync(fd);
  }
}

/**
 * Collects once, unless it is too early. `force` skips our own waits, so somebody who fixed a sign-in can check
 * at once, but never one for a rate limit or one that GitHub asked for. `maxWaitMs` lets a run that starts slightly early wait for its
 * turn, because launchd's timer would otherwise miss every second one.
 */
async function collectGithubProfile({
  force,
  maxWaitMs = 0,
  maxBytes = MAX_PROFILE_BYTES,
  exec = (args) => runGh(args, MAX_GH_OUTPUT_BYTES),
  now = Date.now,
  sleep = delay,
  statePath,
  snapshotPath,
}) {
  const state = readJson(statePath) ?? {};
  const msLeft = () => {
    const left = Number(force ? state.blockedUntil : state.nextAllowedAt) - now();
    // A wait longer than any we set means the clock was moved back.
    return left > 0 && left <= MAX_WAIT_MS ? left : 0;
  };
  const early = msLeft();
  if (early > maxWaitMs) {
    return { ...report("skipped", readProfile(snapshotPath), state.lastError), waitSec: Math.ceil(early / 1000) };
  }
  if (early > 0) await sleep(early);

  // One clock value for the window and `checkedAt`, so a run across midnight still fits together.
  const startedAt = now();
  const checkedAt = new Date(startedAt).toISOString();
  const { snapshot, reason, waitUntil, login } = fetchProfile(startedAt, maxBytes, exec, now);

  if (reason) {
    const failuresBefore = isCount(state.consecutiveFailures) ? state.consecutiveFailures : 0;
    const backoffSec = Math.min(PROFILE_POLL_SEC * 2 ** Math.min(failuresBefore, 10), MAX_BACKOFF_SEC);
    const nextAllowedAt = Math.max(startedAt + backoffSec * 1000, waitUntil);
    // The wait goes first, so it holds even if the run dies before the snapshot is marked stale.
    writePrivateJson(statePath, {
      version: 1,
      nextAllowedAt,
      blockedUntil: reason === RATE_LIMITED ? nextAllowedAt : waitUntil,
      lastCheckedAt: checkedAt,
      lastSuccessAt: typeof state.lastSuccessAt === "string" ? state.lastSuccessAt : null,
      lastError: reason,
      consecutiveFailures: failuresBefore + 1,
    });
    const previous = readProfile(snapshotPath);
    if (!previous) return report("failed", null, reason);
    if (login && login !== previous.login) {
      // Another account is signed in now, so the old one's numbers must not stay on show.
      rmSync(snapshotPath, { force: true });
      return report("failed", null, reason);
    }
    const stale = { ...previous, staleReason: reason };
    // Too long only with the reason added: the old file then stays as it is, and its age shows it is stale.
    if (fileBytes(stale) <= maxBytes) writeProfile(snapshotPath, stale);
    return report("failed", stale, reason);
  }

  const timing = {
    version: 1,
    nextAllowedAt: Math.max(startedAt + PROFILE_POLL_SEC * 1000, waitUntil),
    // The last allowed request can succeed and still use up the limit.
    blockedUntil: waitUntil,
    lastCheckedAt: checkedAt,
  };
  // The snapshot goes first: if the run dies in between, the next one simply collects again.
  try {
    writeProfile(snapshotPath, snapshot);
  } catch (error) {
    // GitHub did answer, so any wait it asked for still holds even when the snapshot cannot be written.
    writePrivateJson(statePath, {
      ...timing,
      lastSuccessAt: typeof state.lastSuccessAt === "string" ? state.lastSuccessAt : null,
      lastError: "The profile file could not be written",
      consecutiveFailures: isCount(state.consecutiveFailures) ? state.consecutiveFailures : 0,
    });
    throw error;
  }
  writePrivateJson(statePath, {
    ...timing,
    lastSuccessAt: checkedAt,
    lastError: null,
    consecutiveFailures: 0,
  });
  return report("updated", snapshot);
}

/** Prints one line with counts and status. Never a repository, a path or what gh said. */
export async function githubProfileCli({ force = false } = {}) {
  let result;
  try {
    result = await syncGithubProfile({ force, maxWaitMs: 5_000 });
  } catch {
    result = report("failed", null, "local files could not be updated");
  }
  const { status, reason, stats, waitSec } = result;
  const detail = waitDetail(reason, waitSec);
  const counts = stats
    ? `${stats.totalContributions} contributions, ${stats.mergedPrsTotal} merged PRs, ${stats.currentStreak} day streak`
    : "no profile yet";
  const line = `GitHub profile ${status}${detail}: ${counts}`;
  if (status !== "failed") return console.log(line);
  console.error(line);
  process.exitCode = 1;
}

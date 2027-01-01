import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  computeStreaks,
  type GithubProfileDay,
  type GithubProfileStats,
  isGithubProfileStale,
  parseGithubProfile,
  type ShippingRepo,
  shippingWeeks,
  type ShippingWeekData,
  storeProfileRead,
  viewStoredProfile,
} from "./githubProfile";
import {
  boundedCount,
  enrichedShippingWeeks,
  enrichedWeekLabel,
  githubRepoPrsUrl,
  githubShippingUrls,
  isCurrentWeek,
  matchShippingRepoProjects,
  shippingCoverage,
  shippingRepoDetails,
} from "./githubShipping";

const CHECKED_AT = "2026-12-30T18:00:00.000Z";
const CHECKED_MS = Date.parse(CHECKED_AT);
const DAY_MS = 24 * 60 * 60_000;

/** 364 days ending on `lastDate`; `counts` are the last ones and the rest are zero. */
function calendarOf(
  counts: ReadonlyArray<number>,
  lastDate = CHECKED_AT.slice(0, 10),
): ReadonlyArray<GithubProfileDay> {
  const lastMs = Date.parse(`${lastDate}T00:00:00.000Z`);
  return Array.from({ length: 364 }, (_, index) => ({
    date: new Date(lastMs - (363 - index) * DAY_MS).toISOString().slice(0, 10),
    count: counts[index - (364 - counts.length)] ?? 0,
  }));
}

const STATS: GithubProfileStats = {
  commits: 724,
  prs: 186,
  reviews: 83,
  issues: 24,
  totalContributions: 9,
  mergedPrsTotal: 1_264,
  externalMergedPrs: 951,
  distinctExternalRepos: 37,
  distinctExternalReposExact: false,
  currentStreak: 2,
  bestStreak: 2,
  activeToday: false,
};

const CALENDAR = calendarOf([2, 0, 3, 4, 0]);

const inLastWeek = (count: number) => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, count];

const shippingRepo = (repo: string, patch: Partial<ShippingRepo> = {}): ShippingRepo => ({
  repo,
  openPrs: 0,
  mergedPrs: 1,
  recentMerged12w: inLastWeek(1),
  lastMergedAt: "2026-12-28T09:00:00.000Z",
  ...patch,
});

const BUSY = shippingRepo("acme/app", {
  openPrs: 3,
  mergedPrs: 5,
  recentMerged12w: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3],
});
const QUIET = shippingRepo("Acme/Site.js", {
  openPrs: 2,
  mergedPrs: 0,
  recentMerged12w: inLastWeek(0),
  lastMergedAt: null,
});
const SMALL = shippingRepo("acme/lib");

/** Sundays from October 11 to December 27, with merges in the first and the last week. */
const WEEKS: ReadonlyArray<ShippingWeekData> = Array.from({ length: 12 }, (_, index) => ({
  startDate: new Date(Date.parse("2026-10-11T00:00:00.000Z") + index * 7 * DAY_MS)
    .toISOString()
    .slice(0, 10),
  merged: index === 0 ? 2 : index === 11 ? 4 : 0,
  sampled: index === 0 ? 2 : index === 11 ? 4 : 0,
  repos: index === 0 ? 1 : index === 11 ? 2 : 0,
  stillOpen: index === 11 ? 3 : 0,
}));

const SHIPPING = {
  openTotal: 9,
  openPublic: 5,
  mergedPublic: 900,
  openSampled: 5,
  openBefore: 2,
  repoCount: 3,
  weeks: WEEKS,
  repos: [BUSY, QUIET, SMALL],
};

const profile = (patch: Record<string, unknown> = {}) => ({
  version: 2,
  checkedAt: CHECKED_AT,
  pollIntervalSec: 900,
  staleReason: null,
  login: "example",
  profileUrl: "https://github.com/example",
  calendar: CALENDAR,
  stats: STATS,
  shipping: SHIPPING,
  ...patch,
});

const parse = (patch: Record<string, unknown> = {}) =>
  parseGithubProfile(JSON.stringify(profile(patch)));

const withDay = (index: number, day: Record<string, unknown>) =>
  CALENDAR.map((each, at) => (at === index ? { ...each, ...day } : each));

/** No pull requests in the 12 weeks that end with `calendar`. */
const quietShipping = (calendar: ReadonlyArray<GithubProfileDay>) => ({
  ...SHIPPING,
  openSampled: 0,
  openBefore: 0,
  repoCount: 0,
  weeks: shippingWeeks(calendar, 12).map(({ startDate }) => ({
    startDate,
    merged: 0,
    sampled: 0,
    repos: 0,
    stillOpen: 0,
  })),
  repos: [],
});

const withWeek = (index: number, patch: Record<string, unknown>) => ({
  weeks: WEEKS.map((week, at) => (at === index ? { ...week, ...patch } : week)),
});
const withRepo = (patch: Record<string, unknown>) => ({
  repos: [{ ...BUSY, ...patch }, QUIET, SMALL],
});
/** `count` repositories with one open pull request each, in order. The weeks have 6 more merges. */
const openRepos = (count: number, nameOf = (index: number) => `acme/r${index + 10}`) => ({
  openPublic: count,
  openSampled: count,
  openBefore: count - 3,
  repoCount: count,
  repos: Array.from({ length: count }, (_, index) => ({
    ...QUIET,
    openPrs: 1,
    repo: nameOf(index),
  })),
});

const parseV2 = (shipping: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) =>
  parse({ shipping: { ...SHIPPING, ...shipping }, ...patch });

describe("parseGithubProfile", () => {
  it("reads a valid snapshot", () => {
    expect(parse()).toEqual({
      checkedAt: CHECKED_AT,
      staleReason: null,
      login: "example",
      profileUrl: "https://github.com/example",
      calendar: CALENDAR,
      stats: STATS,
      shipping: SHIPPING,
    });
    expect(parse({ staleReason: "GitHub unavailable" })?.staleReason).toBe("GitHub unavailable");
    expect(parse({ staleReason: "gh was not found" })?.staleReason).toBe("gh was not found");
  });

  it.each<[string, Record<string, unknown>]>([
    ["another version", { version: 3 }],
    ["a version 1 file", { version: 1 }],
    ["a file without shipping", { shipping: undefined }],
    ["a file with null shipping", { shipping: null }],
    ["another cadence", { pollIntervalSec: 60 }],
    ["an unknown field", { email: "someone@example.com" }],
    ["an unknown stat", { stats: { ...STATS, stars: 1 } }],
    ["a time with an offset", { checkedAt: "2026-12-30T18:00:00.000+00:00" }],
    ["a free-form stale reason", { staleReason: "token ghp_x was refused" }],
    ["a login with a path", { login: "a/b", profileUrl: "https://github.com/a/b" }],
    ["a link to another host", { profileUrl: "https://github.com.evil.test/example" }],
    ["a script link", { profileUrl: "javascript:alert(1)" }],
    ["a missing day", { calendar: CALENDAR.slice(1) }],
    ["a calendar that ends another day", { calendar: calendarOf([2, 0, 3, 4, 0], "2026-12-29") }],
    ["a duplicate day", { calendar: withDay(5, { date: CALENDAR[4]?.date }) }],
    ["a day that does not exist", { calendar: withDay(60, { date: "2026-02-30" }) }],
    ["a negative count", { calendar: withDay(0, { count: -1 }) }],
    ["a fractional count", { stats: { ...STATS, commits: 1.5 } }],
    ["a text count", { stats: { ...STATS, commits: "724" } }],
    ["a flag that is not a boolean", { stats: { ...STATS, distinctExternalReposExact: 0 } }],
    ["more repositories than merges", { stats: { ...STATS, distinctExternalRepos: 952 } }],
    ["more external merges than merges", { stats: { ...STATS, externalMergedPrs: 1_265 } }],
    ["a total the calendar does not add up to", { stats: { ...STATS, totalContributions: 10 } }],
    ["a made-up streak", { stats: { ...STATS, currentStreak: 47 } }],
    ["a made-up best streak", { stats: { ...STATS, bestStreak: 47 } }],
    ["a made-up today", { stats: { ...STATS, activeToday: true } }],
  ])("rejects %s", (_name, patch) => {
    expect(parse(patch)).toBeNull();
  });

  it.each([
    ["a", true],
    ["A-b", true],
    ["a-b-c", true],
    ["a".repeat(39), true],
    ["a".repeat(40), false],
    ["\u212A", false],
    ["\u017F", false],
    ["a--b", false],
    ["-a", false],
    ["a-", false],
  ])("takes the login %j: %s", (login, valid) => {
    expect(parse({ login, profileUrl: `https://github.com/${login}` }) !== null).toBe(valid);
  });

  it("rejects text that is not JSON, and a file over the byte cap", () => {
    expect(parseGithubProfile("{oops")).toBeNull();
    const text = JSON.stringify(profile());
    expect(parseGithubProfile(text.padEnd(32 * 1024))).not.toBeNull();
    expect(parseGithubProfile(text.padEnd(32 * 1024 + 1))).toBeNull();
  });

  it("follows the calendar over a leap day and a new year", () => {
    const checkedAt = "2028-03-01T00:00:00.000Z";
    const calendar = calendarOf([2, 0, 3, 4, 0], "2028-03-01");
    expect(calendar.at(-2)?.date).toBe("2028-02-29");
    expect(calendar.at(-61)?.date).toBe("2028-01-01");
    expect(calendar.at(-62)?.date).toBe("2027-12-31");
    expect(parse({ checkedAt, calendar, shipping: quietShipping(calendar) })).not.toBeNull();
  });
});

describe("parseGithubProfile version 2", () => {
  it("reads a week with more merges than were sampled, and counts of separate requests", () => {
    const busy = withWeek(5, { merged: 118, sampled: 100, repos: 23 });
    const merged = Array.from({ length: 7 }, (_, index) =>
      shippingRepo(`other/r${index}`, {
        recentMerged12w: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0],
        lastMergedAt: "2026-11-16T09:00:00.000Z",
      }),
    );
    const repos = [BUSY, QUIET, SMALL, ...merged];
    expect(parseV2({ ...busy, repoCount: 24, repos })).not.toBeNull();
    expect(parseV2({ openTotal: 1, mergedPublic: 0 })).not.toBeNull();
    expect(parseV2({ openPublic: 140 })).not.toBeNull();
  });

  it("reads a snapshot with no pull requests at all", () => {
    const none = { merged: 0, sampled: 0, repos: 0, stillOpen: 0 };
    const empty = {
      openTotal: 0,
      openPublic: 0,
      mergedPublic: 0,
      openSampled: 0,
      openBefore: 0,
      repoCount: 0,
      weeks: WEEKS.map((week) => ({ ...week, ...none })),
      repos: [],
    };
    expect(parseV2(empty)?.shipping).toEqual(empty);
  });

  it.each<[string, Record<string, unknown>]>([
    ["an unknown field", { email: "someone@example.com" }],
    ["a missing field", { openTotal: undefined }],
    ["a negative count", { openTotal: -1 }],
    ["a fractional count", { mergedPublic: 0.5 }],
    ["a count past the safe integers", { mergedPublic: 2 ** 53 }],
    ["more open read than reported", { openPublic: 4 }],
    ["open that do not add up", { openBefore: 1 }],
    ["an unknown week field", withWeek(3, { title: "Secret" })],
    ["a text week count", withWeek(3, { merged: "1" })],
    ["a missing week", { weeks: WEEKS.slice(1) }],
    ["an extra week", { weeks: [...WEEKS, WEEKS[11]] }],
    ["weeks out of order", { weeks: WEEKS.toReversed() }],
    ["a week from a Monday", withWeek(3, { startDate: "2026-11-02" })],
    ["a repeated week", withWeek(3, { startDate: WEEKS[2]?.startDate })],
    ["more repositories than were sampled", withWeek(3, { merged: 1, sampled: 1, repos: 2 })],
    ["more sampled than merged", withWeek(3, { merged: 1, sampled: 2 })],
    ["more sampled than a page holds", withWeek(3, { merged: 101, sampled: 101 })],
    ["an unknown repository field", withRepo({ description: "Secret" })],
    ["11 repositories", openRepos(11)],
    ["more repositories than were counted", { repoCount: 1 }],
    ["a name twice in another case", { repos: [BUSY, { ...QUIET, repo: "ACME/App" }, SMALL] }],
    ["11 weeks of merges", withRepo({ recentMerged12w: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3] })],
    ["merges that do not add up", withRepo({ mergedPrs: 4 })],
    [
      "a negative week of merges",
      withRepo({ recentMerged12w: [3, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3] }),
    ],
    ["more merges in a week than were sampled", withWeek(0, { merged: 1, sampled: 1 })],
    ["more open than were sampled", withRepo({ openPrs: 5 })],
    ["a merge time without milliseconds", withRepo({ lastMergedAt: "2026-12-28T09:00:00Z" })],
    ["a merge time before the first week", withRepo({ lastMergedAt: "2026-10-10T23:59:59.999Z" })],
    ["a merge time after the last week", withRepo({ lastMergedAt: "2027-01-03T00:00:00.000Z" })],
    ["merges without a time", withRepo({ lastMergedAt: null })],
    [
      "a time without merges",
      { repos: [BUSY, { ...QUIET, lastMergedAt: BUSY.lastMergedAt }, SMALL] },
    ],
  ])("rejects %s", (_name, shipping) => {
    expect(parseV2()).not.toBeNull();
    expect(parseV2(shipping)).toBeNull();
  });

  const withLastMerge = (lastMergedAt: string) => withRepo({ lastMergedAt });
  /** The last merges of `acme/app` in the second week, from October 18 to 24. */
  const withOldMerge = (lastMergedAt: string) => ({
    ...withWeek(1, { merged: 3, sampled: 3, repos: 1 }),
    ...withRepo({ recentMerged12w: [2, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], lastMergedAt }),
  });
  const tenOf = (repoCount: number) => ({ ...openRepos(10), repoCount });

  // Each pair is either side of one rule, so that nothing else can be what rejects the second.
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    [
      "a repository without activity",
      {},
      {
        repos: [
          BUSY,
          QUIET,
          { ...SMALL, mergedPrs: 0, recentMerged12w: inLastWeek(0), lastMergedAt: null },
        ],
      },
    ],
    [
      "a merge the day after the check",
      withLastMerge("2026-12-30T23:59:59.999Z"),
      withLastMerge("2026-12-31T00:00:00.000Z"),
    ],
    [
      "a merge in the new year, in the same week as the check",
      withLastMerge("2026-12-30T00:00:00.000Z"),
      withLastMerge("2027-01-01T00:00:00.000Z"),
    ],
    [
      "a last merge before the last week with merges",
      withLastMerge("2026-12-27T00:00:00.000Z"),
      withLastMerge("2026-12-26T23:59:59.999Z"),
    ],
    [
      "a last merge after the last week with merges",
      withOldMerge("2026-10-24T23:59:59.999Z"),
      withOldMerge("2026-10-25T00:00:00.000Z"),
    ],
    [
      "more open read than a page holds",
      { openPublic: 140, openSampled: 100, openBefore: 97 },
      { openPublic: 140, openSampled: 101, openBefore: 98 },
    ],
    ["fewer repositories than were counted", {}, { repos: [BUSY, QUIET] }],
    ["nine repositories of eleven", tenOf(11), { ...tenOf(11), repos: openRepos(9).repos }],
    [
      "more repositories in a week than in all",
      withWeek(3, { merged: 4, sampled: 4, repos: 3 }),
      withWeek(3, { merged: 4, sampled: 4, repos: 4 }),
    ],
    ["more repositories than pull requests read", tenOf(16), tenOf(17)],
    ["repositories out of order", {}, { repos: [QUIET, BUSY, SMALL] }],
    [
      "tied repositories out of order",
      openRepos(10),
      { ...openRepos(10), repos: openRepos(10).repos.toReversed() },
    ],
    [
      "more repositories with merges in a week than it counted",
      withWeek(11, { repos: 2 }),
      withWeek(11, { repos: 1 }),
    ],
  ])("rejects %s", (_name, valid, invalid) => {
    expect(parseV2(valid)).not.toBeNull();
    expect(parseV2(invalid)).toBeNull();
  });

  it("rejects an unknown field next to shipping", () => {
    expect(parseV2({}, { email: "someone@example.com" })).toBeNull();
  });

  it.each([
    "acme",
    "acme/app/pulls",
    "acme/..",
    "../app",
    "acme/",
    "acme%2Fapp",
    "acme/app?q=1",
    "acme/app#x",
    "acme/app pulls",
    "acme\\app",
    "-acme/app",
    "ac.me/app",
    "\u212Aelvin/app",
    "acme/\u0430pp",
    "https://evil.test/acme",
    `${"a".repeat(40)}/app`,
    `acme/${"a".repeat(101)}`,
  ])("rejects the repository name %j, and builds no link from it", (repo) => {
    expect(parseV2(withRepo({ repo }))).toBeNull();
    expect(githubRepoPrsUrl(repo, "example")).toBeNull();
  });

  it("keeps ten repositories with the longest names under the byte cap, counted in UTF-8", () => {
    const longest = openRepos(10, (index) => `${"o".repeat(39)}/${"r".repeat(99)}${index}`);
    const text = JSON.stringify(profile({ shipping: { ...SHIPPING, ...longest } }));
    expect(parseGithubProfile(text)?.shipping.repos).toHaveLength(10);
    expect(parseGithubProfile(text.padEnd(32 * 1024))).not.toBeNull();
    expect(parseGithubProfile(text.padEnd(32 * 1024 + 1))).toBeNull();
    // The last of two equal keys is the one read, so the filler only adds to the size.
    const room = 32 * 1024 - text.length - '"login":"",'.length;
    const filled = (filler: string) => `{"login":"${filler.repeat(room)}",${text.slice(1)}`;
    expect(filled("\u00e9")).toHaveLength(32 * 1024);
    expect(parseGithubProfile(filled("e"))).not.toBeNull();
    expect(parseGithubProfile(filled("\u00e9"))).toBeNull();
  });

  it("aligns its weeks with the calendar on a Sunday, a Saturday and over a leap day", () => {
    for (const lastDate of ["2026-12-27", "2027-01-02", "2028-03-01"]) {
      const calendar = calendarOf([2, 0, 3, 4, 0], lastDate);
      const checkedAt = `${lastDate}T00:00:00.000Z`;
      expect(parse({ checkedAt, calendar, shipping: quietShipping(calendar) })).not.toBeNull();
    }
  });
});

describe("shipping labels", () => {
  const labels = (shipping: Record<string, unknown> = {}) => {
    const snapshot = parseV2(shipping);
    if (snapshot === null) throw new Error("The fixture is not valid");
    const coverage = shippingCoverage(snapshot.shipping);
    return {
      week: enrichedShippingWeeks(snapshot.calendar, snapshot.shipping)
        .map(enrichedWeekLabel)
        .at(-1),
      repo: shippingRepoDetails(BUSY, coverage),
      coverage,
    };
  };

  it("gives exact counts when all was read", () => {
    expect(labels()).toEqual({
      week: "December 27, 2026 to December 30, 2026 so far, 4 merged pull requests, 2 repositories, 3 opened that week and still open, 7 contributions",
      repo: "5 merged in 12 weeks, 3 open now",
      coverage: { mergedExact: true, openExact: true },
    });
    expect(boundedCount(1_200, true)).toBe("1,200");
  });

  it("gives lower bounds for what a sample may have missed", () => {
    expect(labels({ ...withWeek(11, { merged: 118 }), openPublic: 140 })).toEqual({
      week: "December 27, 2026 to December 30, 2026 so far, 118 merged pull requests, at least 2 repositories, at least 3 opened that week and still open, 7 contributions",
      repo: "at least 5 merged in 12 weeks, at least 3 open now",
      coverage: { mergedExact: false, openExact: false },
    });
    expect(boundedCount(23, false)).toBe("≥23");
  });
});

describe("GitHub links", () => {
  it("builds the four links", () => {
    expect(githubShippingUrls("Some-User")).toEqual({
      profile: "https://github.com/Some-User",
      open: "https://github.com/pulls?q=is%3Apr+is%3Aopen+author%3ASome-User",
      merged: "https://github.com/pulls?q=is%3Apr+is%3Amerged+author%3ASome-User",
    });
    expect(githubRepoPrsUrl("acme/Site.js", "Some-User")).toBe(
      "https://github.com/acme/Site.js/pulls?q=is%3Apr+author%3ASome-User",
    );
  });

  it.each(["", "a b", "a/b", "a+is%3Aprivate", "a&x=1", "a#", "\u212A", "-a"])(
    "builds none for the login %j",
    (login) => {
      expect(githubShippingUrls(login)).toBeNull();
      expect(githubRepoPrsUrl("acme/app", login)).toBeNull();
    },
  );
});

describe("matchShippingRepoProjects", () => {
  const project = (key: string, patch: Record<string, unknown> = {}) => {
    const [environmentId = "", id = ""] = key.split(":");
    return {
      environmentId: EnvironmentId.make(environmentId),
      id: ProjectId.make(id),
      title: id,
      archivedAt: null,
      repositoryIdentity: {
        canonicalKey: "github.com/acme/app",
        provider: "github",
        owner: "Acme",
        name: "App",
      },
      ...patch,
    } as unknown as EnvironmentProject;
  };
  const match = (keys: ReadonlyArray<EnvironmentProject>, active: ReadonlyArray<string> = []) => {
    const found = matchShippingRepoProjects("acme/app", keys, active);
    return (
      found && {
        ...found,
        projects: found.projects.map((each) => `${each.environmentId}:${each.id}`),
      }
    );
  };

  it("finds the one live project with the same verified identity", () => {
    const others = [
      project("laptop:archived", { archivedAt: CHECKED_AT }),
      project("laptop:fork", {
        repositoryIdentity: {
          canonicalKey: "github.com/me/app",
          provider: "github",
          owner: "me",
          name: "app",
        },
      }),
      project("laptop:gitlab", {
        repositoryIdentity: {
          canonicalKey: "gitlab.com/acme/app",
          provider: "gitlab",
          owner: "acme",
          name: "app",
        },
      }),
      project("laptop:app", { title: "acme/app", repositoryIdentity: null }),
    ];
    expect(match(others)).toBeNull();
    expect(match([...others, project("laptop:live")])).toEqual({
      projects: ["laptop:live"],
      projectKey: "laptop:live",
      ambiguous: false,
    });
  });

  it("singles out the only active one of several, whatever else is active", () => {
    const projects = ["server:app", "laptop:web", "laptop:app"].map((key) => project(key));
    const sorted = ["laptop:app", "laptop:web", "server:app"];
    const first = { projects: sorted, projectKey: "laptop:app", ambiguous: true };
    expect(match(projects)).toEqual(first);
    expect(match(projects, ["laptop:other"])).toEqual(first);
    expect(match(projects, ["server:app", "laptop:web"])).toEqual(first);
    expect(match(projects, ["laptop:other", "server:app"])).toEqual({
      projects: sorted,
      projectKey: "server:app",
      ambiguous: false,
    });
  });
});

describe("computeStreaks", () => {
  it.each([
    ["active today", [1, 1, 0, 1, 2, 3], 3, 3, true],
    ["quiet today, active through yesterday", [0, 1, 1, 0], 2, 2, false],
    ["only yesterday", [1, 0], 1, 1, false],
    ["two quiet days", [5, 5, 5, 0, 0], 0, 3, false],
    ["nothing at all", [], 0, 0, false],
    ["every day", Array.from({ length: 364 }, () => 1), 364, 364, true],
  ])("counts a run %s", (_name, counts, currentStreak, bestStreak, activeToday) => {
    expect(computeStreaks(calendarOf(counts))).toEqual({ currentStreak, bestStreak, activeToday });
  });

  it("ends a run at a missing day, such as a leap day", () => {
    const days = calendarOf([1, 1, 1, 1, 0], "2028-03-02");
    const withoutLeapDay = days.filter(({ date }) => date !== "2028-02-29");
    expect(computeStreaks(days)).toMatchObject({ currentStreak: 4, bestStreak: 4 });
    expect(computeStreaks(withoutLeapDay)).toMatchObject({ currentStreak: 1, bestStreak: 2 });
    const withoutYesterday = days.filter(({ date }) => date !== "2028-03-01");
    expect(computeStreaks(withoutYesterday)).toMatchObject({ currentStreak: 0, bestStreak: 3 });
  });
});

describe("isGithubProfileStale", () => {
  it.each([
    [0, false],
    [2_699_999, false],
    [2_700_000, true],
    [-300_000, false],
    [-300_001, true],
  ])("at an age of %d ms is %s", (ageMs, stale) => {
    expect(
      isGithubProfileStale({ checkedAt: CHECKED_AT, staleReason: null }, CHECKED_MS + ageMs),
    ).toBe(stale);
  });

  it("is stale at once after a failed check", () => {
    const snapshot = { checkedAt: CHECKED_AT, staleReason: "GitHub unavailable" } as const;
    expect(isGithubProfileStale(snapshot, CHECKED_MS)).toBe(true);
  });
});

describe("stored profile", () => {
  const nothing = { scope: null, snapshot: null, failed: false };
  const view = (stored: Parameters<typeof viewStoredProfile>[0], scope: string | null = "a") =>
    viewStoredProfile(stored, scope, CHECKED_MS);

  it("says why there is nothing to show", () => {
    expect(view(nothing, null)).toEqual({ status: "hidden", reason: "unavailable" });
    expect(view(nothing)).toEqual({ status: "hidden", reason: "loading" });
    expect(view(storeProfileRead(nothing, "a", null))).toEqual({
      status: "hidden",
      reason: "missing",
    });
    expect(view(storeProfileRead(nothing, "a", undefined))).toEqual({
      status: "hidden",
      reason: "unavailable",
    });
  });

  it("keeps the last copy as stale through a failed read, and drops it with its file", () => {
    const loaded = storeProfileRead(nothing, "a", parse());
    expect(view(loaded)).toEqual({ status: "ready", snapshot: parse(), stale: false });
    const failed = storeProfileRead(loaded, "a", undefined);
    expect(view(failed)).toEqual({ status: "ready", snapshot: parse(), stale: true });
    expect(view(storeProfileRead(failed, "a", parse()))).toMatchObject({ stale: false });
    expect(view(storeProfileRead(failed, "a", null))).toMatchObject({ reason: "missing" });
  });

  it("never shows one project's copy in another", () => {
    const loaded = storeProfileRead(nothing, "a", parse());
    expect(view(loaded, "b")).toMatchObject({ reason: "loading" });
    expect(view(storeProfileRead(loaded, "b", undefined), "b")).toMatchObject({
      reason: "unavailable",
    });
  });
});

describe("shippingWeeks", () => {
  it.each([
    ["2026-12-30", 12, "2026-10-11", "2026-12-27", true],
    ["2026-12-30", 10, "2026-10-25", "2026-12-27", true],
    // A Sunday starts a week of its own, and a Saturday completes one.
    ["2026-12-27", 12, "2026-10-11", "2026-12-27", true],
    ["2026-12-26", 12, "2026-10-04", "2026-12-20", false],
  ])("ends on %s with %d weeks from a Sunday", (lastDate, count, first, latest, partial) => {
    const weeks = shippingWeeks(calendarOf([], lastDate), count);
    expect(weeks).toHaveLength(count);
    expect(weeks[0]?.startDate).toBe(first);
    expect(weeks.at(-1)).toMatchObject({ startDate: latest, endDate: lastDate, partial });
    expect(weeks.slice(0, -1).some((week) => week.partial)).toBe(false);
  });

  it("adds up weeks over a new year and a leap day", () => {
    const newYear = shippingWeeks(calendarOf([1, 0, 2, 3, 0, 4, 5, 6], "2027-01-03"), 2);
    expect(newYear).toEqual([
      {
        startDate: "2026-12-27",
        endDate: "2027-01-02",
        total: 15,
        partial: false,
      },
      {
        startDate: "2027-01-03",
        endDate: "2027-01-03",
        total: 6,
        partial: true,
      },
    ]);
    // Sunday, February 27 to Saturday, March 4 holds February 29.
    const leap = shippingWeeks(calendarOf([1, 1, 1, 1, 1, 1, 1], "2028-03-04"), 1);
    expect(leap).toMatchObject([{ startDate: "2028-02-27", endDate: "2028-03-04", total: 7 }]);
  });

  it("keeps every contribution, with a partial first week at the start of the calendar", () => {
    const weeks = shippingWeeks(calendarOf(Array.from({ length: 364 }, () => 1)), 60);
    expect(weeks).toHaveLength(53);
    expect(weeks[0]).toMatchObject({ startDate: "2026-01-01", total: 3, partial: true });
    expect(weeks.reduce((sum, week) => sum + week.total, 0)).toBe(364);
  });

  it("stops calling the last week read this week once it is over", () => {
    const week = { startDate: "2026-12-27", endDate: "2026-12-30" };
    expect(isCurrentWeek(week, Date.parse("2027-01-02T23:59:59.999Z"))).toBe(true);
    expect(isCurrentWeek(week, Date.parse("2027-01-03T00:00:00.000Z"))).toBe(false);
  });
});

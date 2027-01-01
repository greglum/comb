import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  type GithubProfileDay,
  type GithubProfileSnapshot,
  type GithubProfileStats,
  isGithubProfileStale,
  parseGithubProfile,
  type ShippingRepo,
  shippingWeeks,
  type ShippingWeekData,
  type StoredSnapshot,
  storeSnapshotRead,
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

const withWeek = (index: number, patch: Record<string, unknown>) => ({
  weeks: WEEKS.map((week, at) => (at === index ? { ...week, ...patch } : week)),
});
const withRepo = (patch: Record<string, unknown>) => ({
  repos: [{ ...BUSY, ...patch }, QUIET, SMALL],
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
    ["a free-form stale reason", { staleReason: "token ghp_x was refused" }],
    ["a time that is not one", { checkedAt: "yesterday" }],
    ["a login with a path", { login: "a/b" }],
    ["a missing day", { calendar: CALENDAR.slice(1) }],
    ["a day that does not exist", { calendar: withDay(60, { date: "2026-13-01" }) }],
    ["a negative count", { calendar: withDay(0, { count: -1 }) }],
    ["a fractional count", { stats: { ...STATS, commits: 1.5 } }],
    ["a text count", { stats: { ...STATS, commits: "724" } }],
    ["a flag that is not a boolean", { stats: { ...STATS, distinctExternalReposExact: 0 } }],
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
    expect(parse({ login })?.profileUrl).toBe(valid ? `https://github.com/${login}` : undefined);
  });

  it("rejects text that is not JSON", () => {
    expect(parseGithubProfile("{oops")).toBeNull();
  });
});

describe("parseGithubProfile shipping", () => {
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
    ["a missing field", { openTotal: undefined }],
    ["a negative count", { openTotal: -1 }],
    ["a fractional count", { mergedPublic: 0.5 }],
    ["a text week count", withWeek(3, { merged: "1" })],
    ["a week without a date", withWeek(3, { startDate: "soon" })],
    ["a missing week", { weeks: WEEKS.slice(1) }],
    ["11 repositories", { repos: Array.from({ length: 11 }, () => SMALL) }],
    ["11 weeks of merges", withRepo({ recentMerged12w: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3] })],
    ["a merge time that is not one", withRepo({ lastMergedAt: "soon" })],
  ])("rejects %s", (_name, shipping) => {
    expect(parseV2(shipping)).toBeNull();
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
  it("builds the three links", () => {
    expect(githubShippingUrls("Some-User")).toEqual({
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
  const nothing: StoredSnapshot<GithubProfileSnapshot> = {
    scope: null,
    snapshot: null,
    failed: false,
  };
  const view = (stored: Parameters<typeof viewStoredProfile>[0], scope: string | null = "a") =>
    viewStoredProfile(stored, scope, CHECKED_MS);

  it("says why there is nothing to show", () => {
    expect(view(nothing, null)).toEqual({ status: "hidden", reason: "unavailable" });
    expect(view(nothing)).toEqual({ status: "hidden", reason: "loading" });
    expect(view(storeSnapshotRead(nothing, "a", null))).toEqual({
      status: "hidden",
      reason: "missing",
    });
    expect(view(storeSnapshotRead(nothing, "a", undefined))).toEqual({
      status: "hidden",
      reason: "unavailable",
    });
  });

  it("keeps the last copy as stale through a failed read, and drops it with its file", () => {
    const loaded = storeSnapshotRead(nothing, "a", parse());
    expect(view(loaded)).toEqual({ status: "ready", snapshot: parse(), stale: false });
    const failed = storeSnapshotRead(loaded, "a", undefined);
    expect(view(failed)).toEqual({ status: "ready", snapshot: parse(), stale: true });
    expect(view(storeSnapshotRead(failed, "a", parse()))).toMatchObject({ stale: false });
    expect(view(storeSnapshotRead(failed, "a", null))).toMatchObject({ reason: "missing" });
  });

  it("never shows one project's copy in another", () => {
    const loaded = storeSnapshotRead(nothing, "a", parse());
    expect(view(loaded, "b")).toMatchObject({ reason: "loading" });
    expect(view(storeSnapshotRead(loaded, "b", undefined), "b")).toMatchObject({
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

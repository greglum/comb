import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildGithubProfile,
  computeStreaks,
  MAX_PROFILE_BYTES,
  PROFILE_POLL_SEC,
  syncGithubProfile,
} from "../lib/github-profile.mjs";

const MODULE = new URL("../lib/github-profile.mjs", import.meta.url).href;
const AGENT_MODULE = new URL("../lib/agent.mjs", import.meta.url).href;
const CONFIG_MODULE = new URL("../lib/config.mjs", import.meta.url).href;
const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));
const COMB = join(REPO, "bin/comb");
/** Runs take their turn with lockf, which only macOS has. Comb itself runs only there. */
const MAC_ONLY = { skip: process.platform !== "darwin" && "needs /usr/bin/lockf" };
const START = Date.parse("2026-12-30T18:00:00.000Z");
const FIRST_DAY = "2026-01-01";
const DAY_MS = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
/** GitHub's own format, which has no milliseconds. */
const githubTime = (ms) => iso(ms).replace(".000Z", "Z");
/** The Sundays of the 12 weeks up to START, a Wednesday. */
const SUNDAYS = [
  ...["2026-10-11", "2026-10-18", "2026-10-25", "2026-11-01", "2026-11-08", "2026-11-15"],
  ...["2026-11-22", "2026-11-29", "2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27"],
];
const WEEKS = SUNDAYS.map((_, n) => `w${n}`);

/** `length` days up to and including `end`. `counts` are the last days, oldest first. */
function days(end, counts, length = 364) {
  const last = Date.parse(`${end}T00:00:00Z`);
  return Array.from({ length }, (_, n) => ({
    date: iso(last - (length - 1 - n) * DAY_MS).slice(0, 10),
    contributionCount: counts[n - length + counts.length] ?? 0,
  }));
}
const toWeeks = (list) =>
  Array.from({ length: Math.ceil(list.length / 7) }, (_, n) => ({ contributionDays: list.slice(n * 7, n * 7 + 7) }));

function profileData({ login = "example", list = days("2026-12-30", [3, 0, 2, 4, 0]), merged = 250 } = {}) {
  return {
    viewer: {
      login,
      email: "secret@example.com",
      contributionsCollection: {
        totalCommitContributions: 5,
        totalPullRequestContributions: 2,
        totalPullRequestReviewContributions: 1,
        totalIssueContributions: 0,
        contributionCalendar: {
          totalContributions: list.reduce((sum, day) => sum + day.contributionCount, 0),
          weeks: toWeeks(list),
        },
      },
      pullRequests: { totalCount: merged },
      open: { totalCount: 45 },
    },
    rateLimit: { remaining: 4900, resetAt: iso(START + 3_600_000) },
  };
}

let lastPr = 0;
const pr = (repo, time, change = {}) => ({
  id: `PR_${(lastPr += 1)}`,
  title: "secret title",
  createdAt: time,
  mergedAt: time,
  repository: { id: `R_${repo.toLowerCase()}`, nameWithOwner: repo, isPrivate: false, visibility: "PUBLIC", ...change },
});
const found = (nodes, issueCount = nodes.length) => ({ issueCount, pageInfo: { hasNextPage: issueCount > nodes.length }, nodes });
const noon = (date) => `${date}T12:00:00Z`;

/** What the 14 other searches find. `weeks` is by alias. */
function shippingData({ open = [pr("octo/tools", noon("2026-12-28"))], openCount, merged = 200, weeks = {} } = {}) {
  const found12 = { w10: [pr("octo/tools", noon("2026-12-21")), pr("octo/Docs", noon("2026-12-22"))], ...weeks };
  return {
    open: found(open, openCount),
    merged: { issueCount: merged },
    ...Object.fromEntries(WEEKS.map((week) => [week, Array.isArray(found12[week] ?? []) ? found(found12[week] ?? []) : found12[week]])),
  };
}

/** `prs` results spread over `repos` repositories. */
const externalData = ({ login = "example", issueCount = 180, prs = 100, repos = 20, hasNextPage = true, ...shipping } = {}) => ({
  viewer: { login },
  external: {
    issueCount,
    pageInfo: { hasNextPage },
    nodes: Array.from({ length: prs }, (_, n) => ({
      title: "secret title",
      repository: { id: `R_secret${n % repos}`, nameWithOwner: "secret/repo", isPrivate: false, visibility: "PUBLIC" },
    })),
  },
  ...shippingData(shipping),
  rateLimit: { remaining: 4899, resetAt: iso(START + 3_600_000) },
});

function http(status, body = "", headers = {}, exit = status === 200 ? 0 : 1) {
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { status: exit, stdout: `HTTP/2.0 ${status} Text\r\n${lines.join("")}\r\n${text}`, stderr: "gh: secret detail" };
}
const ok = (data, headers) => http(200, { data }, headers);
/** GraphQL reports errors with HTTP 200, and gh then exits 1. */
const graphqlError = (error, data = null, headers = {}) => http(200, { data, errors: [error] }, headers, 1);
const good = () => [ok(profileData()), ok(externalData())];

/** A collector on temporary files, with its own clock and scripted answers. */
async function withProfile(run) {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-profile-"));
  const statePath = join(root, "data/github-profile-state.json");
  const snapshotPath = join(root, "agent/github-profile.json");
  const profile = {
    root,
    statePath,
    snapshotPath,
    clock: START,
    calls: [],
    state: () => JSON.parse(readFileSync(statePath, "utf8")),
    snapshot: () => JSON.parse(readFileSync(snapshotPath, "utf8")),
    persisted: () => [statePath, snapshotPath].filter(existsSync).map((path) => readFileSync(path, "utf8")).join("\n"),
    /** Every scripted answer must be used, and no request may be made beyond them. */
    sync: async (answers = [], options = {}) => {
      const queue = [...answers];
      const result = await syncGithubProfile({
        statePath,
        snapshotPath,
        now: () => profile.clock,
        sleep: async (ms) => {
          profile.clock += ms;
        },
        exec: (args) => {
          profile.calls.push(args);
          assert.ok(queue.length > 0, "GitHub must not be asked");
          return queue.shift();
        },
        ...options,
      });
      assert.equal(queue.length, 0, "not every expected request was made");
      return result;
    },
  };
  try {
    await run(profile);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("streaks survive a quiet today, end after two quiet days, and cross leap days and new year", () => {
  const streaks = (end, counts, length) =>
    computeStreaks(days(end, counts, length).map(({ date, contributionCount }) => ({ date, count: contributionCount })));
  for (const [name, end, counts, expected] of [
    ["active today", "2026-12-30", [1, 1, 1, 0, 2, 5], [2, 3, true]],
    ["zero today", "2026-12-30", [0, 1, 2, 3, 0], [3, 3, false]],
    ["yesterday only", "2026-12-30", [0, 0, 1, 0], [1, 1, false]],
    ["today only", "2026-12-30", [0, 0, 1], [1, 1, true]],
    ["two quiet days", "2026-12-30", [1, 1, 0, 0], [0, 2, false]],
    ["no activity", "2026-12-30", [], [0, 0, false]],
    ["leap day", "2028-03-01", [0, 1, 1, 1], [3, 3, true]],
    ["no leap day", "2027-03-01", [0, 1, 1], [2, 2, true]],
    ["year boundary", "2027-01-01", [0, 1, 1, 0], [2, 2, false]],
    ["the whole window", "2026-12-30", Array(364).fill(1), [364, 364, true]],
  ]) {
    const { currentStreak, bestStreak, activeToday } = streaks(end, counts);
    assert.deepEqual([currentStreak, bestStreak, activeToday], expected, name);
  }
  assert.deepEqual(computeStreaks([]), { currentStreak: 0, bestStreak: 0, activeToday: false });
  // 29 February is missing here, so the days on either side are not consecutive.
  const gap = [{ date: "2028-02-28", count: 1 }, { date: "2028-03-01", count: 1 }];
  assert.deepEqual(computeStreaks(gap), { currentStreak: 1, bestStreak: 1, activeToday: true });
});

test("two requests make a complete version 2 snapshot", MAC_ONLY, () =>
  withProfile(async (profile) => {
    const result = await profile.sync(good());
    assert.deepEqual([result.status, result.reason], ["updated", null]);

    const stored = profile.snapshot();
    assert.equal(stored.calendar.length, 364);
    assert.deepEqual(stored.calendar[0], { date: FIRST_DAY, count: 0 });
    assert.deepEqual(stored.calendar.at(-2), { date: "2026-12-29", count: 4 });
    assert.deepEqual({ ...stored, calendar: [] }, {
      version: 2,
      checkedAt: "2026-12-30T18:00:00.000Z",
      pollIntervalSec: 900,
      staleReason: null,
      login: "example",
      profileUrl: "https://github.com/example",
      calendar: [],
      stats: {
        ...{ commits: 5, prs: 2, reviews: 1, issues: 0, totalContributions: 9 },
        ...{ mergedPrsTotal: 250, externalMergedPrs: 180, distinctExternalRepos: 20, distinctExternalReposExact: false },
        ...{ currentStreak: 2, bestStreak: 2, activeToday: false },
      },
      shipping: {
        ...{ openTotal: 45, openPublic: 1, mergedPublic: 200, openSampled: 1, openBefore: 0, repoCount: 2 },
        weeks: SUNDAYS.map((startDate, n) => ({
          startDate,
          ...(n === 10 ? { merged: 2, sampled: 2, repos: 2 } : { merged: 0, sampled: 0, repos: 0 }),
          stillOpen: n === 11 ? 1 : 0,
        })),
        repos: [
          { repo: "octo/tools", openPrs: 1, mergedPrs: 1, recentMerged12w: SUNDAYS.map((_, n) => (n === 10 ? 1 : 0)), lastMergedAt: "2026-12-21T12:00:00.000Z" },
          { repo: "octo/Docs", openPrs: 0, mergedPrs: 1, recentMerged12w: SUNDAYS.map((_, n) => (n === 10 ? 1 : 0)), lastMergedAt: "2026-12-22T12:00:00.000Z" },
        ],
      },
    });
    assert.equal(readFileSync(profile.snapshotPath, "utf8"), `${JSON.stringify(stored)}\n`, "written without extra spaces");
    assert.doesNotMatch(profile.persisted(), /secret|PR_|R_|@/);

    const [first, second] = profile.calls;
    for (const args of [first, second]) {
      assert.deepEqual(args.slice(0, 6), ["api", "graphql", "--hostname", "github.com", "--include", "-f"]);
      // gh refuses a second field called "query".
      assert.equal(args.filter((arg) => arg.startsWith("query=")).length, 1);
    }
    assert.deepEqual(first.slice(7), ["-f", "from=2026-01-01T00:00:00.000Z", "-f", "to=2026-12-30T18:00:00.000Z"]);
    assert.match(first[6], /open: pullRequests\(first: 1, states: \[OPEN\]\) \{ totalCount \}/);
    const variables = ["searchQuery", "openQuery", "mergedQuery", ...WEEKS];
    assert.ok(second[6].includes(`(${variables.map((name) => `$${name}: String!`).join(", ")})`));
    const searches = [...second[6].matchAll(/(\w+): search\(query: \$(\w+), type: ISSUE, first: (\d+)\)/g)].map((found) => found.slice(1));
    assert.deepEqual(searches, [
      ...[["external", "searchQuery", "100"], ["open", "openQuery", "100"], ["merged", "mergedQuery", "1"]],
      ...WEEKS.map((week) => [week, week, "100"]),
    ]);
    assert.doesNotMatch(second[6], /title|body|email|url/i);
    assert.deepEqual(second.slice(7), [
      "-f",
      "searchQuery=is:pr is:merged is:public author:example -user:example sort:updated-desc",
      "-f",
      "openQuery=is:pr is:open is:public author:example sort:created-desc",
      "-f",
      "mergedQuery=is:pr is:merged is:public author:example",
      ...SUNDAYS.flatMap((sunday, n) => {
        const end = n === 11 ? "2026-12-30" : iso(Date.parse(sunday) + 6 * DAY_MS).slice(0, 10);
        return ["-f", `w${n}=is:pr is:merged is:public author:example merged:${sunday}..${end} sort:updated-desc`];
      }),
    ]);
  }));

test("the repository count is exact only when every merge was returned", () => {
  const count = (options) => {
    const snapshot = buildGithubProfile({ nowMs: START, profile: profileData(), external: externalData(options) });
    return [snapshot.stats.distinctExternalRepos, snapshot.stats.distinctExternalReposExact];
  };
  assert.deepEqual(count({ issueCount: 100, prs: 100, repos: 12, hasNextPage: false }), [12, true]);
  assert.deepEqual(count({ issueCount: 0, prs: 0, hasNextPage: false }), [0, true]);
  assert.deepEqual(count({ issueCount: 101, prs: 100, repos: 12, hasNextPage: true }), [12, false]);
  assert.deepEqual(count({ issueCount: 100, prs: 99, repos: 12, hasNextPage: false }), [12, false]);
  assert.deepEqual(count({ issueCount: 100, prs: 100, repos: 12, hasNextPage: true }), [12, false]);
});

test("days outside the window are dropped, and data that does not add up is refused", () => {
  const build = (change = () => {}, nowMs = START) => {
    const input = { nowMs, profile: profileData(), external: externalData() };
    change(input.profile.viewer, input.external, input);
    return buildGithubProfile(input);
  };
  const outside = build((viewer) => {
    const { weeks } = viewer.contributionsCollection.contributionCalendar;
    weeks[0].contributionDays.unshift({ date: "2025-12-31", contributionCount: 7 });
    weeks.at(-1).contributionDays.push({ date: "2026-12-31", contributionCount: 7 });
  });
  assert.deepEqual([outside.calendar.length, outside.calendar[0].date], [364, FIRST_DAY]);

  const calendarOf = (viewer) => viewer.contributionsCollection.contributionCalendar;
  const day = (viewer) => calendarOf(viewer).weeks[3].contributionDays[2];
  for (const [name, change] of [
    ["missing viewer", (_, __, input) => (input.profile.viewer = null)],
    ["search syntax in the login", (viewer, external) => (viewer.login = external.viewer.login = "a b user:x")],
    ["other viewer", (_, external) => (external.viewer.login = "other")],
    ["missing weeks", (viewer) => (calendarOf(viewer).weeks = null)],
    ["missing day", (viewer) => calendarOf(viewer).weeks[3].contributionDays.pop()],
    ["duplicate day", (viewer) => (day(viewer).date = "2026-01-01")],
    ["impossible date", (viewer) => (day(viewer).date = "2026-02-30")],
    ["missing date", (viewer) => (day(viewer).date = null)],
    ["negative count", (viewer) => (day(viewer).contributionCount = -1)],
    ["text count", (viewer) => (day(viewer).contributionCount = "0")],
    ["wrong total", (viewer) => (calendarOf(viewer).totalContributions += 1)],
    ["missing commits", (viewer) => delete viewer.contributionsCollection.totalCommitContributions],
    ["missing merged total", (viewer) => (viewer.pullRequests = null)],
    ["more external than merged", (viewer) => (viewer.pullRequests.totalCount = 179)],
    ["more repositories than merges", (_, external) => (external.external.issueCount = 19)],
    ["missing search", (_, external) => (external.external = null)],
    ["missing page info", (_, external) => (external.external.pageInfo = null)],
    ["empty result", (_, external) => (external.external.nodes[5] = null)],
    ["private repository", (_, external) => (external.external.nodes[5].repository.isPrivate = true)],
    ["missing repository ID", (_, external) => (external.external.nodes[5].repository.id = "")],
    ["internal repository", (_, external) => (external.external.nodes[5].repository.visibility = "INTERNAL")],
    ["missing visibility", (_, external) => delete external.external.nodes[5].repository.visibility],
    ["missing open total", (viewer) => delete viewer.open],
    ["missing public merged count", (_, external) => (external.merged = null)],
    ["missing week", (_, external) => delete external.w4],
    ["missing week page info", (_, external) => (external.w4.pageInfo = null)],
    ["text week count", (_, external) => (external.w4.issueCount = "0")],
    ["more results than the count", (_, external) => (external.w10.issueCount = 1)],
    ["empty week result", (_, external) => (external.w10.nodes[0] = {})],
    ["impossible merge time", (_, external) => (external.w10.nodes[0].mergedAt = "soon")],
    ["merge before its week", (_, external) => (external.w10.nodes[0].mergedAt = "2026-12-19T23:59:59Z")],
    ["merge after its week", (_, external) => (external.w10.nodes[0].mergedAt = "2026-12-27T00:00:00Z")],
    ["missing open time", (_, external) => delete external.open.nodes[0].createdAt],
  ]) {
    assert.equal(build(change), null, name);
  }
  assert.equal(build(undefined, START + DAY_MS), null, "a calendar that ends yesterday is not today's");
});

test("only real GitHub logins are accepted", () => {
  const accepts = (login) =>
    buildGithubProfile({ nowMs: START, profile: profileData({ login }), external: externalData({ login }) }) !== null;
  for (const login of ["a", "K", "a-b", "a-b-c", "a".repeat(39), `${"a-".repeat(19)}a`]) {
    assert.equal(accepts(login), true, login);
  }
  // The Kelvin sign and the long s turn into "k" and "s" when case is ignored.
  for (const login of ["\u212a", "\u017f", "a--b", "-abc", "abc-", "a\n", "", "a".repeat(40), `${"a-".repeat(19)}ab`]) {
    assert.equal(accepts(login), false, JSON.stringify(login));
  }
});

test("a fresh profile is left alone for 15 minutes, unless forced", MAC_ONLY, () =>
  withProfile(async (profile) => {
    await profile.sync(good());
    profile.clock += 600_000;
    const skipped = await profile.sync();
    assert.deepEqual([skipped.status, skipped.waitSec, skipped.stats.mergedPrsTotal], ["skipped", 300, 250]);
    assert.equal((await profile.sync(good(), { force: true })).status, "updated");

    // launchd's timer can fire just early, and must not lose its turn.
    profile.clock += PROFILE_POLL_SEC * 1000 - 200;
    assert.equal((await profile.sync(good(), { maxWaitMs: 5_000 })).status, "updated");
    assert.equal(profile.snapshot().checkedAt, iso(START + 1_500_000));

    profile.clock -= 3 * DAY_MS;
    const earlier = [ok(profileData({ list: days("2026-12-27", [1]) })), ok(externalData({ open: [] }))];
    assert.equal((await profile.sync(earlier)).status, "updated", "a clock moved back does not block");
  }));

test("every failure keeps the last good profile and stores only fixed wording", MAC_ONLY, async () => {
  const cases = [
    [http(401, { message: "secret" }), "GitHub sign-in required"],
    [http(403, { message: "secret" }), "GitHub sign-in required"],
    [{ status: 4, stdout: "", stderr: "secret" }, "GitHub sign-in required"],
    [graphqlError({ type: "INSUFFICIENT_SCOPES", message: "secret" }), "GitHub sign-in required"],
    [http(403, { message: "You have exceeded a secondary rate limit. secret" }), "GitHub rate limit reached"],
    [{ status: null, stdout: http(200).stdout, error: { code: "ETIMEDOUT" } }, "GitHub request timed out"],
    [{ status: null, stdout: null, error: { code: "ENOENT" } }, "gh was not found"],
    [{ status: 1, stdout: "", stderr: "secret" }, "GitHub unavailable"],
    [http(502, "<html>secret"), "GitHub unavailable"],
    [{ status: null, stdout: "HTTP/2.0 200 OK", error: { code: "ENOBUFS" } }, "Invalid GitHub response"],
    [http(404, { message: "secret" }), "Invalid GitHub response"],
    [http(200, '{"data": secret'), "Invalid GitHub response"],
    [http(200, { data: null }), "Invalid GitHub response"],
    [ok({ viewer: { login: "secret login" } }), "Invalid GitHub response"],
    // Partial data next to an error is still a failure.
    [graphqlError({ type: "NOT_FOUND", message: "secret" }, profileData()), "Invalid GitHub response"],
    // The error list counts even if gh itself reports success.
    [http(200, { data: profileData(), errors: [{ type: "NOT_FOUND", message: "secret" }] }), "Invalid GitHub response"],
  ];
  for (const [answer, reason] of cases) {
    await withProfile(async (profile) => {
      const first = await profile.sync([answer]);
      assert.deepEqual(first, { status: "failed", reason, stats: null });
      assert.ok(!existsSync(profile.snapshotPath), "a first failure must not invent a profile");

      profile.clock = profile.state().nextAllowedAt;
      await profile.sync(good());
      const before = profile.snapshot();
      profile.clock += PROFILE_POLL_SEC * 1000;
      assert.equal((await profile.sync([answer])).reason, reason);
      assert.deepEqual(profile.snapshot(), { ...before, staleReason: reason });
      assert.equal(profile.state().lastError, reason);
      assert.equal(profile.state().lastSuccessAt, before.checkedAt);
      assert.doesNotMatch(profile.persisted(), /secret|PR_|R_|@/);
    });
  }
});

test("failures back off for 15, 30 and 60 minutes, force ends that, and a success resets it", MAC_ONLY, () =>
  withProfile(async (profile) => {
    for (const [index, waitSec] of [900, 1800, 3600, 3600].entries()) {
      await profile.sync([http(502)]);
      assert.equal(profile.state().consecutiveFailures, index + 1);
      profile.clock += waitSec * 1000 - 1000;
      const skipped = await profile.sync([]);
      assert.deepEqual([skipped.status, skipped.reason, skipped.waitSec], ["skipped", "GitHub unavailable", 1]);
      profile.clock += 1000;
    }
    await profile.sync([http(401)]);
    assert.equal((await profile.sync(good(), { force: true })).status, "updated", "after the sign-in is fixed");
    assert.deepEqual([profile.state().consecutiveFailures, profile.snapshot().staleReason], [0, null]);
    await profile.sync([http(502)], { force: true });
    assert.equal(profile.state().nextAllowedAt, profile.clock + 900_000);
  }));

test("waits GitHub asks for hold for normal and forced runs, for at most 24 hours", MAC_ONLY, async () => {
  const later = (sec) => iso(START + sec * 1000);
  const reset = (sec) => ({ "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(START / 1000 + sec) });
  const limited = { type: "RATE_LIMITED", message: "API rate limit exceeded for secret" };
  const spent = (data, sec) => ok({ ...data, rateLimit: { remaining: 0, resetAt: later(sec) } });
  for (const [name, answers, waitSec, status] of [
    ["Retry-After", [http(429, "", { "Retry-After": "7200" })], 7200, "failed"],
    ["reset header on a 403", [http(403, "", reset(5400))], 5400, "failed"],
    ["reset header next to a GraphQL error", [graphqlError(limited, null, reset(5400))], 5400, "failed"],
    ["GraphQL reset next to its error", [graphqlError(limited, { rateLimit: { remaining: 0, resetAt: later(4000) } })], 4000, "failed"],
    ["longest of both", [graphqlError(limited, { rateLimit: { remaining: 0, resetAt: later(4000) } }, reset(5400))], 5400, "failed"],
    ["GraphQL error without a time", [graphqlError(limited)], 900, "failed"],
    ["wait shorter than the backoff", [http(429, "", { "Retry-After": "60" })], 900, "failed"],
    ["broken header", [http(429, "", { "Retry-After": "999999999" })], 86_400, "failed"],
    ["broken GraphQL reset", [graphqlError(limited, { rateLimit: { remaining: 0, resetAt: later(9e6) } })], 86_400, "failed"],
    ["limit used up by the first request", [spent(profileData(), 3000)], 3000, "failed"],
    ["second request limited", [ok(profileData()), graphqlError(limited, null, reset(5400))], 5400, "failed"],
    ["limit used up by a success", [ok(profileData()), spent(externalData(), 3000)], 3000, "updated"],
  ]) {
    await withProfile(async (profile) => {
      const result = await profile.sync(answers);
      assert.equal(result.status, status, name);
      assert.equal(result.reason, status === "failed" ? "GitHub rate limit reached" : null, name);
      profile.clock += waitSec * 1000 - 1000;
      for (const force of [false, true]) {
        const skipped = await profile.sync([], { force });
        assert.deepEqual([skipped.status, skipped.waitSec], ["skipped", 1], name);
      }
      profile.clock += 1000;
      assert.equal((await profile.sync([http(502)], { force: true })).status, "failed", `${name}: the wait ends`);
      assert.doesNotMatch(profile.persisted(), /secret/, name);
    });
  }
});

test("a failed second request changes nothing but the stale reason", MAC_ONLY, () =>
  withProfile(async (profile) => {
    await profile.sync(good());
    const before = profile.snapshot();
    const newer = ok(profileData({ merged: 300 }));
    await profile.sync([newer, http(502)], { force: true });
    assert.deepEqual(profile.snapshot(), { ...before, staleReason: "GitHub unavailable" });
  }));

test("another account replaces the old profile, and never leaves it on show", MAC_ONLY, async () => {
  const other = { login: "other" };
  const partial = { type: "NOT_FOUND", message: "secret" };
  await withProfile(async (profile) => {
    await profile.sync(good());
    await profile.sync([ok(profileData(other)), ok(externalData(other))], { force: true });
    assert.deepEqual([profile.snapshot().login, profile.snapshot().profileUrl], ["other", "https://github.com/other"]);
  });
  for (const [name, answers, reason] of [
    ["failure after the switch", [ok(profileData(other)), http(502)], "GitHub unavailable"],
    ["switch between the requests", [ok(profileData()), ok(externalData(other))], "Invalid GitHub response"],
    ["switch next to an error in the first answer", [graphqlError(partial, profileData(other))], "Invalid GitHub response"],
    ["switch next to an error in the second answer", [ok(profileData()), graphqlError(partial, externalData(other))], "Invalid GitHub response"],
  ]) {
    await withProfile(async (profile) => {
      await profile.sync(good());
      assert.deepEqual(await profile.sync(answers, { force: true }), { status: "failed", reason, stats: null }, name);
      assert.ok(!existsSync(profile.snapshotPath), name);
    });
  }
});

test("only one run asks GitHub at a time", { ...MAC_ONLY, timeout: 20_000 }, () =>
  withProfile(async (profile) => {
    await profile.sync(good());
    const checkedAt = profile.snapshot().checkedAt;
    profile.clock = profile.state().nextAllowedAt - 200;
    const asleep = Promise.withResolvers();
    const wake = Promise.withResolvers();
    const first = profile.sync([http(429, "", { "Retry-After": "7200" })], {
      maxWaitMs: 5_000,
      sleep: async (ms) => {
        asleep.resolve();
        await wake.promise;
        profile.clock += ms;
      },
    });
    await asleep.promise;

    const busy = await profile.sync([], { force: true, lockWaitSec: 0 });
    assert.deepEqual([busy.status, busy.reason], ["skipped", "another check is still running"]);
    assert.equal(profile.snapshot().checkedAt, checkedAt);

    // This one waits its turn, then has to respect what the first one was told.
    const second = profile.sync([], { force: true });
    wake.resolve();
    assert.equal((await first).status, "failed");
    assert.deepEqual([(await second).status, (await second).waitSec], ["skipped", 7200]);
  }));

test("a forced run accepts the profile another run collected while it waited", { ...MAC_ONLY, timeout: 20_000 }, () =>
  withProfile(async (profile) => {
    await profile.sync(good());
    profile.clock = profile.state().nextAllowedAt - 200;
    const asleep = Promise.withResolvers();
    const wake = Promise.withResolvers();
    const first = profile.sync(good(), {
      maxWaitMs: 5_000,
      sleep: async (ms) => {
        asleep.resolve();
        await wake.promise;
        profile.clock += ms;
      },
    });
    await asleep.promise;
    const second = profile.sync([], { force: true });
    wake.resolve();
    assert.equal((await first).status, "updated");
    assert.deepEqual([(await second).status, (await second).waitSec], ["skipped", 900]);
  }));

test("files are private and whole, and a profile over the limit is refused, not cut", MAC_ONLY, () =>
  withProfile(async (profile) => {
    for (const path of [profile.statePath, profile.snapshotPath, join(profile.root, "data/github-profile.lock")]) {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "{ half");
      chmodSync(path, 0o644);
    }
    // The largest counts whose sum is still a safe integer.
    const list = days("2026-12-30", Array(364).fill(Math.floor(Number.MAX_SAFE_INTEGER / 364)));
    const largest = [ok(profileData({ list })), ok(externalData())];
    assert.equal((await profile.sync(largest)).status, "updated");
    const size = statSync(profile.snapshotPath).size;
    assert.ok(size < MAX_PROFILE_BYTES, `${size} bytes`);
    for (const [folder, names] of [
      ["agent", ["github-profile.json"]],
      ["data", ["github-profile-state.json", "github-profile.lock"]],
    ]) {
      assert.deepEqual(readdirSync(join(profile.root, folder)).sort(), names);
      for (const name of names) assert.equal(statSync(join(profile.root, folder, name)).mode & 0o777, 0o600, name);
    }

    const before = profile.snapshot();
    const refused = await profile.sync(largest, { force: true, maxBytes: size - 1 });
    assert.equal(refused.reason, "Invalid GitHub response");
    assert.deepEqual(profile.snapshot(), before, "the stale reason would push it over the limit too");

    profile.clock = profile.state().nextAllowedAt;
    await profile.sync(good());
    const smaller = profile.snapshot();
    await profile.sync(largest, { force: true, maxBytes: size - 1 });
    assert.deepEqual(profile.snapshot(), { ...smaller, staleReason: "Invalid GitHub response" });
  }));

/** Each breaks one rule of the stored `shipping` part. */
function damagedShipping(shipping) {
  const change = (edit) => {
    const copy = structuredClone(shipping);
    edit(copy);
    return copy;
  };
  return [
    undefined,
    null,
    change((it) => (it.ids = ["secret"])),
    change((it) => (it.weeks[0].id = "secret")),
    change((it) => (it.repos[0].title = "secret")),
    change((it) => (it.openTotal = -1)),
    change((it) => (it.openBefore = 1)),
    change((it) => it.weeks.pop()),
    change((it) => it.weeks.reverse()),
    change((it) => (it.weeks[10].sampled = 3)),
    change((it) => (it.weeks[10].repos = 3)),
    change((it) => (it.weeks[10].sampled = 1)),
    change((it) => (it.repoCount = 3)),
    change((it) => it.repos.reverse()),
    change((it) => (it.repos[1].repo = "OCTO/TOOLS")),
    change((it) => (it.repos[0].repo = "https://evil.example/octo")),
    change((it) => (it.repos[0].mergedPrs = 2)),
    change((it) => it.repos[0].recentMerged12w.pop()),
    change((it) => (it.repos[0].lastMergedAt = "2026-12-21T12:00:00Z")),
    change((it) => (it.repos[0].lastMergedAt = "2026-12-28T12:00:00.000Z")),
    change((it) => (it.repos[0].lastMergedAt = null)),
  ];
}

const shippingOf = (options, nowMs = START, list = undefined) =>
  buildGithubProfile({ nowMs, profile: profileData({ list }), external: externalData(options) })?.shipping ?? null;

test("weeks run from Sunday to Saturday in UTC, across new year and leap days", MAC_ONLY, () =>
  withProfile(async (profile) => {
    // The first and last Sunday, then the last day, each worked out by hand.
    for (const [now, first, last, today] of [
      ["2027-01-02T23:59:59.999Z", "2026-10-11", "2026-12-27", "2027-01-02"],
      ["2027-01-03T00:00:00.000Z", "2026-10-18", "2027-01-03", "2027-01-03"],
      ["2028-02-29T12:00:00.000Z", "2027-12-12", "2028-02-27", "2028-02-29"],
      ["2028-03-05T12:00:00.000Z", "2027-12-19", "2028-03-05", "2028-03-05"],
    ]) {
      profile.clock = Date.parse(now);
      const list = days(today, [1]);
      const answers = [ok(profileData({ list })), ok(externalData({ open: [], weeks: { w10: [] } }))];
      assert.equal((await profile.sync(answers, { force: true })).status, "updated", now);
      const { weeks } = profile.snapshot().shipping;
      assert.deepEqual([weeks.length, weeks[0].startDate, weeks[11].startDate], [12, first, last], now);
      assert.ok(weeks.every(({ startDate }) => new Date(startDate).getUTCDay() === 0), now);
      const args = profile.calls.at(-1);
      assert.ok(args.includes(`w11=is:pr is:merged is:public author:example merged:${last}..${today} sort:updated-desc`), now);
      profile.clock += PROFILE_POLL_SEC * 1000;
    }
  }));

test("merges and open pull requests land in the right week, also on its first and last second", () => {
  const shipping = shippingOf({
    open: [
      pr("octo/a", "2026-10-10T23:59:59Z"),
      pr("octo/a", "2020-02-29T00:00:00Z"),
      pr("octo/a", "2026-10-11T00:00:00Z"),
      pr("octo/a", "2026-12-26T23:59:59Z"),
      // Opened later on the same day, while the run was still busy.
      pr("octo/a", "2026-12-30T23:59:59Z"),
    ],
    weeks: { w0: [pr("octo/b", "2026-10-11T00:00:00Z"), pr("octo/b", "2026-10-17T23:59:59Z")], w10: [] },
  });
  assert.deepEqual([shipping.openSampled, shipping.openBefore], [5, 2]);
  assert.deepEqual(shipping.weeks.map((week) => week.stillOpen), [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  assert.deepEqual(shipping.weeks[0], { startDate: SUNDAYS[0], merged: 2, sampled: 2, repos: 1, stillOpen: 1 });
  assert.equal(shipping.repoCount, 2);
});

test("an open pull request from a later day than the snapshot is refused", () => {
  const good = pr("octo/a", noon("2026-12-28"));
  assert.ok(shippingOf({ open: [good] }));
  // Tomorrow is still in the last week, and 3 January is already in the week after it.
  for (const time of ["2026-12-31T00:00:00Z", noon("2027-01-03")]) {
    const late = pr("octo/a", time);
    assert.equal(shippingOf({ open: [good, late] }), null, time);
    assert.equal(shippingOf({ open: [good, late], weeks: { w11: [{ ...late, mergedAt: noon("2026-12-28") }] } }), null, `${time}, merged too`);
  }
});

test("busy searches keep GitHub's count next to what was sampled", () => {
  const many = (count, repos, date) => Array.from({ length: count }, (_, n) => pr(`octo/r${n % repos}`, noon(date)));
  const shipping = shippingOf({
    open: many(100, 7, "2026-12-01"),
    openCount: 340,
    merged: 1200,
    weeks: { w9: found(many(100, 23, "2026-12-15"), 118), w10: [] },
  });
  assert.deepEqual(shipping.weeks[9], { startDate: SUNDAYS[9], merged: 118, sampled: 100, repos: 23, stillOpen: 0 });
  assert.deepEqual([shipping.openTotal, shipping.openPublic, shipping.openSampled, shipping.mergedPublic], [45, 340, 100, 1200]);
  assert.deepEqual([shipping.repoCount, shipping.repos.length], [23, 10]);
  assert.equal(shippingOf({ weeks: { w9: found(many(101, 5, "2026-12-15"), 118) } }), null, "more than one page was not asked for");
});

test("a long history with a quiet quarter keeps both numbers apart", () => {
  const profile = profileData({ merged: 1264 });
  const { stats, shipping } = buildGithubProfile({ nowMs: START, profile, external: externalData({ merged: 1200 }) });
  assert.deepEqual([stats.mergedPrsTotal, shipping.mergedPublic], [1264, 1200]);
  assert.equal(shipping.weeks.reduce((sum, week) => sum + week.merged, 0), 2);
});

test("repositories rank by activity, merges, newest merge and then name", () => {
  const time = "2026-12-21T12:00:00Z";
  const shipping = shippingOf({
    open: [pr("octo/open", time), pr("octo/open", time), pr("octo/mixed", time)],
    weeks: {
      w9: [pr("octo/older", "2026-12-14T12:00:00Z")],
      w10: [pr("octo/B", time), pr("octo/a", time), pr("octo/mixed", time), pr("octo/newer", "2026-12-22T12:00:00Z")],
    },
  });
  const names = ["octo/mixed", "octo/open", "octo/newer", "octo/a", "octo/B", "octo/older"];
  assert.deepEqual(shipping.repos.map((row) => row.repo), names);
  assert.equal(shipping.repos[1].lastMergedAt, null);
});

test("a pull request merged a moment ago is not counted as open too", () => {
  const moved = pr("octo/tools", noon("2026-12-28"));
  const shipping = shippingOf({ open: [moved], weeks: { w11: [moved], w10: [] } });
  assert.deepEqual([shipping.openPublic, shipping.openSampled, shipping.weeks[11].stillOpen], [1, 0, 0]);
  assert.deepEqual([shipping.repos.length, shipping.repos[0].openPrs, shipping.repos[0].mergedPrs], [1, 0, 1]);
});

test("a pull request that is open in one repository and merged in another is refused", () => {
  const time = noon("2026-12-28");
  const open = pr("octo/a", time);
  // The second open one keeps octo/a in use, so only the shared ID is wrong.
  const other = pr("octo/a", time);
  const merged = (repo) => ({ w11: [{ ...pr(repo, time), id: open.id }] });
  assert.ok(shippingOf({ open: [open, other], weeks: merged("octo/a") }));
  assert.equal(shippingOf({ open: [open, other], weeks: merged("octo/b") }), null);
});

test("nothing unverified is stored, and the last good profile stays", MAC_ONLY, async () => {
  const time = noon("2026-12-21");
  const node = (repo, change) => pr(repo, time, change);
  const twice = node("octo/tools");
  const bad = [
    ["private", [node("secret/repo", { isPrivate: true, visibility: "PRIVATE" })]],
    ["private flag only", [node("secret/repo", { isPrivate: true })]],
    ["internal", [node("secret/repo", { visibility: "INTERNAL" })]],
    ["missing visibility", [node("secret/repo", { visibility: undefined })]],
    ["missing private flag", [node("secret/repo", { isPrivate: undefined })]],
    ["missing repository", [{ ...node("secret/repo"), repository: null }]],
    ["missing repository ID", [node("secret/repo", { id: "" })]],
    ["missing pull request ID", [{ ...node("secret/repo"), id: undefined }]],
    ...["secret", "secret/", "/secret", "secret/a/b", "-secret/a", "secret--x/a", "secret_x/a", "secret/.", "secret/..", "secret/..."].map(
      (name) => [`name ${name}`, [node(name)]],
    ),
    ...["secret/a b", "secret/a%2Fb", "secret/\u212a", "secret/a?q", "secret/a\n", `secret/${"a".repeat(101)}`].map(
      (name) => [`name ${JSON.stringify(name)}`, [node(name)]],
    ),
    ["missing name", [node("secret/repo", { nameWithOwner: undefined })]],
    ["the same pull request twice", [twice, twice]],
    ["one ID with two names", [node("secret/a", { id: "R_1" }), node("secret/b", { id: "R_1" })]],
    ["one name with two IDs", [node("secret/a", { id: "R_1" }), node("secret/A", { id: "R_2" })]],
  ];
  for (const [name, nodes] of bad) {
    // A good neighbour on purpose: one bad result is enough to refuse all.
    const mixed = [node("octo/other"), ...nodes];
    for (const [where, options] of [["open", { open: mixed }], ["week", { weeks: { w10: mixed } }]]) {
      assert.equal(shippingOf(options), null, `${name}, ${where}`);
    }
  }
  assert.equal(shippingOf({ open: [node("secret/a", { id: "R_1" })], weeks: { w10: [node("secret/b", { id: "R_1" })] } }), null);
  const early = pr("octo/tools", noon("2026-12-14"));
  assert.equal(shippingOf({ weeks: { w9: [early], w10: [{ ...early, mergedAt: time }] } }), null, "one merge in two weeks");
  assert.ok(shippingOf({ open: [node(`${"a".repeat(39)}/${"b".repeat(100)}`), node("octo/.github"), node("octo/_-.x")] }));

  await withProfile(async (profile) => {
    await profile.sync(good());
    const before = profile.snapshot();
    const answers = [ok(profileData()), ok(externalData({ open: bad[0][1] }))];
    assert.equal((await profile.sync(answers, { force: true })).reason, "Invalid GitHub response");
    assert.deepEqual(profile.snapshot(), { ...before, staleReason: "Invalid GitHub response" });
    assert.doesNotMatch(profile.persisted(), /secret|PR_|R_|@/);
  });
});

test("the largest possible profile fits, fresh and stale", MAC_ONLY, () =>
  withProfile(async (profile) => {
    const login = "a".repeat(39);
    const list = days("2026-12-30", Array(364).fill(Math.floor(Number.MAX_SAFE_INTEGER / 364)));
    // Every one of ten repositories has the longest name and ten merges in every week.
    const names = Array.from({ length: 10 }, (_, n) => `${"b".repeat(39)}/${n}${"c".repeat(99)}`);
    const hundred = (sunday) => names.flatMap((name) => Array.from({ length: 10 }, () => pr(name, `${sunday}T12:00:00Z`)));
    const huge = Number.MAX_SAFE_INTEGER;
    const profileAnswer = profileData({ login, list, merged: huge });
    profileAnswer.viewer.open.totalCount = huge;
    const external = externalData({
      ...{ login, issueCount: huge, merged: huge, open: hundred(SUNDAYS[0]), openCount: huge },
      weeks: Object.fromEntries(SUNDAYS.map((sunday, n) => [`w${n}`, found(hundred(sunday), huge)])),
    });
    assert.equal((await profile.sync([ok(profileAnswer), ok(external)])).status, "updated");
    const fresh = statSync(profile.snapshotPath).size;
    await profile.sync([http(429)], { force: true });
    const stale = statSync(profile.snapshotPath).size;
    assert.equal(profile.snapshot().staleReason, "GitHub rate limit reached");
    assert.ok(fresh < stale && stale < MAX_PROFILE_BYTES, `${fresh} and ${stale} bytes`);

    // The limit counts exactly the bytes that reach the disk.
    profile.clock = profile.state().nextAllowedAt;
    assert.equal((await profile.sync([ok(profileAnswer), ok(external)], { maxBytes: fresh })).status, "updated");
    assert.equal((await profile.sync([ok(profileAnswer), ok(external)], { force: true, maxBytes: fresh - 1 })).status, "failed");
  }));

test("a damaged or padded snapshot is not carried over a failure", MAC_ONLY, () =>
  withProfile(async (profile) => {
    await profile.sync(good());
    const stored = profile.snapshot();
    for (const damaged of [
      { ...stored, repos: ["secret/repo"] },
      { ...stored, version: 1 },
      { ...stored, version: 3 },
      ...damagedShipping(stored.shipping).map((shipping) => ({ ...stored, shipping })),
      { ...stored, stats: { ...stored.stats, bestStreak: 300 } },
      { ...stored, profileUrl: "https://evil.example/example" },
    ]) {
      writeFileSync(profile.snapshotPath, JSON.stringify(damaged));
      assert.equal((await profile.sync([http(502)], { force: true })).stats, null);
      profile.clock = profile.state().nextAllowedAt;
    }
  }));

test("a stored snapshot over 32 KiB is neither shown nor carried over a failure", MAC_ONLY, () =>
  withProfile(async (profile) => {
    await profile.sync(good());
    const text = readFileSync(profile.snapshotPath, "utf8");
    // Spaces keep the JSON valid, so only the size can be wrong.
    const padTo = (bytes) => writeFileSync(profile.snapshotPath, text + " ".repeat(bytes - Buffer.byteLength(text)));

    padTo(MAX_PROFILE_BYTES);
    assert.equal((await profile.sync()).stats.mergedPrsTotal, 250);
    assert.equal((await profile.sync([http(502)], { force: true })).stats.mergedPrsTotal, 250);
    assert.equal(profile.snapshot().staleReason, "GitHub unavailable");

    padTo(MAX_PROFILE_BYTES + 1);
    assert.equal((await profile.sync()).stats, null);
    profile.clock = profile.state().nextAllowedAt;
    assert.deepEqual(await profile.sync([http(502)]), { status: "failed", reason: "GitHub unavailable", stats: null });
    assert.equal(profile.snapshot().staleReason, null, "it is not written again either");
  }));

test("the CLI runs gh for real, keeps every trial file in the trial folder and prints only counts", MAC_ONLY, () =>
  withProfile(({ root }) => {
    const home = join(root, "home");
    const trial = join(root, "trial");
    const bin = join(home, ".local/bin");
    const ghPaths = { GH_CONFIG_DIR: join(home, "gh"), XDG_CONFIG_HOME: join(home, "xdg") };
    mkdirSync(bin, { recursive: true });
    mkdirSync(trial);
    // This run has the real clock, so a merge on a fixed date would leave its week one day.
    const external = JSON.stringify({ data: externalData({ open: [], weeks: { w10: [] } }) });
    // A stand-in gh, first on the collector's own PATH. It fits its calendar to the dates it is asked for.
    const gh = `#!${process.execPath}
const args = process.argv.slice(2);
const value = (name) => args.find((arg) => arg.startsWith(name + "="))?.slice(name.length + 1);
if (process.env.GH_TOKEN) process.exit(9);
// The sign-in can be in another folder, so gh must be told about it.
if (process.env.GH_CONFIG_DIR !== ${JSON.stringify(ghPaths.GH_CONFIG_DIR)}) process.exit(8);
if (process.env.XDG_CONFIG_HOME !== ${JSON.stringify(ghPaths.XDG_CONFIG_HOME)}) process.exit(8);
if (require("node:fs").existsSync(${JSON.stringify(join(home, "fail"))})) {
  console.error("secret");
  process.exit(4);
}
let body = ${JSON.stringify(external)};
if (value("from")) {
  const data = ${JSON.stringify(profileData())};
  const days = Array.from({ length: 364 }, (_, n) => ({
    date: new Date(Date.parse(value("from")) + n * 86400000).toISOString().slice(0, 10),
    contributionCount: n === 363 ? 9 : 0,
  }));
  data.viewer.contributionsCollection.contributionCalendar.weeks = [{ contributionDays: days }];
  body = JSON.stringify({ data });
}
process.stdout.write("HTTP/2.0 200 OK\\r\\nX-RateLimit-Remaining: 4900\\r\\n\\r\\n" + body);
`;
    writeFileSync(join(bin, "gh"), gh, { mode: 0o755 });
    const cli = (options) =>
      spawnSync(
        process.execPath,
        ["--input-type=module", "-e", `import(${JSON.stringify(MODULE)}).then((m) => m.githubProfileCli(${JSON.stringify(options)}))`],
        { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir(), GH_TOKEN: "secret", T3_COMB_HOME: trial, ...ghPaths } },
      );

    const updated = cli({});
    assert.equal(updated.stderr, "");
    assert.equal(updated.stdout, "GitHub profile updated: 9 contributions, 250 merged PRs, 1 day streak\n");
    assert.deepEqual(readdirSync(trial).sort(), ["github-profile-state.json", "github-profile.json", "github-profile.lock"]);
    assert.match(cli({}).stdout, /^GitHub profile skipped \(next check in \d+ s\): 9 contributions/);

    writeFileSync(join(home, "fail"), "");
    const failed = cli({ force: true });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /^GitHub profile failed \(GitHub sign-in required\): 9 contributions[^\n]*\n$/);

    // A local error names a path, so only fixed wording may reach the log.
    rmSync(join(trial, "github-profile.lock"));
    mkdirSync(join(trial, "github-profile.lock"));
    const broken = cli({ force: true });
    assert.equal(broken.status, 1);
    assert.equal(broken.stderr, "GitHub profile failed (local files could not be updated): no profile yet\n");
    assert.deepEqual(readdirSync(home).sort(), [".local", "fail"], "nothing else is written under HOME");
  }));

/** The plist as a fresh process renders it, with its own home and a node that launchd can use. */
function renderedPlist(env = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "t3-comb-home-")));
  try {
    const bin = join(home, ".local/share/fnm/aliases/default/bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "node"), "#!/bin/sh\necho v24.1.0\n", { mode: 0o755 });
    const script = `import(${JSON.stringify(AGENT_MODULE)}).then((m) => process.stdout.write(m.profileAgentPlist()))`;
    const { GH_CONFIG_DIR, XDG_CONFIG_HOME, T3_COMB_AGENT_LABEL, ...inherited } = process.env;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: home,
      env: { ...inherited, HOME: home, T3_COMB_HOME: join(home, "trial"), ...env },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    if (process.platform === "darwin") {
      assert.equal(spawnSync("/usr/bin/plutil", ["-lint", "-"], { input: run.stdout }).status, 0);
    }
    return { home, node: join(bin, "node"), plist: run.stdout };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("a full answer fits through the real gh process, and one over the limit is refused", MAC_ONLY, () =>
  withProfile(({ root }) => {
    const home = join(root, "home");
    const trial = join(root, "trial");
    const bin = join(home, ".local/bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(trial);
    const [first, second] = [join(root, "first.http"), join(root, "second.http")];
    // First on the collector's own PATH. It sends the file for the request, whatever its size.
    const gh = `#!/bin/sh
case "$*" in *from=*) exec /bin/cat '${first}' ;; *) exec /bin/cat '${second}' ;; esac
`;
    writeFileSync(join(bin, "gh"), gh, { mode: 0o755 });
    // In its own process, because the home folder and PATH are read on import. No `exec`, so runGh itself is used.
    const collect = (nowMs) => {
      const script = `import(${JSON.stringify(MODULE)})
        .then((m) => m.syncGithubProfile({ force: true, now: () => ${nowMs} }))
        .then((result) => console.log(JSON.stringify(result)))`;
      const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmpdir(), T3_COMB_HOME: trial };
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env });
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(run.stdout);
    };

    // All 14 full pages, so 1,400 results, with only the requested fields, the longest names and long IDs.
    const names = Array.from({ length: 100 }, (_, n) => `${"b".repeat(39)}/${String(n).padStart(3, "0")}${"c".repeat(97)}`);
    const page = (timeField, date) => {
      const nodes = names.map((name) => {
        const { id, repository } = pr(name, noon(date));
        return { id: id.padEnd(40, "x"), [timeField]: noon(date), repository };
      });
      return found(nodes, 1000);
    };
    const external = externalData({ weeks: Object.fromEntries(SUNDAYS.map((sunday, n) => [`w${n}`, page("mergedAt", sunday)])) });
    external.open = page("createdAt", "2026-12-01");
    external.external.nodes = page("mergedAt", "2026-12-01").nodes;
    const pages = [external.external, external.open, ...WEEKS.map((week) => external[week])];
    assert.equal(pages.reduce((sum, { nodes }) => sum + nodes.length, 0), 1400);
    const answer = ok(external).stdout;
    const size = Buffer.byteLength(answer);
    assert.ok(size > 600 * 1024 && size < 660 * 1024, `${size} bytes`);
    writeFileSync(first, ok(profileData()).stdout);
    writeFileSync(second, answer);
    const updated = collect(START);
    assert.deepEqual([updated.status, updated.reason], ["updated", null]);

    const snapshotPath = join(trial, "github-profile.json");
    const before = JSON.parse(readFileSync(snapshotPath, "utf8"));
    assert.ok(before.shipping.weeks.every((week) => week.sampled === 100));

    // Spaces keep the JSON valid, so only the size can be wrong.
    writeFileSync(second, answer + " ".repeat(Math.ceil(1.1 * 1024 * 1024) - size));
    const refused = collect(START + PROFILE_POLL_SEC * 1000);
    assert.deepEqual([refused.status, refused.reason], ["failed", "Invalid GitHub response"]);
    assert.deepEqual(JSON.parse(readFileSync(snapshotPath, "utf8")), { ...before, staleReason: "Invalid GitHub response" });
    assert.deepEqual(readdirSync(trial).sort(), ["github-profile-state.json", "github-profile.json", "github-profile.lock"]);
  }));

test("a failed snapshot write still saves GitHub's wait and preserves the prior success time", MAC_ONLY, () =>
  withProfile(async (profile) => {
    await profile.sync(good());
    const previousSuccess = profile.state().lastSuccessAt;
    profile.clock += PROFILE_POLL_SEC * 1000;
    const resetAt = profile.clock + 2_400_000;
    rmSync(profile.snapshotPath);
    mkdirSync(profile.snapshotPath);

    await assert.rejects(() =>
      profile.sync([ok(profileData()), ok({ ...externalData(), rateLimit: { remaining: 0, resetAt: iso(resetAt) } })]),
    );
    const saved = profile.state();
    assert.equal(saved.blockedUntil, resetAt);
    assert.equal(saved.nextAllowedAt, resetAt);
    assert.equal(saved.lastSuccessAt, previousSuccess);
    assert.equal(saved.lastError, "The profile file could not be written");

    const forced = await profile.sync([], { force: true });
    assert.equal(forced.status, "skipped");
    assert.equal(forced.waitSec, 2400);
  }));

test("the profile agent is its own launchd job that runs every 15 minutes and logs only failures", () => {
  const { home, node, plist } = renderedPlist();
  for (const part of [
    "<key>Label</key><string>local.t3-comb.github-profile</string>",
    `<array><string>${node}</string>`,
    "bin/comb</string><string>github-profile</string></array>",
    `<key>StartInterval</key><integer>${PROFILE_POLL_SEC}</integer>`,
    "<key>StandardOutPath</key><string>/dev/null</string>",
    `<key>StandardErrorPath</key><string>${join(home, "trial/logs/github-profile.log")}</string>`,
  ]) {
    assert.ok(plist.includes(part), part);
  }
  assert.equal(PROFILE_POLL_SEC, 900);
  assert.match(plist, /<key>PATH<\/key><string>[^<]*\/opt\/homebrew\/bin:\/usr\/local\/bin/);
  assert.doesNotMatch(plist, /WatchPaths|GH_CONFIG_DIR|XDG_CONFIG_HOME/);
});

test("the profile agent gets the folders of a gh with its own config, and never a token", () => {
  const env = { GH_CONFIG_DIR: "gh & config", XDG_CONFIG_HOME: "xdg", GH_TOKEN: "synthetic-token", GITHUB_TOKEN: "synthetic-token" };
  const { home, plist } = renderedPlist(env);
  assert.ok(plist.includes(`<key>GH_CONFIG_DIR</key><string>${join(home, "gh &amp; config")}</string>`));
  assert.ok(plist.includes(`<key>XDG_CONFIG_HOME</key><string>${join(home, "xdg")}</string>`));
  assert.doesNotMatch(plist, /TOKEN|synthetic-token/);
});

test("the update agent cannot take the label of the profile agent", () => {
  // Only imports the config: with a broken guard, running a command here could change a real agent.
  for (const label of ["local.t3-comb.github-profile", "Local.T3-Comb.GitHub-Profile"]) {
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(CONFIG_MODULE)})`], {
      env: { ...process.env, T3_COMB_AGENT_LABEL: label },
      encoding: "utf8",
    });
    assert.equal(run.status, 1, label);
    assert.match(run.stderr, /T3_COMB_AGENT_LABEL cannot be local\.t3-comb\.github-profile/);
  }
});

test("the CLI refuses the profile agent in a trial and keeps its strict arguments", MAC_ONLY, () =>
  withProfile(({ root }) => {
    const trial = join(root, "trial");
    const comb = (...args) =>
      spawnSync(process.execPath, [COMB, ...args], {
        encoding: "utf8",
        env: { ...process.env, HOME: root, T3_COMB_HOME: trial },
      });
    const help = comb("--help").stdout;
    assert.match(help, /^  github-profile .*\[--force\]$/m);
    for (const command of ["install-profile-agent", "uninstall-profile-agent"]) {
      const run = comb(command);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /Cannot modify the launchd agent while T3_COMB_HOME is set/);
      assert.ok(help.includes(`  ${command}`));
      assert.equal(comb(command, "--force").status, 2);
    }
    assert.ok(!existsSync(join(root, "Library")));
    assert.equal(comb("github-profile", "extra").status, 2);
    assert.equal(comb("github-profile", "--write").status, 2);

    // Only the ordinary wait is skipped by --force, so the second number proves the flag arrives. GitHub is not asked.
    mkdirSync(trial);
    const now = Date.now();
    const state = { nextAllowedAt: now + 7_200_000, blockedUntil: now + 3_600_000 };
    writeFileSync(join(trial, "github-profile-state.json"), JSON.stringify(state));
    for (const [args, least, most] of [[[], 3601, 7200], [["--force"], 1, 3600]]) {
      const skipped = comb("github-profile", ...args);
      assert.equal(skipped.status, 0, skipped.stderr);
      const waitSec = Number(/^GitHub profile skipped \(next check in (\d+) s\): no profile yet\n$/.exec(skipped.stdout)?.[1]);
      assert.ok(waitSec >= least && waitSec <= most, skipped.stdout);
    }
  }));

test("git ignores every profile file", () => {
  const git = (...args) => spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" });
  // Without the user's own ignore file, so only this repo's rules count. A trial folder can be inside the repo.
  for (const path of [
    ...["agent/github-profile.json", "agent/github-profile.json.123.tmp"],
    ...["github-profile.json", "github-profile-state.json", "github-profile-state.json.123.tmp", "github-profile.lock"].map(
      (name) => `.trial/${name}`,
    ),
  ]) {
    assert.equal(git("-c", "core.excludesFile=/dev/null", "check-ignore", "-q", path).status, 0, path);
  }
  assert.equal(git("ls-files", "agent/github-profile.json").stdout, "");
});

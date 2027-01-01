import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { durableNode } from "../lib/agent.mjs";
import { writeFile } from "../lib/files.mjs";
import {
  buildSafeNotificationUrl,
  fitSnapshot,
  hasNextPage,
  headerWaitSec,
  MAX_SNAPSHOT_BYTES,
  normalizeNotification,
  parseGhHttpResponse,
  summarizeInbox,
  syncGithubInbox,
} from "../lib/github-inbox.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMB = join(REPO, "bin/comb");
/** The inbox takes its turn with lockf, which only macOS has. Comb itself runs only there. */
const MAC_ONLY = { skip: process.platform !== "darwin" && "needs /usr/bin/lockf" };
const START = Date.parse("2026-12-30T10:00:00Z");
const MODIFIED = "Wed, 30 Dec 2026 09:59:00 GMT";
const ETAG = 'W/"abc123"';
const NEXT_LINK = '<https://api.github.com/notifications?page=2>; rel="next", <https://api.github.com/notifications?page=9>; rel="last"';

const notification = (n, extra = {}) => ({
  id: String(n),
  unread: true,
  reason: "review_requested",
  updated_at: "2026-12-30T09:00:00Z",
  subject: { title: `Private title ${n}`, url: `https://api.github.com/repos/o/r/pulls/${n}`, type: "PullRequest" },
  repository: { full_name: "o/r", private: true, owner: { login: "o" } },
  ...extra,
});

function http(status, headers = {}, body = "") {
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
  const stdout = `HTTP/2.0 ${status} Text\r\n${lines.join("")}\r\n${typeof body === "string" ? body : JSON.stringify(body)}`;
  // Like gh, which exits 1 for everything outside 2xx, a 304 included.
  return { status: status < 300 ? 0 : 1, stdout, stderr: "gh: secret detail" };
}

const ok = (list, headers = {}) => http(200, { Etag: ETAG, "Last-Modified": MODIFIED, "X-Poll-Interval": "60", ...headers }, list);

/** A collector on temporary files, with its own clock and scripted answers. */
async function withInbox(run) {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-inbox-"));
  const statePath = join(root, "data/github-inbox-state.json");
  const snapshotPath = join(root, "agent/github-inbox.json");
  const inbox = {
    root,
    statePath,
    snapshotPath,
    clock: START,
    calls: [],
    sleeps: [],
    state: () => JSON.parse(readFileSync(statePath, "utf8")),
    snapshot: () => JSON.parse(readFileSync(snapshotPath, "utf8")),
    poll: (answer, options = {}) =>
      syncGithubInbox({
        statePath,
        snapshotPath,
        now: () => inbox.clock,
        sleep: async (ms) => {
          inbox.sleeps.push(ms);
          inbox.clock += ms;
        },
        exec: (args) => {
          inbox.calls.push(args);
          assert.ok(answer, "GitHub must not be asked");
          return answer;
        },
        ...options,
      }),
  };
  try {
    await run(inbox);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a gh answer is split into status, headers and body for both HTTP versions and line endings", () => {
  for (const [version, eol] of [["HTTP/1.1", "\r\n"], ["HTTP/2.0", "\r\n"], ["HTTP/2", "\n"]]) {
    const text = [`${version} 200 OK`, `Last-Modified: ${MODIFIED}`, "X-POLL-INTERVAL: 90", "", '[{"a":"x: y\\n"}]'].join(eol);
    assert.deepEqual(parseGhHttpResponse(text), {
      status: 200,
      headers: { "last-modified": MODIFIED, "x-poll-interval": "90" },
      body: '[{"a":"x: y\\n"}]',
    });
  }
  assert.deepEqual(parseGhHttpResponse("HTTP/2.0 304 Not Modified\r\nX-Poll-Interval: 60\r\n\r\n"), {
    status: 304,
    headers: { "x-poll-interval": "60" },
    body: "",
  });
  assert.deepEqual(parseGhHttpResponse("HTTP/2 200\n\n[]"), { status: 200, headers: {}, body: "[]" });
  const twoLinks = NEXT_LINK.split(", ").map((link) => `Link: ${link}\r\n`).join("");
  const repeated = parseGhHttpResponse(`HTTP/2.0 200 OK\r\n${twoLinks}\r\n[]`);
  assert.equal(repeated.headers.link, NEXT_LINK, "a repeated header is joined, not replaced");
  assert.equal(hasNextPage(repeated.headers.link), true);
  for (const text of ["", undefined, "error connecting to api.github.com", "HTTP/2.0 abc"]) {
    assert.equal(parseGhHttpResponse(text), null);
  }
});

test("only a rel=next link means there is more, and waits come from either header", () => {
  assert.equal(hasNextPage(NEXT_LINK), true);
  assert.equal(hasNextPage('<https://api.github.com/x?a=1,2>; rel="prev", <https://api.github.com/next>; rel="last"'), false);
  assert.equal(hasNextPage(undefined), false);

  assert.equal(headerWaitSec({ "retry-after": "120" }, START), 120);
  assert.equal(headerWaitSec({ "retry-after": new Date(START + 90_000).toUTCString() }, START), 90);
  const reset = String(START / 1000 + 600);
  assert.equal(headerWaitSec({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }, START), 600);
  assert.equal(headerWaitSec({ "x-ratelimit-remaining": "5", "x-ratelimit-reset": reset }, START), null);
  assert.equal(headerWaitSec({ "retry-after": "junk" }, START), null);
  assert.equal(headerWaitSec({ "retry-after": "999999999" }, START), 86_400);
});

test("subject URLs map to github.com pages and anything else opens the notification list", () => {
  const api = "https://api.github.com/repos/o/r.js";
  const sha = "a".repeat(40);
  for (const [path, page, kind, number] of [
    ["pulls/482", "pull/482", "PullRequest", 482],
    ["issues/7", "issues/7", "Issue", 7],
    ["discussions/9", "discussions/9", "Discussion", 9],
    [`commits/${sha}`, `commit/${sha}`, "Commit", null],
    ["releases/123", "releases", "Release", null],
  ]) {
    assert.deepEqual(buildSafeNotificationUrl(`${api}/${path}`, "o/r.js"), {
      htmlUrl: `https://github.com/o/r.js/${page}`,
      kind,
      number,
    });
  }

  const fallback = { htmlUrl: "https://github.com/notifications", kind: "Other", number: null };
  for (const url of [
    ...[null, undefined, 5, "", "javascript:alert(1)", "/repos/o/r.js/pulls/1"],
    ...["https://evil.example/repos/o/r.js/pulls/1", "https://api.github.com.evil.example/repos/o/r.js/pulls/1"],
    ...["http://api.github.com/repos/o/r.js/pulls/1", "https://api.github.com:8443/repos/o/r.js/pulls/1"],
    ...["https://user:pw@api.github.com/repos/o/r.js/pulls/1", "https://api.github.com@evil.example/repos/o/r.js/pulls/1"],
    ...[`${api}/pulls/1/../../../x`, `${api}/pulls/1?x=1`, `${api}/pulls/1#x`, `${api}/pulls/0`, `${api}/pulls/abc`],
    ...[`${api}/commits/not-a-sha`, `${api}/check-suites/1`, "https://api.github.com/repos/other/repo/pulls/1"],
  ]) {
    assert.deepEqual(buildSafeNotificationUrl(url, "o/r.js"), fallback, String(url));
  }
  for (const repo of ["../..", "o/..", "./r", "o", "o/r/x", "o/r?x", "o/r\n", "", null]) {
    assert.deepEqual(buildSafeNotificationUrl(`https://api.github.com/repos/${repo}/pulls/1`, repo), fallback, String(repo));
  }
});

test("entries keep only the listed fields, with bounded titles and known reasons", () => {
  assert.deepEqual(normalizeNotification({ ...notification(1), token: "x", url: "https://api.github.com/x" }), {
    id: "1",
    repo: "o/r",
    kind: "PullRequest",
    number: 1,
    title: "Private title 1",
    reason: "review_requested",
    unread: true,
    updatedAt: "2026-12-30T09:00:00.000Z",
    htmlUrl: "https://github.com/o/r/pull/1",
  });

  const titled = (title) => normalizeNotification(notification(1, { subject: { title, url: null, type: "Discussion" } }));
  assert.equal(titled("x".repeat(180)).title, "x".repeat(180));
  assert.equal(titled("x".repeat(500)).title.length, 180);
  const emoji = titled(`${"x".repeat(178)}${"😀".repeat(20)}`).title;
  assert.ok(emoji.length <= 180 && emoji.isWellFormed());
  assert.equal(titled("a\u0000\n\u202eb").title, "a b");

  assert.equal(titled("x").kind, "Discussion", "the type is used when GitHub sends no subject URL");
  assert.equal(titled("x").htmlUrl, "https://github.com/notifications");
  assert.equal(normalizeNotification(notification(1, { reason: "team_mention" })).reason, "team_mention");
  assert.equal(normalizeNotification(notification(1, { reason: "brand_new" })).reason, "other");
  for (const bad of [null, "x", {}, notification(1, { repository: null }), notification(1, { updated_at: "never" })]) {
    assert.equal(normalizeNotification(bad), null);
  }
});

test("a 200 is stored, and the next poll is conditional and leaves the entries alone on a 304", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    const first = await inbox.poll(ok([notification(1), notification(2, { unread: false })], { "X-Poll-Interval": "90", Link: NEXT_LINK }));
    assert.deepEqual(first, { status: "updated", reason: null, count: 2, unread: 1, hasMore: true });
    assert.deepEqual(inbox.calls[0], [
      ...["api", "--hostname", "github.com", "-i"],
      "/notifications?all=false&is_done=false&per_page=30",
    ]);
    const stored = inbox.snapshot();
    assert.deepEqual(Object.keys(stored), ["version", "checkedAt", "pollIntervalSec", "hasMore", "staleReason", "items"]);
    assert.equal(stored.pollIntervalSec, 90);
    assert.equal(inbox.state().nextAllowedAt, START + 90_000);
    assert.equal(inbox.state().lastModified, MODIFIED);

    // Too early: GitHub is not asked, unless forced.
    inbox.clock += 60_000;
    const skipped = await inbox.poll(null);
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.waitSec, 30);
    assert.equal(inbox.calls.length, 1);

    inbox.clock += 30_000;
    assert.equal((await inbox.poll(http(304, { "X-Poll-Interval": "60" }))).status, "not-modified");
    assert.deepEqual(inbox.calls[1].slice(5), ["-H", `If-None-Match: ${ETAG}`, "-H", `If-Modified-Since: ${MODIFIED}`]);
    assert.deepEqual(inbox.snapshot(), { ...stored, checkedAt: new Date(inbox.clock).toISOString(), pollIntervalSec: 60 });
    assert.deepEqual([inbox.state().etag, inbox.state().lastModified], [ETAG, MODIFIED]);

    const forced = await inbox.poll(ok([notification(1), notification(2, { unread: false })]), { force: true });
    assert.equal(forced.status, "unchanged");
    assert.deepEqual(inbox.snapshot().items, stored.items);
    assert.equal(inbox.snapshot().hasMore, false);
  }));

test("the poll is not conditional when the stored entries are missing or changed", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    await inbox.poll(ok([notification(1)]));
    for (const damage of [
      () => rmSync(inbox.snapshotPath),
      () => writeFileSync(inbox.snapshotPath, "{ half"),
      () => writeFileSync(inbox.snapshotPath, JSON.stringify({ ...inbox.snapshot(), items: [] })),
    ]) {
      damage();
      assert.equal((await inbox.poll(ok([notification(1)]), { force: true })).count, 1);
      assert.ok(!inbox.calls.at(-1).includes("-H"));
      assert.equal(inbox.snapshot().items.length, 1);
    }
  }));

test("a run that starts just early waits for its turn, and a clock moved back does not block", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    await inbox.poll(ok([]));
    inbox.clock += 59_800;
    assert.equal((await inbox.poll(ok([]), { maxWaitMs: 5_000 })).status, "unchanged");
    assert.deepEqual(inbox.sleeps, [200]);
    inbox.clock -= 3 * 86_400_000;
    assert.equal((await inbox.poll(ok([]))).status, "unchanged");
  }));

test("every failure keeps the last good entries, backs off and records no private text", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    await inbox.poll(ok([notification(1)]));
    const good = inbox.snapshot();
    const leaky = '[{"title":"Private title 1", ghp_secret';
    const cases = [
      [http(401, {}, { message: "Private title 1" }), /HTTP 401/],
      [http(403), /refused access/],
      [http(502, {}, "<html>Private title 1"), /server error \(HTTP 502\)/],
      [http(200, { "Last-Modified": "new" }, leaky), /could not be read/],
      [http(200, {}, { message: "not a list" }), /could not be read/],
      [http(200, {}, [{ id: "1" }]), /could not be read/],
      [{ status: 1, stdout: "", stderr: "Private title 1 ghp_secret" }, /could not be reached/],
      [{ status: 4, stdout: "", stderr: "gh auth login" }, /not signed in/],
      [{ status: null, stdout: "HTTP/2.0 200 OK\r\n\r\n[]", error: { code: "ETIMEDOUT" } }, /in time/],
      [{ status: null, stdout: null, error: { code: "ENOENT" } }, /not found/],
    ];
    for (const [index, [answer, reason]] of cases.entries()) {
      const result = await inbox.poll(answer, { force: true });
      assert.equal(result.status, "failed");
      assert.match(result.reason, reason);
      assert.deepEqual(inbox.snapshot(), { ...good, staleReason: result.reason });
      const state = inbox.state();
      assert.equal(state.lastError, result.reason);
      assert.equal(state.lastModified, MODIFIED);
      assert.equal(state.consecutiveFailures, index + 1);
      assert.equal(state.nextAllowedAt - inbox.clock, Math.min(60 * 2 ** index, 3600) * 1000);
      assert.doesNotMatch(JSON.stringify(state) + summarizeInbox(result), /Private|ghp_|secret/);
    }

    assert.equal((await inbox.poll(http(304), { force: true })).status, "not-modified");
    assert.equal(inbox.snapshot().staleReason, null);
    assert.equal(inbox.state().consecutiveFailures, 0);
    assert.equal(inbox.state().nextAllowedAt, inbox.clock + 60_000, "a check that worked ends the wait after the failures");

    await inbox.poll(http(304, { "X-Poll-Interval": "300" }), { force: true });
    const askedUntil = inbox.clock + 300_000;
    inbox.clock += 10_000;
    await inbox.poll(http(304, { "X-Poll-Interval": "60" }), { force: true });
    assert.equal(inbox.state().nextAllowedAt, askedUntil, "a shorter interval does not end a longer one early");
  }));

test("a first poll that fails says so without claiming a check, and the next one is not conditional", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    await inbox.poll(http(304));
    assert.equal(inbox.snapshot().checkedAt, null);
    assert.deepEqual(inbox.snapshot().items, []);
    assert.match(inbox.snapshot().staleReason, /HTTP 304/);
    assert.equal((await inbox.poll(ok([notification(1)]), { force: true })).count, 1);
    assert.ok(!inbox.calls.at(-1).includes("-H"));
  }));

test("rate limits hold back the next poll for as long as GitHub asks", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    const limited = await inbox.poll(http(429, { "Retry-After": "600" }));
    assert.match(limited.reason, /rate limit/);
    inbox.clock += 599_000;
    assert.equal((await inbox.poll(null)).status, "skipped");
    inbox.clock += 1_000;

    const reset = { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(inbox.clock / 1000 + 1800) };
    assert.match((await inbox.poll(http(403, reset))).reason, /rate limit/);
    assert.equal(inbox.state().nextAllowedAt, inbox.clock + 1_800_000);

    // The last allowed request can succeed and still use up the limit.
    await inbox.poll(ok([], reset), { force: true });
    assert.equal(inbox.state().nextAllowedAt, inbox.clock + 1_800_000);
  }));

test("an overlapping run waits for the lock and cannot shorten a wait that GitHub asked for", { ...MAC_ONLY, timeout: 20_000 }, () =>
  withInbox(async (inbox) => {
    await inbox.poll(ok([notification(1)]));
    for (const force of [false, true]) {
      inbox.clock = inbox.state().nextAllowedAt - 200;
      const calls = inbox.calls.length;
      const asleep = Promise.withResolvers();
      const wake = Promise.withResolvers();
      const first = inbox.poll(http(429, { "Retry-After": "600" }), {
        maxWaitMs: 5_000,
        sleep: async (ms) => {
          asleep.resolve();
          await wake.promise;
          inbox.clock += ms;
        },
      });
      await asleep.promise;

      // The first run holds the lock now, so a run that may not wait gives up without asking GitHub.
      const busy = await inbox.poll(null, { force: true, lockWaitSec: 0 });
      assert.deepEqual([busy.status, busy.reason, busy.count], ["skipped", "another check is still running", 1]);

      const second = inbox.poll(ok([]), { force });
      wake.resolve();
      assert.equal((await first).status, "failed");
      const limitedUntil = inbox.clock + 600_000;
      assert.deepEqual([(await second).status, (await second).waitSec], ["skipped", 600]);
      assert.equal(inbox.calls.length, calls + 1);
      assert.equal(inbox.state().nextAllowedAt, limitedUntil);

      // A forced run that only fails learns nothing new about the limit.
      await inbox.poll(http(502), { force: true });
      assert.equal(inbox.state().nextAllowedAt, limitedUntil);
      // Nor does one that works, also with a state file from before the two waits were kept apart.
      const { askedUntil, ...old } = inbox.state();
      assert.equal(askedUntil, limitedUntil);
      if (force) writeFileSync(inbox.statePath, JSON.stringify(old));
      await inbox.poll(http(304), { force: true });
      assert.equal(inbox.state().nextAllowedAt, limitedUntil);
    }
  }));

test("a full snapshot stays within 32 KiB when a failure or a longer interval is written into it", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    const size = () => statSync(inbox.snapshotPath).size;
    /** Stores 30 entries, then pads their titles until the file is exactly at the limit. */
    const fill = async () => {
      const repo = `${"o".repeat(39)}/${"r".repeat(100)}`;
      const list = Array.from({ length: 30 }, (_, n) =>
        notification(String(n + 1).padStart(64, "0"), {
          subject: { title: "x", url: `https://api.github.com/repos/${repo}/pulls/${n + 1}`, type: "PullRequest" },
          repository: { full_name: repo },
        }),
      );
      await inbox.poll(ok(list), { force: true });
      let missing = MAX_SNAPSHOT_BYTES - size();
      for (const { subject } of list) {
        const wide = Math.min(170, Math.floor(missing / 3));
        missing -= wide * 3;
        const narrow = Math.min(9, missing);
        missing -= narrow;
        subject.title += "漢".repeat(wide) + "x".repeat(narrow);
      }
      const filled = await inbox.poll(ok(list), { force: true });
      assert.deepEqual([filled.count, filled.hasMore, size()], [30, false, MAX_SNAPSHOT_BYTES]);
    };

    await fill();
    const failed = await inbox.poll(http(502), { force: true });
    assert.equal(failed.status, "failed");
    assert.ok(size() <= MAX_SNAPSHOT_BYTES, `${size()} bytes after a failure`);
    assert.deepEqual([failed.count, failed.hasMore], [29, true]);
    assert.match(inbox.snapshot().staleReason, /HTTP 502/);

    await fill();
    const unchanged = await inbox.poll(http(304, { "X-Poll-Interval": "86400" }), { force: true });
    assert.equal(unchanged.status, "not-modified");
    assert.ok(size() <= MAX_SNAPSHOT_BYTES, `${size()} bytes after a 304`);
    assert.equal(inbox.snapshot().pollIntervalSec, 86_400);
    assert.deepEqual([unchanged.count, unchanged.hasMore], [29, true]);
  }));

test("the files are private, whole and within 30 entries and 32 KiB", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    writeFile(inbox.snapshotPath, "{}");
    writeFile(inbox.statePath, "{}");
    const wide = (n) =>
      notification(n, { subject: { title: "漢".repeat(400), url: `https://api.github.com/repos/${"o".repeat(39)}/${"r".repeat(100)}/pulls/${n}` }, repository: { full_name: `${"o".repeat(39)}/${"r".repeat(100)}` } });

    const many = await inbox.poll(ok(Array.from({ length: 40 }, (_, n) => notification(n + 1))));
    assert.deepEqual([many.count, many.hasMore], [30, true]);

    const trimmed = await inbox.poll(ok(Array.from({ length: 30 }, (_, n) => wide(n + 1))), { force: true });
    assert.ok(trimmed.count > 0 && trimmed.count < 30 && trimmed.hasMore);
    assert.ok(statSync(inbox.snapshotPath).size <= MAX_SNAPSHOT_BYTES);
    assert.equal(inbox.snapshot().items[0].id, "1", "the newest entries stay");
    assert.equal(fitSnapshot({ hasMore: false, items: [] }).hasMore, false);

    for (const path of [inbox.snapshotPath, inbox.statePath]) {
      assert.equal(statSync(path).mode & 0o777, 0o600);
      assert.deepEqual(readdirSync(dirname(path)).filter((name) => name.endsWith(".tmp")), []);
    }
  }));

/** An executable that answers --version, as an fnm default alias would. */
function writeNode(path, version) {
  writeFile(path, `#!/bin/sh\necho ${version}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** Runs code against lib/ with its own home, and returns what it printed as JSON. */
function inHome(home, code, env = {}) {
  const url = (name) => JSON.stringify(new URL(`../lib/${name}.mjs`, import.meta.url).href);
  const script = code.replace(/lib\/(\S+)/g, (_, name) => url(name));
  const { GH_CONFIG_DIR, XDG_CONFIG_HOME, T3_COMB_AGENT_LABEL, ...inherited } = process.env;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: home,
    env: { ...inherited, HOME: home, T3_COMB_HOME: join(home, "trial"), ...env },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const PLISTS = `const { agentPlist, inboxAgentPlist } = await import(lib/agent );
  console.log(JSON.stringify([agentPlist(), inboxAgentPlist()]));`;

function withHome(run) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "t3-comb-home-")));
  try {
    return run(home, writeNode(join(home, ".local/share/fnm/aliases/default/bin/node"), "v24.1.0"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("a poll whose snapshot cannot be written keeps the wait and claims nothing new", MAC_ONLY, () =>
  withInbox(async (inbox) => {
    await inbox.poll(ok([notification(1)]));
    const before = inbox.state();
    const stored = inbox.snapshot();
    const folder = dirname(inbox.snapshotPath);
    const pollReadOnly = async (answer) => {
      chmodSync(folder, 0o500);
      try {
        await assert.rejects(inbox.poll(answer, { force: true }), { code: "EACCES" });
      } finally {
        chmodSync(folder, 0o700);
      }
      assert.deepEqual(inbox.snapshot(), stored);
      const { etag, lastModified, contentHash, lastSuccessAt } = inbox.state();
      assert.deepEqual(
        { etag, lastModified, contentHash, lastSuccessAt },
        { etag: before.etag, lastModified: before.lastModified, contentHash: before.contentHash, lastSuccessAt: before.lastSuccessAt },
      );
      assert.ok(!JSON.stringify(inbox.state()).includes(inbox.root), "the state holds fixed wording only");
    };

    // Past the first wait, so what is checked below can only come from the new answer.
    inbox.clock += 120_000;
    await pollReadOnly(ok([notification(2)], { Etag: "new", "Last-Modified": "new", "X-Poll-Interval": "300" }));
    assert.equal(inbox.state().nextAllowedAt, inbox.clock + 300_000);
    assert.match(inbox.state().lastError, /could not be written/);
    assert.equal((await inbox.poll(null)).status, "skipped");

    inbox.clock += 300_000;
    await pollReadOnly(http(429, { "Retry-After": "600" }));
    assert.equal(inbox.state().nextAllowedAt, inbox.clock + 600_000);
    assert.equal(inbox.state().consecutiveFailures, 1);
    assert.equal((await inbox.poll(null)).waitSec, 600);

    // A good answer that cannot be stored does not end the wait after failures.
    inbox.clock += 600_000;
    for (let n = 0; n < 4; n += 1) await pollReadOnly(http(502));
    const openUntil = inbox.state().nextAllowedAt;
    assert.ok(openUntil > inbox.clock + 60_000);
    await pollReadOnly(ok([notification(2)]));
    assert.equal(inbox.state().nextAllowedAt, openUntil);

    // The old ETag still belongs to the stored entries, so the new list arrives whole.
    inbox.clock = openUntil;
    assert.equal((await inbox.poll(ok([notification(2)], { Etag: "new" }))).status, "updated");
    assert.ok(inbox.calls.at(-1).includes(`If-None-Match: ${ETAG}`));
    assert.equal(inbox.state().etag, "new");
  }));

test("the inbox agent is its own launchd job with a path that finds gh", () =>
  withHome((home, node) => {
    const [agent, plist] = inHome(home, PLISTS);
    assert.match(plist, /<key>Label<\/key><string>local\.t3-comb\.github-inbox<\/string>/);
    assert.ok(plist.includes(`<array><string>${node}</string>`));
    assert.match(plist, /bin\/comb<\/string><string>github-inbox<\/string><\/array>/);
    assert.match(plist, /<key>StartInterval<\/key><integer>60<\/integer>/);
    assert.match(plist, /<key>PATH<\/key><string>[^<]*\/opt\/homebrew\/bin:\/usr\/local\/bin/);
    assert.doesNotMatch(plist, /WatchPaths|GH_CONFIG_DIR|XDG_CONFIG_HOME/);
    assert.match(agent, /<string>local\.t3-comb<\/string>[^]*<string>watch-run<\/string>[^]*WatchPaths[^]*<integer>1800<\/integer>/);
    if (process.platform === "darwin") {
      for (const input of [plist, agent]) {
        assert.equal(spawnSync("/usr/bin/plutil", ["-lint", "-"], { input }).status, 0);
      }
    }
  }));

test("the inbox agent gets the folders of a gh with its own config, and never a token", () =>
  withHome((home) => {
    const env = { GH_CONFIG_DIR: "gh & config", XDG_CONFIG_HOME: join(home, "xdg"), GH_TOKEN: "synthetic-token", GITHUB_TOKEN: "synthetic-token" };
    const [agent, inbox] = inHome(home, PLISTS, env);
    // A relative path counts from where the command was started, and launchd starts elsewhere.
    assert.ok(inbox.includes(`<key>GH_CONFIG_DIR</key><string>${join(home, "gh &amp; config")}</string>`));
    assert.ok(inbox.includes(`<key>XDG_CONFIG_HOME</key><string>${join(home, "xdg")}</string>`));
    assert.doesNotMatch(inbox + agent, /TOKEN|synthetic-token/);
    assert.doesNotMatch(agent, /GH_CONFIG_DIR|XDG_CONFIG_HOME/);
    assert.doesNotMatch(inHome(home, PLISTS, { GH_CONFIG_DIR: " " })[1], /GH_CONFIG_DIR/);
  }));

test("gh runs with the configured config folders and without a token", MAC_ONLY, () =>
  withHome((home) => {
    const gh = join(home, ".local/bin/gh");
    writeFile(gh, `#!/bin/sh\nenv > "$HOME/gh-env"\nprintf 'HTTP/2.0 200 OK\\r\\n\\r\\n[]'\n`);
    chmodSync(gh, 0o755);
    const poll = `const { syncGithubInbox } = await import(lib/github-inbox );
      console.log(JSON.stringify(await syncGithubInbox()));`;
    const env = { GH_CONFIG_DIR: join(home, "gh"), XDG_CONFIG_HOME: join(home, "xdg"), GH_TOKEN: "synthetic-token" };
    assert.equal(inHome(home, poll, env).status, "updated");
    const seen = readFileSync(join(home, "gh-env"), "utf8").split("\n");
    assert.ok(seen.includes(`GH_CONFIG_DIR=${env.GH_CONFIG_DIR}`) && seen.includes(`XDG_CONFIG_HOME=${env.XDG_CONFIG_HOME}`));
    assert.ok(!seen.some((line) => line.includes("synthetic-token")));
  }));

test("launchd gets the first lasting node that runs and is new enough", () =>
  withHome((home) => {
    const missing = join(home, "missing/node");
    const old = writeNode(join(home, "old/node"), "v22.20.0");
    const notExecutable = join(home, "plain/node");
    writeFile(notExecutable, "#!/bin/sh\necho v24.0.0\n");
    const good = writeNode(join(home, "good/node"), "v24.0.0");
    const newer = writeNode(join(home, "newer/node"), "v26.0.0");
    assert.equal(durableNode([missing, old, notExecutable, good, newer]), good);
    assert.throws(
      () => durableNode([missing, old, notExecutable]),
      ({ message }) => /Node 24 or newer/.test(message) && message.includes(`${old} (v22.20.0)`) && /brew install node/.test(message),
    );
  }));

test("the update agent cannot take the label of the inbox agent", () => {
  // Only imports the config: with a broken guard, running a command here could change a real agent.
  const configUrl = new URL("../lib/config.mjs", import.meta.url).href;
  const load = (label) =>
    spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(configUrl)})`], {
      env: { ...process.env, T3_COMB_AGENT_LABEL: label },
      encoding: "utf8",
    });
  // The second label differs only in case, which is still the same plist file on a default Mac disk.
  for (const label of ["local.t3-comb.github-inbox", "Local.T3-Comb.GitHub-Inbox"]) {
    const run = load(label);
    assert.equal(run.status, 1, label);
    assert.match(run.stderr, /T3_COMB_AGENT_LABEL cannot be local\.t3-comb\.github-inbox/);
  }
  assert.equal(load("local.t3-comb.other").status, 0);
});

test("the CLI refuses the inbox agent in a trial and keeps its strict arguments", MAC_ONLY, () =>
  withInbox(({ root }) => {
    const comb = (...args) =>
      spawnSync(process.execPath, [COMB, ...args], {
        encoding: "utf8",
        env: { ...process.env, HOME: root, T3_COMB_HOME: join(root, "trial") },
      });
    for (const command of ["install-inbox-agent", "uninstall-inbox-agent"]) {
      const run = comb(command);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /Cannot modify the launchd agent while T3_COMB_HOME is set/);
      assert.ok(comb("--help").stdout.includes(`  ${command}`));
      assert.equal(comb(command, "--force").status, 2);
    }
    assert.ok(!existsSync(join(root, "Library")));
    assert.equal(comb("github-inbox", "extra").status, 2);
    assert.equal(comb("github-inbox", "--write").status, 2);

    // A future turn proves the command runs on the trial files without asking GitHub.
    writeFile(join(root, "trial/github-inbox-state.json"), JSON.stringify({ nextAllowedAt: Date.now() + 3_600_000 }));
    const skipped = comb("github-inbox");
    assert.equal(skipped.status, 0);
    assert.match(skipped.stdout, /^GitHub inbox skipped \(next check in \d+ s\): 0 items, 0 unread\n$/);
  }));

test("git ignores the inbox", () => {
  const git = (...args) => spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8" });
  // Without the user's own ignore file, so only this repo's rules count. A trial folder can be inside the repo.
  for (const path of [
    "agent/github-inbox.json",
    ...["github-inbox.json", "github-inbox-state.json", "github-inbox.lock"].map((name) => `.trial/${name}`),
    ".trial/github-inbox.json.123.tmp",
  ]) {
    assert.equal(git("-c", "core.excludesFile=/dev/null", "check-ignore", "-q", path).status, 0, path);
  }
  assert.equal(git("ls-files", "agent/github-inbox.json").stdout, "");
});

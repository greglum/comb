import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { GH_PATHS, GITHUB_INBOX_FILE, GITHUB_INBOX_STATE_FILE, TOOL_PATH } from "./config.mjs";

export const MAX_ITEMS = 30;
export const MAX_TITLE_CHARS = 180;
export const MAX_SNAPSHOT_BYTES = 32 * 1024;
export const MIN_POLL_SEC = 60;

const ENDPOINT = `/notifications?all=false&is_done=false&per_page=${MAX_ITEMS}`;
const FALLBACK_URL = "https://github.com/notifications";
const GH_TIMEOUT_MS = 15_000;
/** What gh exits with when nobody is signed in. */
export const GH_AUTH_EXIT = 4;
const MAX_BACKOFF_SEC = 60 * 60;
/** Longer than one whole run: up to 5 s of waiting for its turn and 15 s for gh. */
const LOCK_WAIT_SEC = 30;
/** What lockf answers when another run still has the lock. */
const LOCK_BUSY = 75;
/** GitHub's own wait times are kept, but a broken header must not stop the inbox for good. */
const MAX_HEADER_WAIT_SEC = 24 * 60 * 60;

const KINDS = new Set(["PullRequest", "Issue", "Discussion", "Commit", "Release"]);
const REASONS = new Set([
  ...["review_requested", "mention", "team_mention", "comment", "ci_activity"],
  ...["author", "assign", "state_change", "subscribed"],
]);
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

const isRepoName = (name) =>
  typeof name === "string" &&
  name.length <= 140 &&
  REPO_RE.test(name) &&
  !name.split("/").some((part) => part === "." || part === "..");

/** Splits what `gh api -i` prints. Null when it holds no HTTP response. */
export function parseGhHttpResponse(text) {
  const statusLine = /^HTTP\/\d(?:\.\d)? (\d{3})(?=[ \r\n]|$)[^\r\n]*(?:\r?\n|$)/.exec(text ?? "");
  if (!statusLine) return null;
  const rest = text.slice(statusLine[0].length);
  const blank = /(?:^|\r?\n)\r?\n/.exec(rest);
  const headers = {};
  for (const line of rest.slice(0, blank?.index ?? rest.length).split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    headers[name] = Object.hasOwn(headers, name) ? `${headers[name]}, ${value}` : value;
  }
  return {
    status: Number(statusLine[1]),
    headers,
    body: blank ? rest.slice(blank.index + blank[0].length) : "",
  };
}

export const hasNextPage = (link) =>
  [...(link ?? "").matchAll(/<[^>]*>([^,]*)/g)].some(([, params]) =>
    /;\s*rel="?([^";]*)/i.exec(params)?.[1].split(/\s+/).includes("next"),
  );

const wholeNumber = (text) => (/^\d{1,15}$/.test(text ?? "") ? Number(text) : null);

/** Seconds GitHub asks us to wait, or null when it does not say. */
export function headerWaitSec(headers, nowMs) {
  const waits = [];
  const retryAfter = headers["retry-after"];
  if (retryAfter) waits.push(wholeNumber(retryAfter) ?? (Date.parse(retryAfter) - nowMs) / 1000);
  if (wholeNumber(headers["x-ratelimit-remaining"]) === 0) {
    waits.push((wholeNumber(headers["x-ratelimit-reset"]) ?? NaN) - nowMs / 1000);
  }
  const wait = Math.max(0, ...waits.filter(Number.isFinite));
  return wait > 0 ? Math.min(Math.ceil(wait), MAX_HEADER_WAIT_SEC) : null;
}

const SUBJECT_ROUTES = [
  [/^pulls\/([1-9]\d{0,14})$/, "PullRequest", (n) => `pull/${n}`],
  [/^issues\/([1-9]\d{0,14})$/, "Issue", (n) => `issues/${n}`],
  [/^discussions\/([1-9]\d{0,14})$/, "Discussion", (n) => `discussions/${n}`],
  [/^commits\/([0-9a-f]{7,64})$/i, "Commit", (sha) => `commit/${sha}`],
  [/^releases\/(\d{1,15})$/, "Release", () => "releases"],
];

function parseUrl(text) {
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password && !url.port ? url : null;
  } catch {
    return null;
  }
}

/** Turns an API subject URL into a page on github.com. Anything unexpected opens the notification list. */
export function buildSafeNotificationUrl(subjectUrl, repoFullName) {
  const fallback = { htmlUrl: FALLBACK_URL, kind: "Other", number: null };
  if (typeof subjectUrl !== "string" || !isRepoName(repoFullName)) return fallback;

  const api = parseUrl(subjectUrl);
  const prefix = `/repos/${repoFullName}/`;
  if (api?.hostname !== "api.github.com" || api.search || api.hash) return fallback;
  if (!api.pathname.toLowerCase().startsWith(prefix.toLowerCase())) return fallback;
  const subject = api.pathname.slice(prefix.length);

  for (const [pattern, kind, toPath] of SUBJECT_ROUTES) {
    const match = pattern.exec(subject);
    if (!match) continue;
    const path = `/${repoFullName}/${toPath(match[1])}`;
    const page = parseUrl(`https://github.com${path}`);
    if (page?.hostname !== "github.com" || page.pathname !== path) return fallback;
    const hasNumber = kind !== "Commit" && kind !== "Release";
    return { htmlUrl: page.href, kind, number: hasNumber ? Number(match[1]) : null };
  }
  return fallback;
}

function cleanTitle(value) {
  // Control and invisible formatting characters can hide or reorder text in the UI.
  const text = String(value ?? "")
    .toWellFormed()
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= MAX_TITLE_CHARS) return text || "(no title)";
  // The cut can split a surrogate pair, so half of one is dropped.
  return `${text.slice(0, MAX_TITLE_CHARS - 1).replace(/[\ud800-\udbff]$/, "")}…`;
}

/** Keeps only the listed fields. Null when the entry cannot be shown safely. */
export function normalizeNotification(raw) {
  if (!isObject(raw) || !isObject(raw.subject)) return null;
  const id = String(raw.id ?? "");
  const repo = raw.repository?.full_name;
  const updatedAt = new Date(typeof raw.updated_at === "string" ? raw.updated_at : NaN);
  if (!/^[\w-]{1,64}$/.test(id) || !isRepoName(repo) || Number.isNaN(updatedAt.getTime())) return null;
  const link = buildSafeNotificationUrl(raw.subject.url, repo);
  // GitHub sends no subject URL for some kinds, such as discussions.
  const kind = link.kind === "Other" && KINDS.has(raw.subject.type) ? raw.subject.type : link.kind;
  return {
    id,
    repo,
    kind,
    number: link.number,
    title: cleanTitle(raw.subject.title),
    reason: REASONS.has(raw.reason) ? raw.reason : "other",
    unread: raw.unread === true,
    updatedAt: updatedAt.toISOString(),
    htmlUrl: link.htmlUrl,
  };
}

/** The exact text of a stored file, so its size can be checked before it is written. */
export const serializeJson = (value, { compact = false } = {}) => `${JSON.stringify(value, null, compact ? 0 : 2)}\n`;
const hashItems = (items) => createHash("sha256").update(JSON.stringify(items)).digest("hex");

/** Drops the oldest entries until the file fits. GitHub sends the newest first. */
export function fitSnapshot(snapshot, maxBytes = MAX_SNAPSHOT_BYTES) {
  const fitted = { ...snapshot, items: snapshot.items.slice(0, MAX_ITEMS) };
  while (fitted.items.length > 0 && Buffer.byteLength(serializeJson(fitted)) > maxBytes) fitted.items.pop();
  if (fitted.items.length < snapshot.items.length) fitted.hasMore = true;
  return fitted;
}

/** Owner-only from the first byte, and never visible half-written. */
export function writePrivateJson(path, value, { compact = false } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  const pending = `${path}.${process.pid}.tmp`;
  try {
    rmSync(pending, { force: true });
    writeFileSync(pending, serializeJson(value, { compact }), { mode: 0o600, flag: "wx" });
    chmodSync(pending, 0o600);
    renameSync(pending, path);
  } finally {
    rmSync(pending, { force: true });
  }
}

/** Every snapshot write goes through here, so a longer reason or number cannot push it over the cap. */
function writeSnapshot(path, snapshot) {
  const fitted = fitSnapshot(snapshot);
  writePrivateJson(path, fitted);
  return fitted;
}

/**
 * Locks an open file. The system drops the lock when the file is closed or the run dies. Spawned
 * without blocking, because the holder can be another call in this same process.
 */
export async function lockFile(fd, waitSec, name) {
  const status = await new Promise((resolve, reject) => {
    spawn("/usr/bin/lockf", ["-s", "-t", String(waitSec), "3"], { stdio: ["ignore", "ignore", "ignore", fd] })
      .on("error", reject)
      .on("close", resolve);
  });
  if (status !== 0 && status !== LOCK_BUSY) throw new Error(`The ${name} lock could not be taken (lockf ${status})`);
  return status === 0;
}

export function readJson(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function readSnapshot(path) {
  const snapshot = readJson(path);
  return snapshot?.version === 1 && Array.isArray(snapshot.items) ? snapshot : null;
}

export function runGh(args, maxBuffer) {
  const env = { ...GH_PATHS, PATH: TOOL_PATH, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  for (const name of ["HOME", "USER", "LOGNAME", "TMPDIR"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return spawnSync("gh", args, {
    env,
    encoding: "utf8",
    timeout: GH_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Fixed wording only: gh output and JSON errors can quote private titles or headers. */
function failureReason(result, response) {
  if (result.error?.code === "ETIMEDOUT") return "GitHub did not answer in time";
  if (result.error?.code === "ENOENT") return "gh was not found";
  if (!response) return result.status === GH_AUTH_EXIT ? "gh is not signed in" : "GitHub could not be reached";
  const { status, headers } = response;
  const isLimited = status === 429 || headers["retry-after"] || headers["x-ratelimit-remaining"] === "0";
  if (status === 401) return "GitHub sign-in was refused (HTTP 401)";
  if (status >= 500) return `GitHub had a server error (HTTP ${status})`;
  if ((status === 403 || status === 429) && isLimited) return `GitHub rate limit reached (HTTP ${status})`;
  if (status === 403) return "GitHub refused access to notifications (HTTP 403)";
  return `GitHub sent an unexpected answer (HTTP ${status})`;
}

/** The entries of a 200 answer, or null when it is not a usable list. */
function parseItems(body) {
  let list;
  try {
    list = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const items = list.map(normalizeNotification).filter(Boolean);
  return list.length > 0 && items.length === 0 ? null : items;
}

const report = (status, snapshot, reason = null) => ({
  status,
  reason,
  count: snapshot?.items.length ?? 0,
  unread: snapshot?.items.filter((item) => item.unread).length ?? 0,
  hasMore: snapshot?.hasMore === true,
});

/** Runs one poll at a time, so an overlapping run cannot overwrite a wait that GitHub asked for. */
export async function syncGithubInbox({
  force = false,
  lockWaitSec = LOCK_WAIT_SEC,
  statePath = GITHUB_INBOX_STATE_FILE,
  snapshotPath = GITHUB_INBOX_FILE,
  ...options
} = {}) {
  const lastCheckedAt = () => readJson(statePath)?.lastCheckedAt;
  const checkedBefore = lastCheckedAt();
  // Beside the state it guards, so every caller of that state shares it.
  mkdirSync(dirname(statePath), { recursive: true });
  const fd = openSync(join(dirname(statePath), "github-inbox.lock"), "a", 0o600);
  try {
    if (!(await lockFile(fd, lockWaitSec, "inbox"))) {
      return report("skipped", readSnapshot(snapshotPath), "another check is still running");
    }
    // If another run polled while this one waited, `force` has what it wanted and the timer counts again.
    const isForced = force && lastCheckedAt() === checkedBefore;
    return await pollGithubInbox({ ...options, force: isForced, statePath, snapshotPath });
  } finally {
    closeSync(fd);
  }
}

/**
 * Asks GitHub once, unless it is too early. `maxWaitMs` lets a run that starts slightly early wait
 * for its turn, because launchd's 60 second timer would otherwise miss every second poll.
 */
async function pollGithubInbox({
  force,
  maxWaitMs = 0,
  exec = (args) => runGh(args, 8 * 1024 * 1024),
  now = Date.now,
  sleep = delay,
  statePath,
  snapshotPath,
}) {
  let state = readJson(statePath) ?? {};
  // A wait longer than any we set means the clock was moved back.
  const msLeft = (until = state.nextAllowedAt) => {
    const left = Number(until) - now();
    return left > 0 && left <= MAX_HEADER_WAIT_SEC * 1000 ? left : 0;
  };
  const waitUntil = now() + maxWaitMs;
  while (!force && msLeft() > 0) {
    const early = msLeft();
    if (now() + early > waitUntil) {
      return { ...report("skipped", readSnapshot(snapshotPath), state.lastError), waitSec: Math.ceil(early / 1000) };
    }
    await sleep(early);
    state = readJson(statePath) ?? {};
  }
  const previous = readSnapshot(snapshotPath);

  // GitHub documents the date, but in December 2026 it answered 304 only to the ETag. Both are sent.
  const conditions = [
    ["If-None-Match", state.etag],
    ["If-Modified-Since", state.lastModified],
  ].filter(([, value]) => typeof value === "string" && /^[\x20-\x7e]+$/.test(value));
  // Without the exact items they belong to, a 304 would leave the inbox wrong or empty.
  const isCached =
    conditions.length > 0 && Boolean(previous?.checkedAt) && state.contentHash === hashItems(previous.items);

  const startedAt = now();
  const args = ["api", "--hostname", "github.com", "-i", ENDPOINT];
  if (isCached) args.push(...conditions.flatMap(([name, value]) => ["-H", `${name}: ${value}`]));
  const result = exec(args);
  // gh exits 1 on a 304, so the status line decides and not the exit code.
  const response = result.error ? null : parseGhHttpResponse(result.stdout);
  const headers = response?.headers ?? {};
  const askedInterval = wholeNumber(headers["x-poll-interval"]);
  const pollIntervalSec = clamp(
    askedInterval ?? (Number(state.pollIntervalSec) || MIN_POLL_SEC),
    MIN_POLL_SEC,
    MAX_HEADER_WAIT_SEC,
  );
  const askedWait = headerWaitSec(headers, now()) ?? 0;
  const checkedAt = new Date(now()).toISOString();
  // GitHub's own deadline, apart from the wait after a failure. State from before this field only has the two in one.
  const askedBefore = state.askedUntil === undefined ? state.nextAllowedAt : state.askedUntil;
  const askedUntil = Math.max(
    msLeft(askedBefore) > 0 ? askedBefore : 0,
    askedWait > 0 ? now() + askedWait * 1000 : 0,
    askedInterval === null ? 0 : startedAt + pollIntervalSec * 1000,
  );
  // A forced run that fails must not shorten a wait that is still open.
  const openUntil = msLeft() > 0 ? state.nextAllowedAt : 0;

  // What a run without a stored answer must leave as it was.
  const kept = {
    etag: state.etag ?? null,
    lastModified: state.lastModified ?? null,
    lastSuccessAt: state.lastSuccessAt ?? null,
    consecutiveFailures: Number(state.consecutiveFailures) || 0,
    contentHash: state.contentHash ?? null,
  };

  const isUnchanged = response?.status === 304 && isCached;
  const items = response?.status === 200 && result.status === 0 ? parseItems(response.body) : null;

  if (!isUnchanged && !items) {
    const isBadList = response?.status === 200;
    const reason = isBadList ? "GitHub sent a list that could not be read" : failureReason(result, response);
    const consecutiveFailures = kept.consecutiveFailures + 1;
    const backoff = Math.min(MIN_POLL_SEC * 2 ** Math.min(consecutiveFailures - 1, 10), MAX_BACKOFF_SEC);
    const empty = { version: 1, checkedAt: null, pollIntervalSec, hasMore: false, staleReason: null, items: [] };
    // The wait goes first: a snapshot that cannot be written must not make the next run ask too early.
    writePrivateJson(statePath, {
      ...kept,
      pollIntervalSec,
      nextAllowedAt: Math.max(openUntil, askedUntil, now() + Math.max(pollIntervalSec, backoff) * 1000),
      askedUntil,
      lastCheckedAt: checkedAt,
      lastError: reason,
      consecutiveFailures,
    });
    const snapshot = writeSnapshot(snapshotPath, { ...(previous ?? empty), staleReason: reason });
    return report("failed", snapshot, reason);
  }

  const fresh = { version: 1, checkedAt, pollIntervalSec, staleReason: null };
  // The answer ends a wait after failures, which a forced run skipped. What GitHub asked for stays.
  const timing = {
    pollIntervalSec,
    nextAllowedAt: Math.max(askedUntil, startedAt + pollIntervalSec * 1000),
    askedUntil,
    lastCheckedAt: checkedAt,
  };
  // The snapshot goes first: if the run dies in between, the hash no longer fits and all is fetched again.
  let snapshot;
  try {
    snapshot = writeSnapshot(
      snapshotPath,
      isUnchanged
        ? { ...previous, ...fresh }
        : { version: 1, checkedAt, pollIntervalSec, hasMore: hasNextPage(headers.link), staleReason: null, items },
    );
  } catch (error) {
    // GitHub did answer, so its wait counts. The old ETag stays, or a 304 would hide what was not stored.
    const nextAllowedAt = Math.max(openUntil, timing.nextAllowedAt);
    writePrivateJson(statePath, { ...kept, ...timing, nextAllowedAt, lastError: "The inbox file could not be written" });
    throw error;
  }
  const contentHash = hashItems(snapshot.items);
  writePrivateJson(statePath, {
    etag: headers.etag ?? (isUnchanged ? state.etag : null),
    lastModified: headers["last-modified"] ?? (isUnchanged ? state.lastModified : null),
    ...timing,
    lastSuccessAt: checkedAt,
    lastError: null,
    consecutiveFailures: 0,
    contentHash,
  });
  if (isUnchanged) return report("not-modified", snapshot);
  return report(contentHash === state.contentHash ? "unchanged" : "updated", snapshot);
}

/** Why a check did not run or work. Without the last error, a wait after a failed first check looks like success. */
export const waitDetail = (reason, waitSec) => {
  const canForce = reason && !/rate limit/i.test(reason);
  const wait = waitSec && `next check in ${waitSec} s${canForce ? ", or now with --force" : ""}`;
  return reason || wait ? ` (${[reason, wait].filter(Boolean).join("; ")})` : "";
};

/** One line with counts and status. Never a title or a repository. */
export function summarizeInbox({ status, reason, count, unread, hasMore, waitSec }) {
  const counts = `${count} ${count === 1 ? "item" : "items"}, ${unread} unread${hasMore ? ", more on GitHub" : ""}`;
  const detail = waitDetail(reason, waitSec);
  return `GitHub inbox ${status}${detail}: ${counts}`;
}

export async function githubInboxCli({ force = false } = {}) {
  const result = await syncGithubInbox({ force, maxWaitMs: 5_000 });
  const line = summarizeInbox(result);
  if (result.status !== "failed") return console.log(line);
  console.error(line);
  process.exitCode = 1;
}

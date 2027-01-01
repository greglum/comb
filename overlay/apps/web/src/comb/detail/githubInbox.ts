/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { parseUrl } from "@t3tools/shared/url";

import { launchProjectKey } from "../launch/resolveLaunchTarget";
import type { CombThread } from "../types";

export const GITHUB_NOTIFICATIONS_URL = "https://github.com/notifications";
const MAX_ITEMS = 30;
const MAX_TITLE_CHARS = 180;
const MAX_STALE_REASON_CHARS = 160;
const MIN_POLL_INTERVAL_SEC = 60;
const MAX_POLL_INTERVAL_SEC = 24 * 60 * 60;

const MAX_SUGGESTIONS = 3;
/** The longest `owner/name` that reaches a prompt or a match. */
const MAX_VERIFIED_REPO_CHARS = 80;

const REPO_PATTERN = /^[\w.-]{1,100}\/[\w.-]{1,100}$/u;
/** A `.` or `..` segment, which is a path and not a name. */
const DOT_SEGMENT_PATTERN = /(?:^|\/)\.+(?:\/|$)/u;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u;
/** Everything the collector links to under a repository. */
const SUBJECT_PATH_PATTERN =
  /^\/([\w.-]+\/[\w.-]+)\/(?:(?:pull|issues|discussions)\/([1-9]\d*)|commit\/[0-9a-f]{7,64}|releases)$/iu;
/** Control characters, and the bidi overrides that could make a title read as something else. */
const UNSAFE_TEXT_PATTERN = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu;

const KINDS = ["PullRequest", "Issue", "Discussion", "Commit", "Release"] as const;
export type GithubInboxKind = (typeof KINDS)[number] | "Other";

export interface GithubInboxItem {
  readonly id: string;
  /** `owner/repo`, in the case GitHub sent. */
  readonly repo: string;
  readonly kind: GithubInboxKind;
  readonly number: number | null;
  readonly title: string;
  readonly reason: string;
  readonly updatedAt: string;
  readonly htmlUrl: string;
}

export interface GithubInboxSnapshot {
  /** The last check that worked; null when none has yet. */
  readonly checkedAt: string | null;
  readonly pollIntervalSec: number;
  readonly hasMore: boolean;
  readonly staleReason: string | null;
  readonly items: ReadonlyArray<GithubInboxItem>;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isTimestamp = (value: unknown): value is string =>
  typeof value === "string" &&
  ISO_TIMESTAMP_PATTERN.test(value) &&
  !Number.isNaN(Date.parse(value));

/** Exactly two plain names, as in `owner/repo`. */
export const isSafeGithubRepo = (repo: string): boolean =>
  REPO_PATTERN.test(repo) && !DOT_SEGMENT_PATTERN.test(repo);

/** Never falls back to a title, path or remote URL: a wrong repo would pull in another project's rules. */
export function githubRepoOf(
  project: Pick<EnvironmentProject, "repositoryIdentity"> | undefined,
): string | null {
  const identity = project?.repositoryIdentity;
  if (identity?.provider !== "github" || !identity.owner || !identity.name) return null;
  // A GitHub Enterprise host has the same provider, but its repositories are not on github.com.
  if (!identity.canonicalKey.toLowerCase().startsWith("github.com/")) return null;
  const repo = `${identity.owner}/${identity.name}`;
  return isSafeGithubRepo(repo) ? repo : null;
}

/** `githubRepoOf`, when it is short enough for a prompt. */
export function verifiedGithubRepo(project: Parameters<typeof githubRepoOf>[0]): string | null {
  const repo = githubRepoOf(project);
  return repo !== null && repo.length <= MAX_VERIFIED_REPO_CHARS ? repo : null;
}

const cleanText = (value: string, maxChars: number): string =>
  Array.from(value.replace(UNSAFE_TEXT_PATTERN, " ").trim()).slice(0, maxChars).join("");

/** The link itself when it points at this item on github.com, or else the notifications page. */
export function safeInboxUrl(value: unknown, repo: string, number: number | null): string {
  if (typeof value !== "string") return GITHUB_NOTIFICATIONS_URL;
  const url = parseUrl(value);
  // `URL` drops a default port and rewrites dot segments and backslashes, so only a value that
  // was already in its final form is trusted.
  if (
    url === null ||
    url.href !== value ||
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return GITHUB_NOTIFICATIONS_URL;
  }
  const match = SUBJECT_PATH_PATTERN.exec(url.pathname);
  if (match?.[1]?.toLowerCase() !== repo.toLowerCase()) return GITHUB_NOTIFICATIONS_URL;
  if (match[2] !== undefined && Number(match[2]) !== number) return GITHUB_NOTIFICATIONS_URL;
  return value;
}

function parseItem(value: unknown): GithubInboxItem | null {
  if (!isRecord(value)) return null;
  const { id, repo, kind, number, title, reason, updatedAt, htmlUrl } = value;
  if (typeof id !== "string" || id === "") return null;
  if (typeof repo !== "string" || !isSafeGithubRepo(repo)) return null;
  if (typeof title !== "string" || !isTimestamp(updatedAt)) return null;
  const cleanTitle = cleanText(title, MAX_TITLE_CHARS);
  if (cleanTitle === "") return null;
  const itemNumber =
    typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? number : null;
  return {
    id,
    repo,
    kind: KINDS.find((each) => each === kind) ?? "Other",
    number: itemNumber,
    title: cleanTitle,
    reason: typeof reason === "string" ? reason : "other",
    updatedAt,
    htmlUrl: safeInboxUrl(htmlUrl, repo, itemNumber),
  };
}

/** Null when the file as a whole cannot be trusted; a single bad item is only left out. */
export function parseGithubInbox(contents: string): GithubInboxSnapshot | null {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.version !== 1) return null;
  const { checkedAt, pollIntervalSec, hasMore, staleReason, items: rawItems } = value;
  if (
    !(checkedAt === null || isTimestamp(checkedAt)) ||
    typeof pollIntervalSec !== "number" ||
    !(pollIntervalSec > 0 && pollIntervalSec <= MAX_POLL_INTERVAL_SEC) ||
    typeof hasMore !== "boolean" ||
    !(staleReason === null || typeof staleReason === "string") ||
    !Array.isArray(rawItems)
  ) {
    return null;
  }
  const unreadItems = rawItems.filter((raw) => !(isRecord(raw) && raw.unread === false));
  const byId = new Map<string, GithubInboxItem>();
  for (const raw of unreadItems) {
    const item = parseItem(raw);
    if (item !== null && !byId.has(item.id)) byId.set(item.id, item);
  }
  // Nothing readable in a full list is a broken file, not an empty inbox.
  if (unreadItems.length > 0 && byId.size === 0) return null;
  return {
    checkedAt,
    pollIntervalSec,
    hasMore: hasMore || byId.size > MAX_ITEMS,
    staleReason:
      staleReason === null ? null : cleanText(staleReason, MAX_STALE_REASON_CHARS) || null,
    items: [...byId.values()].slice(0, MAX_ITEMS),
  };
}

/** Three missed checks; a missing or unreadable time counts as stale. */
export function isInboxStale(
  checkedAt: string | null,
  pollIntervalSec: number,
  nowMs: number,
): boolean {
  const ageMs = nowMs - Date.parse(checkedAt ?? "");
  return Number.isNaN(ageMs) || ageMs > Math.max(MIN_POLL_INTERVAL_SEC, pollIntervalSec) * 3_000;
}

/** Reasons that involve the user personally, or work they ran, rather than a followed thread. */
export const DIRECT_INBOX_REASONS: ReadonlySet<string> = new Set([
  "mention",
  "team_mention",
  "review_requested",
  "assign",
  "comment",
  "ci_activity",
]);

export const isDirectInboxItem = (item: GithubInboxItem): boolean =>
  DIRECT_INBOX_REASONS.has(item.reason);

/** The direct reasons that ask the user for something. */
export const isEmphasizedInboxReason = (reason: string): boolean =>
  reason === "mention" ||
  reason === "team_mention" ||
  reason === "review_requested" ||
  reason === "assign";

/** Author, state changes, and every reason not known here. */
export const isRoutineInboxReason = (reason: string): boolean => !DIRECT_INBOX_REASONS.has(reason);

export function reasonLabel(reason: string): string {
  switch (reason) {
    case "review_requested":
      return "Review requested";
    case "mention":
    case "team_mention":
      return "Mention";
    case "comment":
      return "Comment";
    case "ci_activity":
      return "CI";
    case "author":
      return "Author";
    case "assign":
      return "Assigned";
    case "state_change":
      return "State";
    default:
      return "Activity";
  }
}

/** The key `CombThread.githubPrKeys` holds, or null for anything but a pull request. */
const inboxPrKey = (item: GithubInboxItem): string | null =>
  item.kind === "PullRequest" ? subjectKey(item) : null;

/** The key `CombThread.githubIssueKeys` holds, or null for anything but an issue. */
const inboxIssueKey = (item: GithubInboxItem): string | null =>
  item.kind === "Issue" ? subjectKey(item) : null;

const hasNumber = (item: GithubInboxItem): boolean =>
  item.number !== null && Number.isSafeInteger(item.number) && item.number > 0;

const subjectKey = (item: GithubInboxItem): string | null =>
  hasNumber(item) ? `${item.repo}#${item.number}`.toLowerCase() : null;

export interface InboxSuggestion {
  readonly thread: CombThread;
  /** The branch names the item's number. A hint only, never a reason to open the thread. */
  readonly branchMatch: boolean;
}

/** Where a notification leads: its linked thread, a project of its repository, or GitHub. */
export type InboxMatch =
  | { readonly kind: "exact"; readonly thread: CombThread }
  | {
      readonly kind: "repo";
      /** By scoped key. Never empty. */
      readonly projects: readonly EnvironmentProject[];
      /** The project to offer first, as `launchProjectKey` writes it. */
      readonly projectKey: string;
      readonly suggestions: readonly InboxSuggestion[];
    }
  | { readonly kind: "external" };

const isPutAway = (thread: CombThread) => thread.state === "settled" || thread.state === "snoozed";

/** Newest activity first, then the key, so an order never depends on how threads arrive. */
const compareActivity = (left: CombThread, right: CombThread): number =>
  right.activityAt - left.activityAt || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0);

/** Working first. */
const compareLinked = (left: CombThread, right: CombThread): number =>
  Number(right.state === "working") - Number(left.state === "working") ||
  compareActivity(left, right);

function suggestionPriority({ state }: CombThread): number {
  switch (state) {
    case "needsYou":
      return 0;
    case "failed":
      return 1;
    case "working":
      return 2;
    default:
      return 3;
  }
}

/** Whole numbers only: 123 is in `fix-123`, but not in `1234` or `0123`. */
const branchNamesItem = (branch: string | null, item: GithubInboxItem): boolean =>
  (item.kind === "PullRequest" || item.kind === "Issue") &&
  hasNumber(item) &&
  (branch?.match(/[0-9]+/gu)?.includes(String(item.number)) ?? false);

const suggestionsFor = (
  item: GithubInboxItem,
  roots: ReadonlyArray<CombThread>,
): ReadonlyArray<InboxSuggestion> =>
  roots
    .map((thread) => ({ thread, branchMatch: branchNamesItem(thread.branch, item) }))
    .toSorted(
      (left, right) =>
        Number(right.branchMatch) - Number(left.branchMatch) ||
        suggestionPriority(left.thread) - suggestionPriority(right.thread) ||
        compareActivity(left.thread, right.thread),
    )
    .slice(0, MAX_SUGGESTIONS);

function appendTo<Value>(index: Map<string, Value[]>, key: string, value: Value): void {
  const values = index.get(key);
  if (values === undefined) index.set(key, [value]);
  else values.push(value);
}

/**
 * Where each notification leads, by its id. Pass every thread and project: a queue filter must not
 * hide a match, and `activeProjects` only picks the project to offer first.
 */
export function correlateInboxThreads(
  items: ReadonlyArray<GithubInboxItem>,
  threads: ReadonlyArray<CombThread>,
  projects: ReadonlyArray<EnvironmentProject>,
  activeProjects: ReadonlyArray<string>,
): ReadonlyMap<string, InboxMatch> {
  const inboxRepos = new Set(items.map((item) => item.repo.toLowerCase()));
  const byKey = new Map(threads.map((thread) => [thread.key, thread] as const));
  const prMatches = new Map<string, CombThread>();
  const issueMatches = new Map<string, CombThread>();
  const rootsByRepo = new Map<string, CombThread[]>();
  const projectsByRepo = new Map<string, EnvironmentProject[]>();

  const link = (index: Map<string, CombThread>, keys: ReadonlyArray<string>, root: CombThread) => {
    for (const key of keys) {
      const current = index.get(key);
      if (current === undefined || compareLinked(root, current) < 0) index.set(key, root);
    }
  };
  for (const thread of threads) {
    if (isPutAway(thread)) continue;
    const repo = thread.repo?.toLowerCase();
    if (thread.key === thread.rootKey && repo !== undefined && inboxRepos.has(repo)) {
      appendTo(rootsByRepo, repo, thread);
    }
    // A subagent stands for its root; one whose root is put away or not loaded opens nothing.
    const root = byKey.get(thread.rootKey);
    if (root === undefined || isPutAway(root)) continue;
    link(prMatches, thread.githubPrKeys, root);
    link(issueMatches, thread.githubIssueKeys, root);
  }
  for (const project of projects) {
    if (project.archivedAt != null) continue;
    const repo = verifiedGithubRepo(project)?.toLowerCase();
    if (repo !== undefined && inboxRepos.has(repo)) appendTo(projectsByRepo, repo, project);
  }
  for (const matching of projectsByRepo.values()) {
    matching.sort((left, right) => (launchProjectKey(left) < launchProjectKey(right) ? -1 : 1));
  }

  const matchOf = (item: GithubInboxItem): InboxMatch => {
    const prKey = inboxPrKey(item);
    const issueKey = inboxIssueKey(item);
    const linked =
      (prKey === null ? undefined : prMatches.get(prKey)) ??
      (issueKey === null ? undefined : issueMatches.get(issueKey));
    if (linked !== undefined) return { kind: "exact", thread: linked };

    const repo = item.repo.toLowerCase();
    const repoProjects = projectsByRepo.get(repo) ?? [];
    const projectKeys = repoProjects.map(launchProjectKey);
    const [firstKey] = projectKeys;
    if (firstKey === undefined) return { kind: "external" };
    const suggestions = suggestionsFor(item, rootsByRepo.get(repo) ?? []);
    const preferred = [
      activeProjects.length === 1 ? activeProjects[0] : undefined,
      suggestions[0]?.thread.project.key,
    ].find((key) => key !== undefined && projectKeys.includes(key));
    return {
      kind: "repo",
      projects: repoProjects,
      projectKey: preferred ?? firstKey,
      suggestions,
    };
  };
  return new Map(items.map((item) => [item.id, matchOf(item)] as const));
}

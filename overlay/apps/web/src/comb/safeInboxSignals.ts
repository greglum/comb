/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
/**
 * The only way from the GitHub inbox to an agent prompt. Strangers write the inbox's titles, so
 * nothing but rebuilt `owner/repo#number` identifiers and verified github.com links leaves this file.
 */
import {
  GITHUB_NOTIFICATIONS_URL,
  type GithubInboxItem,
  isInboxStale,
  isSafeGithubRepo,
  safeInboxUrl,
} from "./detail/githubInbox";
import type { GithubInboxState } from "./useGithubInbox";

/** The longest wait between checks that the collector's file allows. */
const LONGEST_POLL_INTERVAL_SEC = 24 * 60 * 60;

const GITHUB_ORIGIN = "https://github.com/";
const COMMIT_PATH_PATTERN = /^\/commit\/[0-9a-f]{7,64}$/u;

/** `owner/repo#number`, or null when either part is not what GitHub would write. */
function safeReference(repo: string, number: number | null): string | null {
  if (!isSafeGithubRepo(repo) || !isSubjectNumber(number)) return null;
  return `${repo}#${number}`;
}

const isSubjectNumber = (number: number | null): number is number =>
  number !== null && Number.isSafeInteger(number) && number > 0;

/** Sorted `owner/repo#number`, each once. None unless the last check is recent. `now` is epoch ms. */
export function safeInboxPullRequests(
  inbox: GithubInboxState | null | undefined,
  now?: number,
): ReadonlyArray<string> {
  if (inbox?.status !== "ready" || inbox.stale || inbox.checkedAt === null) return [];
  const checkedAt = Date.parse(inbox.checkedAt);
  // `stale` already follows the real poll interval; this only catches a state kept for too long.
  if (isInboxStale(inbox.checkedAt, LONGEST_POLL_INTERVAL_SEC, now ?? checkedAt)) return [];

  const pullRequests = new Map<string, string>();
  for (const { kind, repo, number } of inbox.items) {
    const safe = kind === "PullRequest" ? safeReference(repo, number) : null;
    if (safe !== null) pullRequests.set(safe.toLowerCase(), safe);
  }
  return [...pullRequests.values()].toSorted();
}

/** Leaves out the title and every other text a stranger can write. */
export type InboxDraftSource = Pick<GithubInboxItem, "repo" | "kind" | "number" | "htmlUrl">;

/** What a prompt calls the item, and whether `path`, the part after the repository, is its own. */
function draftSubject({ kind, number }: InboxDraftSource): {
  readonly label: string;
  readonly ownsPath: (path: string) => boolean;
} | null {
  switch (kind) {
    case "PullRequest":
      return isSubjectNumber(number)
        ? { label: "pull request", ownsPath: (path) => path === `/pull/${number}` }
        : null;
    case "Issue":
      return isSubjectNumber(number)
        ? { label: "issue", ownsPath: (path) => path === `/issues/${number}` }
        : null;
    case "Discussion":
      return isSubjectNumber(number)
        ? { label: "discussion", ownsPath: (path) => path === `/discussions/${number}` }
        : null;
    case "Commit":
      return { label: "commit", ownsPath: (path) => COMMIT_PATH_PATTERN.test(path) };
    case "Release":
      return { label: "release", ownsPath: (path) => path === "/releases" };
    default:
      return null;
  }
}

/** A fixed prompt about one notification, or null when nothing in it can be trusted as a link. */
export function buildInboxDraft(item: InboxDraftSource): string | null {
  const { repo, kind, number } = item;
  const subject = draftSubject(item);
  if (subject === null || !isSafeGithubRepo(repo)) return null;

  const url = safeInboxUrl(item.htmlUrl, repo, number);
  let reference: string | null;
  if (url !== GITHUB_NOTIFICATIONS_URL) {
    // A good link to another kind of item contradicts the notification, so neither is used.
    reference = subject.ownsPath(url.slice(GITHUB_ORIGIN.length + repo.length)) ? url : null;
  } else {
    const canRebuild = kind === "PullRequest" || kind === "Issue";
    reference = canRebuild ? safeReference(repo, number) : null;
  }
  if (reference === null) return null;
  return `Review this ${subject.label} and suggest the next step. ${reference}`;
}

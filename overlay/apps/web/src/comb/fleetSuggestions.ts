/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { shownState } from "./cuts";
import { githubRepoOf } from "./detail/githubInbox";
import type { CombThread } from "./types";

export interface FleetSuggestion {
  /** `signal:subject`, the same for as long as the signal is about the same thing. */
  readonly id: string;
  /** Changes only when the threads, pull requests or text behind the suggestion change. */
  readonly revision: string;
  readonly label: string;
  readonly prompt: string;
}

export const MAX_SUGGESTIONS = 3;

type RankedSuggestion = FleetSuggestion & { readonly priority: number };

/** Most urgent first, then by id, with one of each id. */
function rank(suggestions: ReadonlyArray<RankedSuggestion>): ReadonlyArray<FleetSuggestion> {
  const byId = new Map<string, FleetSuggestion>();
  const sorted = suggestions.toSorted(
    (a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const { priority: _priority, ...suggestion } of sorted) {
    if (!byId.has(suggestion.id)) byId.set(suggestion.id, suggestion);
  }
  return [...byId.values()].slice(0, MAX_SUGGESTIONS);
}

const keysRevision = (threads: ReadonlyArray<CombThread>): string =>
  JSON.stringify(threads.map((thread) => thread.key).toSorted());

export interface NewThreadSuggestionsInput {
  /** The physical project on the machine the thread would open on. */
  readonly project: Pick<EnvironmentProject, "environmentId" | "id" | "repositoryIdentity"> | null;
  /** Threads of any project; only this project's own are read. */
  readonly threads: ReadonlyArray<CombThread>;
  /** `owner/repo#number` of pull requests in the GitHub inbox, of any repository. */
  readonly inboxPullRequests: ReadonlyArray<string>;
}

/** The number in an `owner/repo#number` key when it belongs to `repo`. */
function pullRequestNumberIn(repo: string, key: string): number | null {
  const prefix = `${repo.toLowerCase()}#`;
  if (!key.toLowerCase().startsWith(prefix)) return null;
  const digits = key.slice(prefix.length);
  const number = Number(digits);
  return /^[1-9]\d*$/u.test(digits) && Number.isSafeInteger(number) ? number : null;
}

/** Keys do not say which pull request is open, so a thread counts only when all of its are. */
const openPullRequestKeys = (thread: CombThread): ReadonlyArray<string> =>
  thread.openPullRequests === thread.pullRequests ? thread.githubPrKeys : [];

function newestPullRequest(repo: string, keys: ReadonlyArray<string>): number | null {
  const numbers = keys.flatMap((key) => pullRequestNumberIn(repo, key) ?? []);
  return numbers.length === 0 ? null : Math.max(...numbers);
}

/** Suggestions for a new thread, which knows of no other thread, so each prompt stands alone. */
export function deriveNewThreadSuggestions(
  input: NewThreadSuggestionsInput,
): ReadonlyArray<FleetSuggestion> {
  const { project } = input;
  if (project === null) return [];
  const projectKey = `${project.environmentId}:${project.id}`;
  const threads = input.threads.filter(
    (thread) => thread.project.key === projectKey && shownState(thread) !== "settled",
  );
  const suggestions: RankedSuggestion[] = [];

  const repo = githubRepoOf(project);
  const number =
    repo === null
      ? null
      : (newestPullRequest(repo, input.inboxPullRequests) ??
        newestPullRequest(repo, threads.flatMap(openPullRequestKeys)));
  if (repo !== null && number !== null) {
    const pullRequest = `${repo}#${number}`;
    suggestions.push({
      id: `pull-request:${pullRequest.toLowerCase()}`,
      revision: pullRequest,
      label: `Review #${number}`,
      prompt: `Review ${pullRequest} and identify the most important follow-up.`,
      priority: 1,
    });
  }

  const failed = threads.filter((thread) => shownState(thread) === "failed");
  if (failed.length > 0) {
    suggestions.push({
      id: `failed:${projectKey}`,
      revision: keysRevision(failed),
      label: "Investigate failures",
      prompt:
        "Check this project's current build and test failures. Identify the cause before editing.",
      priority: 2,
    });
  }

  const working = threads.filter((thread) => shownState(thread) === "working");
  if (working.length > 0) {
    suggestions.push({
      id: `working:${projectKey}`,
      revision: keysRevision(working),
      label: "Check open changes",
      prompt: "Review the current branch and outstanding changes. Summarize what remains.",
      priority: 3,
    });
  }

  if (suggestions.length === 0) {
    suggestions.push({
      id: `next:${projectKey}`,
      revision: projectKey,
      label: "Summarize next task",
      prompt: "Read the project instructions and summarize the next useful task.",
      priority: 4,
    });
  }
  return rank(suggestions);
}

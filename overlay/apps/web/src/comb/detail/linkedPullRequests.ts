import type {
  ThreadPullRequestLink,
  ThreadPullRequestSnapshot,
} from "@t3tools/contracts/threadPullRequest";
import { threadPullRequestUpdatedAtMs } from "@t3tools/shared/threadPullRequests";

import type { CombPullRequestLinks } from "../host";
import type { CombThread } from "../types";

/** One pull request, with every thread of the picked projects that links it. */
export interface ProjectPullRequest {
  readonly key: string;
  readonly repository: string;
  readonly number: number;
  /** Null unless it is a web address, as a link can hold any text. */
  readonly url: string | null;
  /** Null until T3 Code has synced it. */
  readonly snapshot: ThreadPullRequestSnapshot | null;
  /** Never empty. The threads the user started come first, then the newest. */
  readonly threads: ReadonlyArray<CombThread>;
}

const syncedAt = ({ snapshot }: ThreadPullRequestLink) =>
  snapshot === null ? -1 : Date.parse(snapshot.syncedAt) || 0;

/** A link not synced yet was linked open, as `prSummaryOf` counts it too. */
const isDone = ({ snapshot }: ThreadPullRequestLink) =>
  snapshot !== null && snapshot.state !== "open";

/**
 * The pull requests linked to the threads of these projects, open ones first and then the newest.
 * Each thread holds its own copy of the state, so the copy synced last counts.
 */
export function projectPullRequests(
  threads: ReadonlyArray<CombThread>,
  linksOf: CombPullRequestLinks,
  projectKeys: ReadonlyArray<string>,
): ReadonlyArray<ProjectPullRequest> {
  const picked = new Set(projectKeys);
  const found = new Map<string, { link: ThreadPullRequestLink; threads: Set<CombThread> }>();
  for (const thread of threads) {
    if (!picked.has(thread.project.key)) continue;
    for (const link of linksOf.get(thread.key) ?? []) {
      const key = `${link.host}/${link.repository}#${link.number}`.toLowerCase();
      const entry = found.get(key);
      if (entry === undefined) {
        found.set(key, { link, threads: new Set([thread]) });
        continue;
      }
      entry.threads.add(thread);
      if (syncedAt(link) > syncedAt(entry.link)) entry.link = link;
    }
  }
  // Each date is read once, as a project can hold thousands.
  return [...found]
    .map(([key, entry]) => ({
      key,
      ...entry,
      isDone: isDone(entry.link),
      updatedAt: threadPullRequestUpdatedAtMs(entry.link),
    }))
    .sort(
      (a, b) =>
        Number(a.isDone) - Number(b.isDone) ||
        b.updatedAt - a.updatedAt ||
        b.link.number - a.link.number,
    )
    .map(({ key, link, threads: linked }) => ({
      key,
      repository: link.repository,
      number: link.number,
      url: /^https?:\/\//iu.test(link.url) ? link.url : null,
      snapshot: link.snapshot,
      threads: [...linked].toSorted(
        (a, b) =>
          Number(a.parentKey !== null) - Number(b.parentKey !== null) ||
          b.activityAt - a.activityAt,
      ),
    }));
}

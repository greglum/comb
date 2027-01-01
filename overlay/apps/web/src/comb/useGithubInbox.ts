import { type GithubInboxSnapshot, isInboxStale, parseGithubInbox } from "./detail/githubInbox";
import { type HiddenReason, hiddenReason } from "./detail/githubProfile";
import type { CombData } from "./host";
import { useSnapshotFile, useSnapshotFileSource } from "./useSnapshotFile";

const INBOX_PATH = "agent/github-inbox.json";
const POLL_INTERVAL_MS = 60_000;

export type GithubInboxState =
  | { readonly status: "hidden"; readonly reason: HiddenReason }
  | {
      readonly status: "ready";
      readonly items: GithubInboxSnapshot["items"];
      readonly hasMore: boolean;
      /** Null when no check has worked yet, so an empty list says nothing about GitHub. */
      readonly checkedAt: string | null;
      readonly stale: boolean;
      readonly staleReason: string | null;
      readonly refreshing: boolean;
      readonly refresh: () => Promise<void>;
    };

/**
 * Reads the collector's snapshot of unread GitHub notifications, for display only: its titles are
 * written by strangers, so they must never reach an agent prompt.
 */
export function useGithubInbox(
  data: Pick<CombData, "projects" | "now">,
  /** Whether Home is on screen, on any tab. Nothing is read while it is not. */
  active: boolean,
): GithubInboxState {
  const source = useSnapshotFileSource(data.projects, INBOX_PATH);
  const { stored, scope, refreshing, refresh } = useSnapshotFile(
    source,
    parseGithubInbox,
    POLL_INTERVAL_MS,
    active,
  );
  const snapshot = scope !== null && stored.scope === scope ? stored.snapshot : null;
  if (snapshot === null) return { status: "hidden", reason: hiddenReason(stored, scope) };
  return {
    status: "ready",
    items: snapshot.items,
    hasMore: snapshot.hasMore,
    checkedAt: snapshot.checkedAt,
    stale:
      stored.failed ||
      snapshot.staleReason !== null ||
      isInboxStale(snapshot.checkedAt, snapshot.pollIntervalSec, data.now),
    staleReason: snapshot.staleReason,
    refreshing,
    refresh,
  };
}

import { parseGithubProfile, type ProfileView, viewStoredProfile } from "./detail/githubProfile";
import type { CombData } from "./host";
import { type SnapshotFileSource, useSnapshotFile, useSnapshotFileSource } from "./useSnapshotFile";

const PROFILE_PATH = "agent/github-profile.json";
const POLL_INTERVAL_MS = 5 * 60_000;

export type GithubProfileState =
  | Extract<ProfileView, { readonly status: "hidden" }>
  | (Extract<ProfileView, { readonly status: "ready" }> & {
      readonly refreshing: boolean;
      readonly refresh: () => Promise<void>;
    });

export type ProfileFileSource = SnapshotFileSource;

export function useProfileFile(
  source: ProfileFileSource,
  nowMs: number,
  active: boolean,
): GithubProfileState {
  const { stored, scope, refreshing, refresh } = useSnapshotFile(
    source,
    parseGithubProfile,
    POLL_INTERVAL_MS,
    active,
  );
  const view = viewStoredProfile(stored, scope, nowMs);
  return view.status === "hidden" ? view : { ...view, refreshing, refresh };
}

/** Reads the collector's snapshot for display only. It never reaches a prompt or telemetry. */
export function useGithubProfile(
  data: Pick<CombData, "projects" | "now">,
  /** Whether the Overview tab is on screen. Nothing is read while it is not. */
  active: boolean,
): GithubProfileState {
  const source = useSnapshotFileSource(data.projects, PROFILE_PATH);
  return useProfileFile(source, data.now, active);
}

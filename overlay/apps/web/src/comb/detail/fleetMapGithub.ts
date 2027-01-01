import type { GithubInboxState } from "../useGithubInbox";
import type {
  FleetMapGithubSignals,
  MapGithubAlert,
  MapScene,
  ProjectGithubSummary,
  ThreadGithubSignal,
} from "./fleetMapTypes";
import { type GithubInboxItem, reasonLabel, safeInboxUrl } from "./githubInbox";

/** Longer than the inbox's own chips. A notification never says whether CI passed or failed. */
const REASON_TEXT: ReadonlyMap<string, string> = new Map([
  ["review_requested", "Review requested"],
  ["assign", "Assigned"],
  ["mention", "Mentioned"],
  ["team_mention", "Team mentioned"],
  ["ci_activity", "CI activity"],
  ["author", "Your thread"],
  ["comment", "Commented"],
  ["state_change", "State changed"],
]);

const toAlert = ({
  id,
  repo,
  kind,
  number,
  title,
  reason,
  htmlUrl,
}: GithubInboxItem): MapGithubAlert => ({
  id,
  kind,
  number,
  title,
  reasonText: REASON_TEXT.get(reason) ?? reasonLabel(reason),
  url: safeInboxUrl(htmlUrl, repo, number),
});

type AlertIndex = Map<string, MapGithubAlert[]>;

function append(index: AlertIndex, key: string, alert: MapGithubAlert): void {
  const alerts = index.get(key);
  if (alerts === undefined) index.set(key, [alert]);
  else alerts.push(alert);
}

/** The alerts under any of the keys, each once, in the order of the keys. */
const alertsFor = (index: AlertIndex, keys: readonly string[]): readonly MapGithubAlert[] => [
  ...new Map(
    keys.flatMap((key) => index.get(key.toLowerCase()) ?? []).map((alert) => [alert.id, alert]),
  ).values(),
];

interface ProjectTally {
  repo: string | null;
  threadsWithOpenPrs: number;
  threadsWithMergedPrs: number;
  readonly prKeys: Set<string>;
  readonly alerts: Map<string, MapGithubAlert>;
}

/**
 * What GitHub says about the threads on the map. `byThreadKey` is keyed by `CombThread.key`,
 * `byProjectKey` by `CombThread.project.key`, and `markedNodeIds` holds node ids.
 *
 * An alert reaches a thread only through a pull request or issue that the thread links to. The
 * others of a repository reach its projects and no thread.
 */
export function projectFleetMapGithub(
  scene: Pick<MapScene, "nodes">,
  githubInbox?: GithubInboxState,
): FleetMapGithubSignals {
  const inbox = githubInbox?.status === "ready" ? githubInbox : null;
  const stale = inbox !== null && (inbox.stale || inbox.staleReason !== null);
  const byPr: AlertIndex = new Map();
  const byIssue: AlertIndex = new Map();
  const byRepo: AlertIndex = new Map();
  for (const item of inbox?.items ?? []) {
    const alert = toAlert(item);
    const repo = item.repo.toLowerCase();
    append(byRepo, repo, alert);
    // Issues and pull requests share their numbers, so each kind only matches its own links.
    if (item.number === null) continue;
    if (item.kind === "PullRequest") append(byPr, `${repo}#${item.number}`, alert);
    else if (item.kind === "Issue") append(byIssue, `${repo}#${item.number}`, alert);
  }

  const byThreadKey = new Map<string, ThreadGithubSignal>();
  const markedNodeIds = new Set<string>();
  const tallies = new Map<string, ProjectTally>();
  for (const { id, kind, thread, context } of scene.nodes) {
    if (kind !== "thread" || thread === null) continue;
    const { prSummary, githubPrKeys } = thread;
    const openPrs = prSummary?.open ?? thread.openPullRequests ?? 0;
    const mergedPrs = prSummary?.merged ?? 0;
    const alerts = [
      ...alertsFor(byPr, githubPrKeys),
      ...alertsFor(byIssue, thread.githubIssueKeys),
    ];
    const hasActiveSignal = openPrs > 0 || alerts.length > 0;
    byThreadKey.set(thread.key, {
      openPrs,
      mergedPrs,
      alerts,
      hasActiveSignal,
    });
    if (hasActiveSignal) markedNodeIds.add(id);

    // A context thread is only here for its children, and the filters left it out.
    if (context) continue;
    let tally = tallies.get(thread.project.key);
    if (tally === undefined) {
      tally = {
        repo: null,
        threadsWithOpenPrs: 0,
        threadsWithMergedPrs: 0,
        prKeys: new Set(),
        alerts: new Map(),
      };
      tallies.set(thread.project.key, tally);
    }
    tally.repo ??= thread.repo;
    if (openPrs > 0) tally.threadsWithOpenPrs += 1;
    if (mergedPrs > 0) tally.threadsWithMergedPrs += 1;
    for (const key of githubPrKeys) tally.prKeys.add(key.toLowerCase());
    for (const alert of alerts) tally.alerts.set(alert.id, alert);
  }

  const byProjectKey = new Map<string, ProjectGithubSummary>();
  for (const [key, { repo, prKeys, alerts, ...counts }] of tallies) {
    // The ones that a thread links to stay first.
    for (const alert of alertsFor(byRepo, repo === null ? [] : [repo])) alerts.set(alert.id, alert);
    byProjectKey.set(key, {
      ...counts,
      distinctPrCount: prKeys.size,
      alerts: [...alerts.values()],
      stale,
    });
  }
  return { byThreadKey, byProjectKey, markedNodeIds };
}

/** Whether both would mark the same nodes. None at all is the same as an empty set. */
export function sameNodeIdSet(
  a: ReadonlySet<string> | undefined,
  b: ReadonlySet<string> | undefined,
): boolean {
  if (a === b) return true;
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  if (a === undefined || b === undefined) return true;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

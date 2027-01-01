/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
/**
 * The only file in Comb that knows where T3 Code keeps thread data. An upstream rename is
 * fixed here, so the rest of Comb survives a nightly unchanged.
 */
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { threadLimitNoticeResetAt } from "@t3tools/client-runtime/state/thread-execution";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { sortPinnedThreadsByOrderKey } from "@t3tools/client-runtime/state/thread-sort";
import {
  effectiveSnoozed,
  hasUnseenPermissionDenial,
  hasUnseenRunFailure,
  isThreadWokeUnseen,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";

import { getDisplayModelName } from "../components/chat/providerIconUtils";
import { useSnoozeWakeClock } from "../components/Sidebar.logic";
import { environmentCatalog } from "../connection/catalog";
import { useNowMinute } from "../hooks/useNowMinute";
import {
  deriveProviderEntriesByEnvironment,
  isProviderInstancePickerReady,
  type ProviderInstanceEntry,
} from "../providerInstances";
import {
  useAllEnvironmentShellsBootstrapped,
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadShells,
} from "../state/entities";
import {
  useEnvironmentMachines,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { isSafeGithubRepo, verifiedGithubRepo } from "./detail/githubInbox";
import { NO_PROJECT_LABEL } from "./labels";
import { assignMachineColorSlots } from "./outline/machineTone";
import type {
  CombAccount,
  CombAttentionReason,
  CombCounts,
  CombFacet,
  CombMachine,
  CombPrChecksState,
  CombPrSummary,
  CombState,
  CombThread,
} from "./types";

export type CombProviderEntries = ReadonlyMap<string, ReadonlyMap<string, ProviderInstanceEntry>>;

type CombProjectInfo = Pick<EnvironmentProject, "title" | "repositoryIdentity">;

/** Only the threads that have any. */
export type CombPullRequestLinks = ReadonlyMap<string, ReadonlyArray<ThreadPullRequestLink>>;

export interface CombData {
  readonly threads: ReadonlyArray<CombThread>;
  readonly projects: ReturnType<typeof useProjects>;
  /** Projects by `${environmentId}:${projectId}`, the key `CombThread.project` carries. */
  readonly projectsByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly providers: CombProviderEntries;
  /** Every account that can take work now, with or without threads. */
  readonly availableAccounts?: ReadonlyArray<CombAccount>;
  /** Every machine in the catalog by environment id, connected or not. */
  readonly machines?: ReadonlyMap<string, CombMachine>;
  /** Whether the catalog has two or more machines, so that naming one tells the user something. */
  readonly multiMachine?: boolean;
  /**
   * Reads the visible pull request links by thread key. Their titles and repositories are private:
   * draw them, and never put them in a prompt, a notification or anything stored. So they are not
   * on `CombThread`, and they cost nothing until someone asks.
   */
  readonly readPullRequestLinks?: () => CombPullRequestLinks;
  /** False until every environment has sent its first thread list. */
  readonly ready: boolean;
  /** The current minute as epoch ms. */
  readonly now: number;
}

/** A completion, failure, blocked call or snooze wake since the last visit. */
function hasNews(shell: EnvironmentThreadShell, now: string): boolean {
  return (
    hasUnseenCompletion(shell) ||
    hasUnseenRunFailure(shell) ||
    hasUnseenPermissionDenial(shell) ||
    // Older servers send no visits, so a wake there could never be marked read.
    (shell.lastVisitedAt !== undefined &&
      isThreadWokeUnseen({
        wokeAt: threadWokeAt(shell, { now }),
        settled: shell.settledOverride === "settled",
        lastVisitedAt: shell.lastVisitedAt,
        latestRunCompletedAt: shell.latestRun?.completedAt ?? null,
      }))
  );
}

/** Null unless the thread needs the user or failed, whatever is still pending on it. */
function attentionReasonOf(state: CombState, status: ThreadListStatus): CombAttentionReason | null {
  if (state === "failed") return status === "limited" ? "limit" : "error";
  if (state !== "needsYou") return null;
  switch (status) {
    case "approval":
      return "approval";
    case "input":
      return "question";
    case "action":
      return "action";
    default:
      return "request";
  }
}

/** Read only for a thread that has stopped, so streaming text never repaints a list. */
function noteOf(shell: EnvironmentThreadShell, reason: CombAttentionReason | null) {
  switch (reason) {
    case null:
      return null;
    case "approval":
      return "Wants your approval";
    case "question":
      return "Asked you a question";
    case "action":
      return "Needs you to do something";
    case "request":
      return "Sent you a request";
    case "limit":
      return "Usage limit reached";
    case "error":
      return (
        shell.source.lastError?.split("\n", 1)[0]?.trim().slice(0, 160) || "Stopped with an error"
      );
  }
}

/** Like the sidebar, which shelves a snoozed or settled thread whatever it is doing. */
function combState(
  shell: EnvironmentThreadShell,
  status: ThreadListStatus,
  now: string,
): CombState {
  if (effectiveSnoozed(shell, { now })) return "snoozed";
  if (shell.settledOverride === "settled") return "settled";
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "request":
      return "needsYou";
    case "preparing":
    case "working":
    case "waiting":
    // Only a busy thread follows its connection.
    case "connecting":
    case "reconnecting":
    case "offline":
      return "working";
    case "failed":
    case "limited":
      return "failed";
    case "ready":
      return hasNews(shell, now) ? "unread" : "quiet";
  }
}

const shellKey = (shell: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id));

/** A task delegated to another machine; one whose parent is gone is listed by itself. */
const isRemoteTask = (shell: EnvironmentThreadShell, delegated: ReadonlySet<string>) =>
  isListedThreadLineage(shell.lineage) &&
  shell.delegatedFrom != null &&
  delegated.has(shellKey(shell));

/** The thread this one works for. A regular fork stands on its own in the thread list. */
function parentKeyOf(shell: EnvironmentThreadShell, delegated: ReadonlySet<string>): string | null {
  const { lineage, environmentId, delegatedFrom } = shell;
  if (!isListedThreadLineage(lineage)) {
    return scopedThreadKey(
      scopeThreadRef(environmentId, lineage.parentThreadId ?? lineage.rootThreadId),
    );
  }
  return delegatedFrom != null && isRemoteTask(shell, delegated)
    ? scopedThreadKey(scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId))
    : null;
}

const time = (value: string | null | undefined): number => {
  const parsed = Date.parse(value ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
};

const ISSUE_NUMBER_PATTERN = /^[1-9]\d*$/u;

/** Other hosts can share a repository path and number, so only github.com links count. */
const githubPrKeysOf = (
  links: ReturnType<typeof visibleThreadPullRequests>,
): ReadonlyArray<string> => [
  ...new Set(
    links
      .filter(
        (link) => link.host.toLowerCase() === "github.com" && isSafeGithubRepo(link.repository),
      )
      .map((link) => `${link.repository}#${link.number}`.toLowerCase()),
  ),
];

/** Reads only the identity fields; a title, display key or URL may name another issue. */
const githubIssueKeysOf = (
  links: NonNullable<EnvironmentThreadShell["issues"]>,
): ReadonlyArray<string> => [
  ...new Set(
    links
      .filter(
        (link) =>
          link.tracker === "github" &&
          link.host.toLowerCase() === "github.com" &&
          isSafeGithubRepo(link.scope) &&
          ISSUE_NUMBER_PATTERN.test(link.key) &&
          Number.isSafeInteger(Number(link.key)),
      )
      .map((link) => `${link.scope}#${link.key}`.toLowerCase()),
  ),
];

/** One open pull request with unknown checks is enough to keep the rest from reading as passing. */
function checksOf(states: ReadonlySet<CombPrChecksState | null>): CombPrChecksState | null {
  if (states.has("failing")) return "failing";
  if (states.has("pending")) return "pending";
  return states.has("passing") && !states.has(null) ? "passing" : null;
}

function prSummaryOf(links: ReturnType<typeof visibleThreadPullRequests>): CombPrSummary {
  const summary = { open: 0, draft: 0, merged: 0, closed: 0, total: links.length };
  const openChecks = new Set<CombPrChecksState | null>();
  for (const { snapshot } of links) {
    // A link not synced yet has no snapshot; it was linked open, so it counts as open.
    const state = snapshot?.state ?? "open";
    summary[state] += 1;
    if (state !== "open") continue;
    if (snapshot?.isDraft === true) summary.draft += 1;
    openChecks.add(snapshot?.checksState ?? null);
  }
  return { ...summary, checks: checksOf(openChecks) };
}

function providerFacet(driver: ProviderDriverKind | undefined, instanceId: string): CombFacet {
  const label = (driver === undefined ? undefined : PROVIDER_DISPLAY_NAMES[driver]) ?? driver;
  return { key: driver ?? instanceId, label: label ?? instanceId };
}

/** The provider whose icon stands for a filter value. None when accounts of one kind look different. */
export function facetProvider(
  providers: CombProviderEntries | undefined,
  dimension: string,
  key: string,
): ProviderInstanceEntry | undefined {
  for (const [environmentId, entries] of providers ?? []) {
    if (dimension === "account" && key.startsWith(`${environmentId}:`)) {
      const entry = entries.get(key.slice(environmentId.length + 1));
      if (entry !== undefined) return entry;
    }
    // Custom endpoints and registry agents share a kind, not a look.
    if (dimension === "provider" && key !== "openaiCompatible" && key !== "acpRegistry") {
      for (const entry of entries.values()) if (entry.driverKind === key) return entry;
    }
  }
  return undefined;
}

export function combAccounts(
  providers: CombProviderEntries,
  environmentLabels: ReadonlyMap<string, string>,
): ReadonlyArray<CombAccount> {
  return [...providers].flatMap(([environmentId, entries]) =>
    [...entries.values()].filter(isProviderInstancePickerReady).map((entry) => ({
      key: `${environmentId}:${entry.instanceId}`,
      label: entry.displayName,
      provider: providerFacet(entry.driverKind, entry.instanceId),
      environment: {
        key: environmentId,
        label: environmentLabels.get(environmentId) ?? environmentId,
      },
      instanceId: entry.instanceId,
    })),
  );
}

/** Every machine in the catalog. One whose kind is not known is a server, as in the app sidebar. */
export function combMachines(input: {
  readonly environmentLabels: ReadonlyMap<string, string>;
  readonly kinds: ReadonlyMap<string, EnvironmentMachineKind>;
  readonly localEnvironmentId: string | null;
}): ReadonlyMap<string, CombMachine> {
  const { environmentLabels, kinds, localEnvironmentId } = input;
  const slots = assignMachineColorSlots([...environmentLabels.keys()], localEnvironmentId);
  return new Map(
    [...environmentLabels].map(([key, label]) => [
      key,
      {
        key,
        label,
        kind: kinds.get(key) ?? "server",
        isLocal: key === localEnvironmentId,
        colorSlot: slots.get(key)!,
      },
    ]),
  );
}

export function combThreads(input: {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  /** Keys of threads that work for a thread on another machine. */
  readonly delegated: ReadonlySet<string>;
  /** By `${environmentId}:${projectId}`. */
  readonly projects: ReadonlyMap<string, CombProjectInfo>;
  readonly environmentLabels: ReadonlyMap<string, string>;
  readonly providers: CombProviderEntries;
  readonly now: string;
}): ReadonlyArray<CombThread> {
  const byKey = new Map(input.shells.map((shell) => [shellKey(shell), shell] as const));
  // One lookup table per provider instance, instead of scanning its models for every thread.
  const modelsByInstance = new Map<string, ReadonlyMap<string, ServerProviderModel>>();
  const modelOf = (shell: EnvironmentThreadShell) => {
    const entry = input.providers.get(shell.environmentId)?.get(shell.providerInstanceId);
    if (entry === undefined) return undefined;
    const instanceKey = `${shell.environmentId}:${shell.providerInstanceId}`;
    let bySlug = modelsByInstance.get(instanceKey);
    if (bySlug === undefined) {
      bySlug = new Map(entry.models.map((model) => [model.slug, model] as const));
      modelsByInstance.set(instanceKey, bySlug);
    }
    return bySlug.get(shell.modelSelection.model);
  };
  const nowMs = time(input.now);
  const pinRanks = new Map(
    sortPinnedThreadsByOrderKey(input.shells.filter((shell) => shell.pinnedAt !== null)).map(
      (shell, rank) => [shellKey(shell), rank] as const,
    ),
  );
  /** Climbs to the listed thread. A fork's lineage names the thread it was forked from as root. */
  const rootKeyOf = (shell: EnvironmentThreadShell): string => {
    let current = shell;
    for (let depth = 0; depth < 20; depth += 1) {
      const parentKey = parentKeyOf(current, input.delegated);
      if (parentKey === null) break;
      const parent = byKey.get(parentKey);
      if (parent === undefined) {
        // The thread in between is not loaded, but the lineage still names the top one.
        return isListedThreadLineage(current.lineage)
          ? parentKey
          : scopedThreadKey(scopeThreadRef(current.environmentId, current.lineage.rootThreadId));
      }
      current = parent;
    }
    return shellKey(current);
  };
  return input.shells.map((shell): CombThread => {
    const { environmentId } = shell;
    const key = shellKey(shell);
    const status = resolveThreadListRowStatus(shell);
    const state = combState(shell, status, input.now);
    const attentionReason = attentionReasonOf(state, status);
    const entry = input.providers.get(environmentId)?.get(shell.providerInstanceId);
    const model = modelOf(shell);
    const run = shell.latestRun;
    const pullRequests = visibleThreadPullRequests(shell.pullRequests);
    const prSummary = prSummaryOf(pullRequests);
    const projectKey = `${environmentId}:${shell.projectId}`;
    const project = input.projects.get(projectKey);
    return {
      key,
      ref: scopeThreadRef(environmentId, shell.id),
      title: shell.title,
      state,
      unread: hasNews(shell, input.now),
      project: {
        key: projectKey,
        label: project?.title ?? NO_PROJECT_LABEL,
      },
      repo: verifiedGithubRepo(project),
      environment: {
        key: environmentId,
        label: input.environmentLabels.get(environmentId) ?? environmentId,
      },
      provider: providerFacet(entry?.driverKind, shell.providerInstanceId),
      account: {
        key: `${environmentId}:${shell.providerInstanceId}`,
        label: entry?.displayName ?? shell.providerInstanceId,
      },
      model: {
        key: shell.modelSelection.model,
        label: model ? getDisplayModelName(model) : shell.modelSelection.model,
      },
      group: shell.group
        ? { key: `${environmentId}:${shell.group.id}`, label: shell.group.name }
        : null,
      branch: shell.branch,
      tags: shell.source.tags ?? [],
      parentKey: parentKeyOf(shell, input.delegated),
      rootKey: rootKeyOf(shell),
      isSubagent:
        shell.lineage.relationshipToParent === "subagent" || isRemoteTask(shell, input.delegated),
      runningSubagents: shell.runningSubagentCount ?? 0,
      pullRequests: pullRequests.length,
      openPullRequests: prSummary.open,
      prSummary,
      githubPrKeys: githubPrKeysOf(pullRequests),
      // Older servers send no issues.
      githubIssueKeys: githubIssueKeysOf(shell.issues ?? []),
      pinned: shell.pinnedAt !== null,
      pinRank: pinRanks.get(key) ?? null,
      askedAt: time(shell.latestUserMessageAt ?? shell.createdAt),
      activityAt: Math.max(
        time(shell.latestUserMessageAt),
        time(run?.completedAt),
        time(run?.startedAt),
        time(shell.createdAt),
      ),
      workingSince:
        state === "working"
          ? time(
              resolveThreadWorkingStartedAt({ latestRun: shell.latestRun, runtime: shell.runtime }),
            ) || null
          : null,
      snoozedUntil: state === "snoozed" ? time(shell.snoozedUntil) : null,
      limitResetAt:
        state === "failed" && status === "limited" ? threadLimitNoticeResetAt(shell, nowMs) : null,
      // The runtime and not `status`, which a pending request outranks.
      limitStopped:
        state !== "settled" &&
        shell.runtime?.status === "failed" &&
        shell.runtime.lastErrorClass === "usage_limit",
      attentionReason,
      note: noteOf(shell, attentionReason),
    };
  });
}

export function combPullRequestLinks(
  shells: ReadonlyArray<EnvironmentThreadShell>,
): CombPullRequestLinks {
  const links = new Map<string, ReadonlyArray<ThreadPullRequestLink>>();
  for (const shell of shells) {
    const visible = visibleThreadPullRequests(shell.pullRequests);
    if (visible.length > 0) links.set(shellKey(shell), visible);
  }
  return links;
}

/** What the app's own thread list shows, plus the threads that work for one of them. */
function combShells(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  delegated: ReadonlySet<string>,
): ReadonlyArray<EnvironmentThreadShell> {
  const listed = new Set(
    filterVisibleThreadListThreads(shells, { delegatedUnderParent: delegated }),
  );
  return shells.filter(
    (shell) =>
      listed.has(shell) || (parentKeyOf(shell, delegated) !== null && shell.archivedAt === null),
  );
}

/**
 * How many listed threads are in each state, for the sidebar, which never leaves the screen. It
 * follows snooze wakes only, so the sidebar does not rescan every thread each minute.
 */
export function useCombCounts(): CombCounts {
  const shells = useQuietThreadShells();
  const delegated = useDelegatedUnderParent();
  const wake = useSnoozeWakeClock(shells);
  const now = new Date(wake).toISOString();
  const counts: Record<CombState, number> = {
    needsYou: 0,
    failed: 0,
    unread: 0,
    working: 0,
    quiet: 0,
    snoozed: 0,
    settled: 0,
  };
  // Children are never counted, so only the listed threads matter here.
  for (const shell of filterVisibleThreadListThreads(shells, { delegatedUnderParent: delegated })) {
    if (parentKeyOf(shell, delegated) === null) {
      counts[combState(shell, resolveThreadListRowStatus(shell), now)] += 1;
    }
  }
  return counts;
}

/** Everything Comb draws, held through streaming ticks so a busy thread does not repaint it. */
export function useCombData(): CombData {
  const allShells = useQuietThreadShells();
  const delegated = useDelegatedUnderParent();
  const nowMinute = useNowMinute();
  // The minute alone would leave a thread asleep for up to a minute after its wake time.
  const wake = useSnoozeWakeClock(allShells);
  const projects = useProjects();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const machineKinds = useEnvironmentMachines();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const ready = useAllEnvironmentShellsBootstrapped();

  const minute = Date.parse(`${nowMinute}:00.000Z`);
  const now = new Date(Math.max(minute, wake)).toISOString();
  const shells = combShells(allShells, delegated);
  const providers = deriveProviderEntriesByEnvironment(providersByEnvironment);
  const projectsByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const environmentLabels = new Map(
    [...catalog.entries].map(
      ([environmentId, entry]) => [environmentId as string, entry.target.label] as const,
    ),
  );
  const machines = combMachines({ environmentLabels, kinds: machineKinds, localEnvironmentId });
  return {
    threads: combThreads({
      shells,
      delegated,
      projects: projectsByKey,
      environmentLabels,
      providers,
      now,
    }),
    projects,
    projectsByKey,
    providers,
    availableAccounts: combAccounts(providers, environmentLabels),
    machines,
    multiMachine: machines.size >= 2,
    readPullRequestLinks: () => combPullRequestLinks(shells),
    ready,
    now: minute,
  };
}

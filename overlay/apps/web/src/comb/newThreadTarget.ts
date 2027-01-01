/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
/**
 * Where a new thread opens and on which account. Everything here is decided from what is passed
 * in, so a button can show its target before it is pressed.
 */
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";

import {
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
} from "../providerInstances";
import { resolveReadyProviders, type FleetServerConfig } from "./fleetProviders";
import { isPinnedGroup } from "./cuts";
import type { CombData } from "./host";
import type { OutlineRow } from "./outline/rows";
import type { CombAccount, CombCut, CombDimension, CombGroup, CombThread } from "./types";

export type ComposeTriggerSource =
  | {
      readonly kind: "explicit-project";
      /** `${environmentId}:${projectId}`, as in `CombThread.project`. */
      readonly projectKey: string;
      /** Keeps the thread on this project's machine. */
      readonly manualEnvironment?: boolean;
      /** Pins one account on this project's machine, over any account filter. */
      readonly accountKey?: string;
    }
  | { readonly kind: "explicit-account"; readonly accountKey: string }
  /** A named thread group. The threads in no group are not one. */
  | { readonly kind: "explicit-group"; readonly group: CombGroup }
  /** A thread and its subagents. Opens an ordinary thread in their project, not a child. */
  | { readonly kind: "explicit-family"; readonly group: CombGroup }
  | { readonly kind: "explicit-thread"; readonly thread: CombThread }
  | {
      readonly kind: "contextual";
      /** Without it the cursor is only where the user last was, so it says nothing. */
      readonly outlineOwnsFocus: boolean;
      readonly cursorRow: OutlineRow | null;
      readonly openThread: CombThread | null;
    };

export interface DirectComposeTarget {
  readonly kind: "direct";
  readonly projectRef: ScopedProjectRef;
  readonly projectLabel: string;
  readonly account?: CombAccount;
  readonly group?: ThreadGroup;
  /** Keeps the draft on the machine `projectRef` names. */
  readonly manualEnvironment: boolean;
  readonly tooltip: string;
}

export type ResolvedComposeTarget =
  | DirectComposeTarget
  | {
      readonly kind: "pick-project-for-account";
      readonly account: CombAccount;
      readonly projects: ReadonlyArray<EnvironmentProject>;
      readonly tooltip: string;
    }
  | { readonly kind: "palette"; readonly tooltip: string }
  | { readonly kind: "unavailable"; readonly reason: string; readonly tooltip: string };

export interface ResolveNewThreadTargetInput {
  readonly source: ComposeTriggerSource;
  readonly data: Pick<
    CombData,
    "threads" | "projects" | "projectsByKey" | "providers" | "availableAccounts"
  >;
  readonly cut: Pick<CombCut, "filters">;
  readonly defaultProjectRef: ScopedProjectRef | null;
  /** Orders the project picker for an explicit source; a contextual one carries its own. */
  readonly openThread?: CombThread | null;
}

/** The key `cuts.ts` gives the threads that have no value in a dimension. */
const NONE_KEY = "~none";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const projectKeyOf = (project: EnvironmentProject) => `${project.environmentId}:${project.id}`;
const refOf = (project: EnvironmentProject) => scopeProjectRef(project.environmentId, project.id);
const unavailable = (reason: string): ResolvedComposeTarget => ({
  kind: "unavailable",
  reason,
  tooltip: reason,
});

/** The one key a dimension is narrowed to. Null for none, or for a choice of several. */
function onlyFilterKey(cut: Pick<CombCut, "filters">, dimension: CombDimension): string | null {
  const active = cut.filters.filter(
    (filter) => filter.dimension === dimension && filter.keys.length > 0,
  );
  const keys = active[0]?.keys ?? [];
  return active.length === 1 && keys.length === 1 ? keys[0]! : null;
}

function directTarget(
  project: EnvironmentProject,
  options: {
    readonly account?: CombAccount | null;
    readonly group?: ThreadGroup;
    readonly manualEnvironment?: boolean;
  } = {},
): DirectComposeTarget {
  const { account, group } = options;
  const onAccount = account ? ` · ${account.label}` : "";
  return {
    kind: "direct",
    projectRef: refOf(project),
    projectLabel: project.title,
    ...(account ? { account } : {}),
    ...(group ? { group } : {}),
    // An account lives on one machine, so its thread cannot move to another.
    manualEnvironment: account ? true : (options.manualEnvironment ?? false),
    tooltip: group
      ? `New thread in ${group.name} (${project.title})${onAccount}`
      : `New thread in ${project.title}${onAccount} (N)`,
  };
}

/** The target for a project picked from `pick-project-for-account`. */
export function accountProjectTarget(
  account: CombAccount,
  project: EnvironmentProject,
): DirectComposeTarget {
  return directTarget(project, { account });
}

/** `label` names an account that cannot be used, when there is one. */
function resolveAccount(
  data: ResolveNewThreadTargetInput["data"],
  accountKey: string,
  sample: CombThread | undefined,
): { readonly account: CombAccount } | { readonly label: string } {
  const listed = data.availableAccounts?.find((account) => account.key === accountKey);
  if (listed) return { account: listed };
  const known = sample ?? data.threads.find((thread) => thread.account.key === accountKey);
  for (const [environmentId, entries] of data.providers) {
    for (const entry of entries.values()) {
      if (`${environmentId}:${entry.instanceId}` !== accountKey) continue;
      if (!isProviderInstancePickerReady(entry)) return { label: entry.displayName };
      return {
        account: {
          key: accountKey,
          label: entry.displayName,
          provider: known?.provider ?? { key: entry.driverKind, label: entry.displayName },
          environment: known?.environment ?? { key: environmentId, label: environmentId },
          instanceId: entry.instanceId,
        },
      };
    }
  }
  return { label: known?.account.label ?? "This account" };
}

export function resolveNewThreadTarget(input: ResolveNewThreadTargetInput): ResolvedComposeTarget {
  const { source, data, cut, defaultProjectRef } = input;
  const liveProject = (key: string | null | undefined): EnvironmentProject | null => {
    const project = key == null ? undefined : data.projectsByKey.get(key);
    return project !== undefined && project.archivedAt == null ? project : null;
  };
  const openThread = source.kind === "contextual" ? source.openThread : (input.openThread ?? null);
  const cursorRow =
    source.kind === "contextual" && source.outlineOwnsFocus ? source.cursorRow : null;
  // Pinned carries the cut's dimension, but its key names no project or account.
  const cursorGroup =
    cursorRow?.kind === "group" && !isPinnedGroup(cursorRow.group) ? cursorRow.group : null;
  const filteredProject = liveProject(onlyFilterKey(cut, "project"));
  const openProject = liveProject(openThread?.project.key);
  const defaultProject = liveProject(
    defaultProjectRef && `${defaultProjectRef.environmentId}:${defaultProjectRef.projectId}`,
  );

  const cursorAccount = cursorGroup?.dimension === "account" ? cursorGroup : null;
  const accountKey =
    source.kind === "explicit-account"
      ? source.accountKey
      : source.kind === "explicit-project" && source.accountKey !== undefined
        ? source.accountKey
        : (cursorAccount?.key ?? onlyFilterKey(cut, "account"));
  let account: CombAccount | null = null;
  if (accountKey !== null) {
    const resolved = resolveAccount(data, accountKey, cursorAccount?.sample);
    if (!("account" in resolved)) return unavailable(`${resolved.label} is not available`);
    account = resolved.account;
  }
  const isOnAccountMachine = (project: EnvironmentProject) =>
    account === null || project.environmentId === account.environment.key;

  /** A project the user named. It never gives way to another, nor drops the account. */
  const named = (
    project: EnvironmentProject | null,
    options: { readonly group?: ThreadGroup; readonly manualEnvironment?: boolean } = {},
  ): ResolvedComposeTarget => {
    if (project === null) return unavailable("This project is not available");
    if (!isOnAccountMachine(project)) {
      return unavailable(`${account?.label} is not in the environment with ${project.title}`);
    }
    return directTarget(project, { ...options, account });
  };

  switch (source.kind) {
    case "explicit-project":
      return named(liveProject(source.projectKey), {
        manualEnvironment: source.manualEnvironment ?? false,
      });
    case "explicit-thread":
      return named(liveProject(source.thread.project.key));
    case "explicit-family": {
      const { group } = source;
      if (group.key === NONE_KEY) return unavailable("These threads are on their own");
      // The list can hide a member that is in another project.
      const members = [
        ...group.threads,
        ...data.threads.filter((thread) => thread.rootKey === group.key),
      ];
      const projectKeys = new Set(members.map((thread) => thread.project.key));
      if (projectKeys.size !== 1) {
        return unavailable("These threads are in more than one project");
      }
      return named(liveProject([...projectKeys][0]));
    }
    case "explicit-group": {
      const { key, sample, threads } = source.group;
      if (key === NONE_KEY || sample.group === null) return unavailable("Not a thread group");
      // `source.group.label` can carry the machine's name, which is not part of the group's.
      const group: ThreadGroup = {
        id: sample.group.key.slice(sample.environment.key.length + 1),
        name: sample.group.label,
      };
      const members = [...new Set(threads.map((thread) => thread.project.key))]
        .map(liveProject)
        .filter((project) => project !== null);
      if (members.length === 0) return unavailable("No project in this group is available");
      const eligible = members.filter(isOnAccountMachine);
      const preferred = [filteredProject, openProject, defaultProject].find(
        (project) => project !== null && eligible.includes(project),
      );
      return named(preferred ?? eligible[0] ?? members[0]!, { group });
    }
    case "explicit-account":
    case "contextual":
      break;
  }

  const cursorProject = liveProject(
    cursorRow?.kind === "thread"
      ? cursorRow.thread.project.key
      : cursorGroup?.dimension === "project"
        ? cursorGroup.key
        : null,
  );

  if (account !== null) {
    const chosen = [cursorProject, filteredProject].find(
      (project) => project !== null && isOnAccountMachine(project),
    );
    if (chosen) return directTarget(chosen, { account });
    const eligible = data.projects.filter(
      (project) => project.archivedAt == null && isOnAccountMachine(project),
    );
    if (eligible.length === 0) return unavailable("No projects in this environment");
    if (eligible.length === 1) return directTarget(eligible[0]!, { account });
    const first = [openProject, defaultProject].flatMap((project) =>
      project === null ? [] : [projectKeyOf(project)],
    );
    const rank = (project: EnvironmentProject) => {
      const index = first.indexOf(projectKeyOf(project));
      return index < 0 ? first.length : index;
    };
    return {
      kind: "pick-project-for-account",
      account,
      projects: eligible.toSorted(
        (a, b) => rank(a) - rank(b) || collator.compare(a.title, b.title),
      ),
      tooltip: `New thread using ${account.label}…`,
    };
  }

  const project = cursorProject ?? filteredProject ?? openProject ?? defaultProject;
  return project === null ? { kind: "palette", tooltip: "New thread… (N)" } : directTarget(project);
}

/**
 * The model a new thread on `account` starts with. An account that is gone, or has no model Comb
 * may use, is an error and never another account. Without `config`, the machine's own settings
 * and project overrides are not checked.
 */
export function resolveAccountModelSelection(
  account: CombAccount,
  projectId: ProjectId,
  data: Pick<CombData, "providers" | "now">,
  config: {
    readonly serverConfig: FleetServerConfig | null;
    readonly unifiedSettings: UnifiedSettings;
  } = { serverConfig: null, unifiedSettings: DEFAULT_UNIFIED_SETTINGS },
): { readonly selection: ModelSelection } | { readonly error: string } {
  const entries = data.providers.get(account.environment.key);
  const instanceId = account.instanceId ?? account.key.slice(account.environment.key.length + 1);
  const entry = entries?.get(instanceId);
  if (entries === undefined || entry === undefined || !isProviderInstancePickerReady(entry)) {
    return { error: `${account.label} is not available` };
  }
  const provider = resolveReadyProviders({
    data,
    environmentId: EnvironmentId.make(account.environment.key),
    projectId,
    ...config,
  }).find((each) => each.instanceId === instanceId);
  if (provider === undefined) {
    return { error: `${account.label} has no model it can use in this project` };
  }
  const preferred = getDefaultProviderInstanceModel(
    [...entries.values()].map((each) => each.snapshot),
    provider.instanceId,
  );
  const model =
    provider.models.find((each) => each.slug === preferred) ??
    provider.models.find((each) => !provider.exhaustedModels.has(each.slug)) ??
    provider.models[0]!;
  return { selection: { instanceId: provider.instanceId, model: model.slug } };
}

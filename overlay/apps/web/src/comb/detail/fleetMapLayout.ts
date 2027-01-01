import { compareKeys, shownState, STATE_ORDER } from "../cuts";
import { type CombAccount, type CombFacet, type CombState, type CombThread } from "../types";
import {
  LIVE,
  type LayoutDraft,
  type LayoutGraph,
  placeConstellationOrbs,
} from "./fleetMapConstellation";
import { boundsOfOrbs, hashString, visibleBounds } from "./fleetMapGraph";
import type {
  ClusterMode,
  FleetMapFilters,
  FleetMapScope,
  MapCluster,
  MapEdge,
  MapNode,
  MapScene,
} from "./fleetMapTypes";
import { isUrgentState } from "./fleetMapTriage";

export const EMPTY_SCENE: MapScene = {
  mode: "accounts",
  nodes: [],
  edges: [],
  clusters: [],
  byId: new Map(),
  clusterById: new Map(),
  matching: 0,
  bounds: { x: 0, y: 0, width: 0, height: 0 },
  signature: "",
};

export const emptyScene = (mode: ClusterMode): MapScene =>
  mode === "accounts" ? EMPTY_SCENE : { ...EMPTY_SCENE, mode };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
/** From 0 up to 1, the same for the same id and purpose. */
const unit = (purpose: string, id: string) => hashString(`${purpose}:${id}`) / 2 ** 32;
const round = (value: number) => Math.round(value * 100) / 100;

function pushTo<Value>(map: Map<string, Value[]>, key: string, value: Value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const IN_SCOPE: Readonly<Record<FleetMapScope, (state: CombState) => boolean>> = {
  history: () => true,
  urgent: isUrgentState,
  live: (state) => LIVE.has(state),
  all: (state) => state !== "settled",
};

function matcher({ scope, contextKeys, providerKey, accountKey, modelKey }: FleetMapFilters) {
  return (thread: CombThread) => {
    const state = shownState(thread);
    return (
      !contextKeys?.has(thread.key) &&
      IN_SCOPE[scope](state) &&
      (providerKey === null || thread.provider.key === providerKey) &&
      (accountKey === null || thread.account.key === accountKey) &&
      (modelKey === null || thread.model.key === modelKey)
    );
  };
}

/** The matching threads with every loaded thread above them, whatever that one's state or account. */
function withAncestors(
  matching: ReadonlyArray<CombThread>,
  byKey: ReadonlyMap<string, CombThread>,
): ReadonlyMap<string, CombThread> {
  const visible = new Map(matching.map((thread) => [thread.key, thread] as const));
  for (const thread of matching) {
    let parentKey = thread.parentKey;
    while (parentKey !== null && !visible.has(parentKey)) {
      const above = byKey.get(parentKey);
      if (above === undefined) break;
      visible.set(above.key, above);
      parentKey = above.parentKey;
    }
  }
  return visible;
}

/** Threads that name each other as parents have no top thread to hang from. */
function isLooped(thread: CombThread, visible: ReadonlyMap<string, CombThread>): boolean {
  const seen = new Set<string>();
  let above = thread.parentKey;
  while (above !== null && !seen.has(above)) {
    if (above === thread.key) return true;
    seen.add(above);
    above = visible.get(above)?.parentKey ?? null;
  }
  return false;
}

/** Adds the machine to a name that two machines share. */
export function machineLabeler(
  items: Iterable<readonly [facet: CombFacet, environment: CombFacet]>,
): (facet: CombFacet, environment: CombFacet) => string {
  const machines = new Map<string, Set<string>>();
  for (const [{ label }, { key }] of items) {
    const keys = machines.get(label);
    if (keys) keys.add(key);
    else machines.set(label, new Set([key]));
  }
  return ({ label }, environment) =>
    (machines.get(label)?.size ?? 0) > 1 ? `${label} · ${environment.label}` : label;
}

function threadSize(state: CombState, satellite: boolean): number {
  switch (state) {
    case "needsYou":
      return satellite ? 4.4 : 5.8;
    case "failed":
      return satellite ? 4.2 : 5.8;
    case "working":
      return satellite ? 3.6 : 5.2;
    case "unread":
      return satellite ? 3.4 : 4.6;
    case "quiet":
      return 3.1;
    case "snoozed":
      return 2.8;
    case "settled":
      return 2.6;
  }
}

/** Urgent work sits slightly forward, helpers behind it and quiet work at the back. */
function threadDepth(id: string, state: CombState, satellite: boolean): number {
  const chance = unit("depth", id);
  if (!LIVE.has(state)) return round(-24 + chance * 14);
  if (satellite) return round(-20 + chance * 14);
  if (isUrgentState(state)) return round(2 + chance * 6);
  return round(-6 + chance * (state === "working" ? 10 : 8));
}

interface Tally {
  active: number;
  total: number;
  state: CombState | null;
}

function buildGraph(
  threads: ReadonlyArray<CombThread>,
  availableAccounts: ReadonlyArray<CombAccount>,
  filters: FleetMapFilters,
  mode: ClusterMode,
): LayoutGraph {
  const { scope, providerKey, accountKey, modelKey } = filters;
  const byKey = new Map(threads.map((thread) => [thread.key, thread]));
  const matching = [...byKey.values()].filter(matcher(filters));
  const matches = new Set(matching.map(({ key }) => key));
  const visible = withAncestors(matching, byKey);
  const shown = [...visible.values()].sort(compareKeys);
  const inAccounts = mode === "accounts";

  const accountLabel = machineLabeler([
    ...availableAccounts.map((each) => [each, each.environment] as const),
    ...threads.map((each) => [each.account, each.environment] as const),
  ]);
  const projectLabel = machineLabeler(
    threads.map((each) => [each.project, each.environment] as const),
  );
  const known = new Map(availableAccounts.map((account) => [account.key, account]));
  const accountOf = ({ account, provider, environment }: CombThread): CombAccount =>
    known.get(account.key) ?? { ...account, provider, environment };

  // Counted where the work runs. The most urgent state wins.
  const tallies = new Map<string, Tally>();
  for (const thread of matching) {
    const state = shownState(thread);
    for (const id of [
      `provider:${thread.provider.key}`,
      `account:${thread.account.key}`,
      `project:${thread.project.key}`,
    ]) {
      const tally = tallies.get(id) ?? { active: 0, total: 0, state: null };
      tallies.set(id, tally);
      tally.total += 1;
      if (LIVE.has(state)) tally.active += 1;
      if (tally.state === null || STATE_ORDER[state] < STATE_ORDER[tally.state]) {
        tally.state = state;
      }
    }
  }
  const tallyOf = (id: string): Tally => tallies.get(id) ?? { active: 0, total: 0, state: null };

  const drafts: LayoutDraft[] = [];
  const membersOf = new Map<string, LayoutDraft[]>();
  const edges: MapEdge[] = [];
  const threadDrafts: LayoutDraft[] = [];

  for (const thread of shown) {
    const id = `thread:${thread.key}`;
    const above = thread.parentKey === null ? undefined : visible.get(thread.parentKey);
    const parent = above === undefined || isLooped(thread, visible) ? null : above;
    const state = shownState(thread);
    const satellite = thread.parentKey !== null;
    const crossAccount = parent !== null && parent.account.key !== thread.account.key;
    const matched = matches.has(thread.key);
    const { key: colorKey } = inAccounts ? thread.account : thread.project;
    const clusterId = `${inAccounts ? "account" : "project"}:${colorKey}`;
    const draft: LayoutDraft = {
      id,
      kind: "thread",
      key: thread.key,
      label: thread.title,
      clusterId,
      parentId: parent === null ? clusterId : `thread:${parent.key}`,
      thread,
      account: accountOf(thread),
      providerKey: thread.provider.key,
      state,
      activeCount: matched && LIVE.has(state) ? 1 : 0,
      totalCount: matched ? 1 : 0,
      accountCount: 1,
      context: !matched,
      satellite,
      crossAccountLabel: crossAccount ? accountLabel(thread.account, thread.environment) : null,
      z: threadDepth(id, state, satellite),
      radius: threadSize(state, satellite),
      colorKey,
    };
    threadDrafts.push(draft);
    pushTo(membersOf, clusterId, draft);
  }

  const hubOf = (
    kind: "provider" | "account" | "project",
    facet: CombFacet,
    own: Pick<
      LayoutDraft,
      "label" | "parentId" | "account" | "providerKey" | "accountCount" | "context"
    >,
    size: Pick<LayoutDraft, "radius" | "z">,
  ): LayoutDraft => {
    const id = `${kind}:${facet.key}`;
    const { active, total, state } = tallyOf(id);
    return {
      id,
      kind,
      key: facet.key,
      clusterId: kind === "provider" ? null : id,
      thread: null,
      state,
      activeCount: active,
      totalCount: total,
      satellite: false,
      crossAccountLabel: null,
      colorKey: facet.key,
      ...own,
      ...size,
    };
  };
  const memberCount = (id: string) => membersOf.get(id)?.length ?? 0;

  const hubs: LayoutDraft[] = [];
  if (inAccounts) {
    const accounts = new Map<string, CombAccount>();
    const filtered =
      filters.contextKeys !== undefined ||
      providerKey !== null ||
      accountKey !== null ||
      modelKey !== null;
    for (const account of availableAccounts) {
      const picked = accountKey === account.key || providerKey === account.provider.key;
      // A picked account or provider stays without any threads outside urgent scope, so it can be unpicked.
      if ((picked && scope !== "urgent") || (scope === "all" && !filtered)) {
        accounts.set(account.key, account);
      }
    }
    for (const thread of shown) {
      if (!accounts.has(thread.account.key)) accounts.set(thread.account.key, accountOf(thread));
    }
    const byProvider = new Map<string, LayoutDraft[]>();
    const providers = new Map<string, CombFacet>();
    for (const account of [...accounts.values()].sort(compareKeys)) {
      const { provider, environment } = account;
      const id = `account:${account.key}`;
      const hub = hubOf(
        "account",
        account,
        {
          label: accountLabel(account, environment),
          parentId: `provider:${provider.key}`,
          account,
          providerKey: provider.key,
          accountCount: 1,
          context:
            (accountKey !== null && accountKey !== account.key) ||
            (providerKey !== null && providerKey !== provider.key),
        },
        { radius: round(clamp(12 + Math.sqrt(memberCount(id)) * 0.5, 12, 16)), z: 18 },
      );
      hubs.push(hub);
      pushTo(byProvider, provider.key, hub);
      if (!providers.has(provider.key)) providers.set(provider.key, provider);
    }
    for (const provider of [...providers.values()].sort(compareKeys)) {
      const own = byProvider.get(provider.key) ?? [];
      const size = own.length + own.reduce((sum, { id }) => sum + memberCount(id), 0);
      drafts.push(
        hubOf(
          "provider",
          provider,
          {
            label: provider.label,
            parentId: null,
            account: null,
            providerKey: provider.key,
            accountCount: own.length,
            context: own.every(({ context }) => context),
          },
          { radius: round(clamp(14 + Math.sqrt(size) * 0.4, 14, 18)), z: 32 },
        ),
      );
    }
  } else {
    const samples = new Map<string, CombThread>();
    for (const thread of shown) {
      if (!samples.has(thread.project.key)) samples.set(thread.project.key, thread);
    }
    for (const { project, environment } of samples.values()) {
      const members = membersOf.get(`project:${project.key}`) ?? [];
      hubs.push(
        hubOf(
          "project",
          project,
          {
            label: projectLabel(project, environment),
            parentId: null,
            account: null,
            providerKey: null,
            accountCount: new Set(members.map(({ account }) => account?.key)).size,
            context: members.every(({ context }) => context),
          },
          { radius: round(clamp(12 + Math.sqrt(members.length) * 0.6, 12, 17)), z: 24 },
        ),
      );
    }
    hubs.sort(compareKeys);
  }
  drafts.push(...hubs, ...threadDrafts);

  // Every node has one parent at most and no loops, so work below reaches each edge above it once.
  const byId = new Map(drafts.map((draft) => [draft.id, draft]));
  const working = new Set<string>();
  for (const draft of threadDrafts) {
    if (draft.state !== "working") continue;
    let each: LayoutDraft | undefined = draft;
    while (each !== undefined && !working.has(each.id)) {
      working.add(each.id);
      each = each.parentId === null ? undefined : byId.get(each.parentId);
    }
  }
  for (const { id, parentId, thread, colorKey } of drafts) {
    if (parentId === null) continue;
    const parent = byId.get(parentId)?.thread ?? null;
    edges.push({
      id: `${parentId}>${id}`,
      from: parentId,
      to: id,
      kind: parent === null ? "membership" : thread?.isSubagent === true ? "delegation" : "lineage",
      crossAccount: parent !== null && parent.account.key !== thread?.account.key,
      crossProject: parent !== null && parent.project.key !== thread?.project.key,
      working: working.has(id),
      colorKey,
    });
  }
  return { drafts, edges, hubs, membersOf, matching: matching.length };
}

function clusterOf(hub: LayoutDraft, members: ReadonlyArray<MapNode>): MapCluster {
  const bounds = boundsOfOrbs(members);
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  return {
    id: hub.id,
    label: hub.label,
    hubId: hub.id,
    providerId: hub.kind === "account" ? hub.parentId : null,
    colorKey: hub.colorKey,
    count: hub.totalCount,
    memberIds: members.map(({ id }) => id),
    bounds,
    centerX,
    centerY,
    radius: members.reduce(
      (largest, { x, y, radius }) =>
        Math.max(largest, Math.hypot(x - centerX, y - centerY) + radius),
      0,
    ),
  };
}

let lastBuilt: { readonly fingerprint: string; readonly scene: MapScene } | null = null;

/**
 * Places every orb from the data alone, so the same fleet always draws the same map. A usage limit
 * refresh brings fresh arrays with the same facts in them, which get the last scene back as it is.
 */
export function buildConstellationScene(
  threads: ReadonlyArray<CombThread>,
  availableAccounts: ReadonlyArray<CombAccount>,
  filters: FleetMapFilters,
  mode: ClusterMode,
): MapScene {
  const { scope, providerKey, accountKey, modelKey } = filters;
  // Whole threads and accounts, since the nodes carry them on to the inspector and its actions.
  const fingerprint = JSON.stringify([
    mode,
    [scope, providerKey, accountKey, modelKey, ...(filters.contextKeys ?? [])],
    availableAccounts,
    threads,
  ]);
  if (lastBuilt?.fingerprint !== fingerprint) {
    lastBuilt = { fingerprint, scene: buildScene(threads, availableAccounts, filters, mode) };
  }
  return lastBuilt.scene;
}

function buildScene(
  threads: ReadonlyArray<CombThread>,
  availableAccounts: ReadonlyArray<CombAccount>,
  filters: FleetMapFilters,
  mode: ClusterMode,
): MapScene {
  const graph = buildGraph(threads, availableAccounts, filters, mode);
  return layoutScene(graph, mode);
}

export function layoutScene(graph: LayoutGraph, mode: ClusterMode): MapScene {
  const { drafts, edges, hubs, matching } = graph;
  if (drafts.length === 0) return { ...EMPTY_SCENE, mode, signature: mode };

  const orbs = placeConstellationOrbs(graph);
  const nodes = drafts.map((draft): MapNode => {
    const { x, y } = orbs.get(draft.id)!;
    return { ...draft, x: round(x), y: round(y) };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const clusters = hubs.map((hub) =>
    clusterOf(
      hub,
      [hub, ...(graph.membersOf.get(hub.id) ?? [])].map(({ id }) => byId.get(id)!),
    ),
  );
  const scene: MapScene = {
    mode,
    nodes,
    edges,
    clusters,
    byId,
    clusterById: new Map(clusters.map((cluster) => [cluster.id, cluster])),
    matching,
    bounds: EMPTY_SCENE.bounds,
    // Which nodes there are and what they hang from. Titles, states and places leave it alone.
    signature: [
      mode,
      ...nodes
        .map(({ id, clusterId, parentId }) => JSON.stringify([id, clusterId, parentId]))
        .sort(),
    ].join("|"),
  };
  return { ...scene, bounds: visibleBounds(scene, new Set(byId.keys())) };
}

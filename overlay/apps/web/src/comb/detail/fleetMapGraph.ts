import { STATE_ORDER, searchable, shownState } from "../cuts";
import type { CombState, CombThread } from "../types";
import type { Bounds, LineageSet, MapEdge, MapNode, MapScene, NodeKind } from "./fleetMapTypes";

/** Room around the orbs, so the outermost ones never touch the edge of the view. */
const BOUNDS_PADDING = 48;

export interface MapSearchHit {
  readonly id: string;
  readonly kind: NodeKind;
  readonly label: string;
  readonly secondary: string;
  readonly clusterId: string | null;
  readonly colorKey: string;
  readonly state: CombState | null;
  /** It is not in this scene, so the caller has to widen the scope before it can go there. */
  readonly requiresAllScope: boolean;
}

export interface NeighborEntry {
  readonly node: MapNode;
  readonly edge: MapEdge;
  readonly direction: "parent" | "child" | "peer";
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 32-bit FNV-1a, which stands in for chance so the same fleet always draws the same map. */
export function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 0x01000193);
  }
  return hash >>> 0;
}

/** The smallest box around the orbs, with `padding` on every side. Empty without any. */
export function boundsOfOrbs(
  orbs: Iterable<Pick<MapNode, "x" | "y" | "radius">>,
  padding = 0,
): Bounds {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { x, y, radius } of orbs) {
    left = Math.min(left, x - radius);
    top = Math.min(top, y - radius);
    right = Math.max(right, x + radius);
    bottom = Math.max(bottom, y + radius);
  }
  if (left > right) return { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: left - padding,
    y: top - padding,
    width: right - left + padding * 2,
    height: bottom - top + padding * 2,
  };
}

/** The node with everything above and below it, siblings left out. Null when it is not on the map. */
export function connectedLineage(
  { nodes, edges }: Pick<MapScene, "nodes" | "edges">,
  nodeId: string,
): LineageSet | null {
  if (!nodes.some(({ id }) => id === nodeId)) return null;
  const nodeIds = new Set([nodeId]);
  const edgeIds = new Set<string>();
  const follow = (near: "from" | "to", far: "from" | "to") => {
    const byNear = Map.groupBy(edges, (edge) => edge[near]);
    const seen = new Set([nodeId]);
    // Grows while it is read, and `seen` ends the walk on a cycle.
    for (const id of seen) {
      for (const edge of byNear.get(id) ?? []) {
        edgeIds.add(edge.id);
        nodeIds.add(edge[far]);
        seen.add(edge[far]);
      }
    }
  };
  follow("to", "from");
  follow("from", "to");
  return { nodes: nodeIds, edges: edgeIds };
}

const isHub = (kind: NodeKind) => kind !== "thread";
const urgencyOf = (state: CombState | null) => STATE_ORDER[state ?? "settled"];

interface Ranked {
  readonly id: string;
  readonly kind: NodeKind;
  readonly label: string;
  readonly state: CombState | null;
}

/** Hubs before threads, then the most urgent, with the id as the last word. */
const compareRanked = (a: Ranked, b: Ranked) =>
  Number(isHub(b.kind)) - Number(isHub(a.kind)) ||
  urgencyOf(a.state) - urgencyOf(b.state) ||
  compareText(a.label, b.label) ||
  compareText(a.id, b.id);

/** What is one edge away. */
export function connectedNeighbors(
  { byId, edges }: Pick<MapScene, "byId" | "edges">,
  nodeId: string,
): readonly NeighborEntry[] {
  const entries: NeighborEntry[] = [];
  for (const edge of edges) {
    if (edge.from === edge.to) continue;
    const direction = edge.to === nodeId ? "parent" : edge.from === nodeId ? "child" : null;
    if (direction === null) continue;
    const node = byId.get(direction === "parent" ? edge.from : edge.to);
    if (node !== undefined) entries.push({ node, edge, direction });
  }
  return entries.toSorted((a, b) => compareRanked(a.node, b.node));
}

/** Everything but the hidden clusters and the providers that have no cluster left. */
export function visibleNodeIds(
  scene: MapScene,
  hiddenClusterIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const visible = new Set(scene.nodes.map(({ id }) => id));
  if (hiddenClusterIds.size === 0) return visible;
  const providers = new Set<string>();
  const keptProviders = new Set<string>();
  for (const { id, memberIds, providerId } of scene.clusters) {
    const hidden = hiddenClusterIds.has(id);
    if (hidden) for (const memberId of memberIds) visible.delete(memberId);
    if (providerId === null) continue;
    providers.add(providerId);
    if (!hidden) keptProviders.add(providerId);
  }
  for (const id of providers) if (!keptProviders.has(id)) visible.delete(id);
  return visible;
}

/** The room the visible nodes take, padded like `scene.bounds`. */
export function visibleBounds(scene: MapScene, visibleIds: ReadonlySet<string>): Bounds {
  return boundsOfOrbs(
    scene.nodes.filter(({ id }) => visibleIds.has(id)),
    BOUNDS_PADDING,
  );
}

const threadSecondary = ({ account, project }: CombThread) => `${account.label} · ${project.label}`;

const threadFacets = ({ project, account, model, provider }: CombThread) => [
  project.label,
  account.label,
  model.label,
  provider.label,
];

/** 0 is the whole label, then its start, a part of it, all the words in it, and other facts. */
function matchRank(
  label: string,
  facets: ReadonlyArray<string>,
  needle: string,
  tokens: ReadonlyArray<string>,
): number | null {
  const title = searchable(label);
  if (title === needle) return 0;
  if (title.startsWith(needle)) return 1;
  if (title.includes(needle)) return 2;
  if (tokens.every((token) => title.includes(token))) return 3;
  // Line breaks keep a token from matching across two facts.
  const everything = [title, ...facets.map(searchable)].join("\n");
  return tokens.every((token) => everything.includes(token)) ? 4 : null;
}

function describeNode(node: MapNode): { secondary: string; facets: ReadonlyArray<string> } {
  const { kind, thread, account, accountCount } = node;
  if (thread !== null) {
    return {
      secondary: threadSecondary(thread),
      // The account can carry the name of its machine here, which the thread's own label lacks.
      facets: [...threadFacets(thread), node.crossAccountLabel ?? ""],
    };
  }
  if (account !== null) {
    return {
      secondary: account.provider.label,
      facets: [account.provider.label, account.environment.label],
    };
  }
  const accounts = accountCount === 1 ? "1 account" : `${accountCount} accounts`;
  return { secondary: kind === "provider" ? accounts : `Project · ${accounts}`, facets: [] };
}

/** The best matches on the map, and those among `allThreads` that only a wider scope shows. */
export function searchMapNodes(
  scene: MapScene,
  query: string,
  allThreads: readonly CombThread[] = [],
  limit = 8,
): readonly MapSearchHit[] {
  const needle = searchable(query).trim().replace(/\s+/gu, " ");
  if (needle === "") return [];
  const tokens = needle.split(" ");
  const hits: Array<{ readonly rank: number; readonly hit: MapSearchHit }> = [];

  for (const node of scene.nodes) {
    const { secondary, facets } = describeNode(node);
    const rank = matchRank(node.label, facets, needle, tokens);
    if (rank === null) continue;
    const { id, kind, label, clusterId, colorKey, state } = node;
    hits.push({
      rank,
      hit: { id, kind, label, secondary, clusterId, colorKey, state, requiresAllScope: false },
    });
  }

  for (const thread of allThreads) {
    const id = `thread:${thread.key}`;
    const state = shownState(thread);
    // No scope shows settled work, so there would be nowhere to go.
    if (state === "settled" || scene.byId.has(id)) continue;
    const rank = matchRank(thread.title, threadFacets(thread), needle, tokens);
    if (rank === null) continue;
    const inAccounts = scene.mode === "accounts";
    const { key } = inAccounts ? thread.account : thread.project;
    hits.push({
      rank,
      hit: {
        id,
        kind: "thread",
        label: thread.title,
        secondary: threadSecondary(thread),
        clusterId: `${inAccounts ? "account" : "project"}:${key}`,
        colorKey: key,
        state,
        requiresAllScope: true,
      },
    });
  }

  return hits
    .toSorted(
      (a, b) =>
        a.rank - b.rank ||
        Number(a.hit.requiresAllScope) - Number(b.hit.requiresAllScope) ||
        compareRanked(a.hit, b.hit),
    )
    .slice(0, Math.max(0, limit))
    .map(({ hit }) => hit);
}

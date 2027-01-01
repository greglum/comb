import type { CapacityOf, HubCapacities, HubCapacity, MapNode } from "./fleetMapTypes";
import { clamp } from "./fleetMapViewport";

/** What each account hub has left. Accounts without a known number are left out. */
export function projectHubCapacities(
  nodes: readonly MapNode[],
  capacityOf: CapacityOf,
): HubCapacities {
  const capacities = new Map<string, HubCapacity>();
  for (const node of nodes) {
    if (node.kind !== "account" || node.account === null) continue;
    const capacity = capacityOf(node.account);
    if (capacity === null || capacity.remainingPct === null) continue;
    if (!Number.isFinite(capacity.remainingPct)) continue;
    capacities.set(node.id, {
      remainingPct: clamp(capacity.remainingPct, 0, 100),
      tone: capacity.tone,
    });
  }
  return capacities;
}

/** Whether both would paint the same arcs. None at all is the same as an empty map. */
export function sameHubCapacities(
  a: HubCapacities | undefined,
  b: HubCapacities | undefined,
): boolean {
  if (a === b) return true;
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  if (a === undefined || b === undefined) return true;
  for (const [id, { remainingPct, tone }] of a) {
    const other = b.get(id);
    if (other === undefined || other.remainingPct !== remainingPct || other.tone !== tone)
      return false;
  }
  return true;
}

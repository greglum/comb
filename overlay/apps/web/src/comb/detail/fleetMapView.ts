import type { Position } from "./FleetHistory";
import type { DateRange } from "./FleetDates";
import { useSyncExternalStore } from "react";

import type { Camera, CameraMode, ClusterMode, FleetMapFilters } from "./fleetMapTypes";

export interface FleetMapView extends FleetMapFilters {
  readonly historyPosition?: Position;
  readonly historyTrail?: readonly Position[];
  readonly range?: DateRange | null;
  readonly tab: "overview" | "map" | "notifications";
  readonly clusterMode: ClusterMode;
  /** Cluster ids carry their kind, so those of the other mode stay here and do no harm. */
  readonly hiddenClusterIds: ReadonlySet<string>;
  /** The docked rail. On a narrow pane it is a drawer, which starts closed every time. */
  readonly railOpen: boolean;
}

// Kept outside React, since an open thread takes the place of the whole Comb home.
let view: FleetMapView = {
  tab: "overview",
  scope: "live",
  providerKey: null,
  accountKey: null,
  modelKey: null,
  clusterMode: "accounts",
  hiddenClusterIds: new Set(),
  railOpen: true,
};
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const readFleetMapView = () => view;

export function setFleetMapView(patch: Partial<FleetMapView>): void {
  view = { ...view, ...patch };
  for (const listener of listeners) listener();
}

export const useFleetMapView = (): FleetMapView =>
  useSyncExternalStore(subscribe, readFleetMapView);

const readTab = () => view.tab;

/** The tab alone, so a filter on the map never redraws what only needs to know which view is up. */
export const useFleetMapTab = (): FleetMapView["tab"] => useSyncExternalStore(subscribe, readTab);

export function setFleetMapClustersVisible(clusterIds: readonly string[], visible: boolean): void {
  const hiddenClusterIds = new Set(view.hiddenClusterIds);
  for (const id of clusterIds) {
    if (visible) hiddenClusterIds.delete(id);
    else hiddenClusterIds.add(id);
  }
  setFleetMapView({ hiddenClusterIds });
}

export function toggleFleetMapCluster(clusterId: string): void {
  setFleetMapClustersVisible([clusterId], view.hiddenClusterIds.has(clusterId));
}

/** The camera as it was left, with the scene `signature` of the map it looked at. */
export type CameraSnapshot = {
  readonly camera: Camera;
  readonly mode: CameraMode;
  readonly signature: string;
} | null;

/** Nothing is drawn from it, so moving the camera never notifies the listeners. */
let snapshot: CameraSnapshot = null;

export const readFleetMapCamera = (): CameraSnapshot => snapshot;

export function saveFleetMapCamera(next: CameraSnapshot): void {
  snapshot = next;
}

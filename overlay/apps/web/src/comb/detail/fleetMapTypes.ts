import type { Ref } from "react";

import type { ComposeTriggerSource } from "../newThreadTarget";
import type { CombAccount, CombState, CombThread } from "../types";
import type { AccountCapacity } from "./accountCapacity";

export type FleetMapScope = "urgent" | "live" | "all" | "history";
export type ClusterMode = "accounts" | "projects";
export type NodeKind = "provider" | "account" | "project" | "thread";
export type EdgeKind = "membership" | "lineage" | "delegation";
export type CameraMode = "fit" | "manual";

export type CapacityOf = (account: CombAccount) => AccountCapacity | null;

export interface HubCapacity {
  readonly remainingPct: number;
  readonly tone: AccountCapacity["tone"];
}

/** Account hub id (`account:${key}`) to its known remaining capacity and tone. */
export type HubCapacities = ReadonlyMap<string, HubCapacity>;

export type MapComposeSource = Extract<
  ComposeTriggerSource,
  { readonly kind: "explicit-account" | "explicit-project" }
>;

export interface FleetMapWorkflow {
  readonly onSettle?: (thread: CombThread) => void;
  readonly onToggleSnoozed?: (thread: CombThread) => void;
  readonly onFilterAccount?: (key: string) => void;
  readonly onFilterProject?: (key: string) => void;
  readonly onNewThread?: (source: MapComposeSource, trigger: HTMLElement) => void;
  /** Set while the chat of a picked thread is open, to close it at once. */
  readonly closeChatRef?: Ref<(() => void) | null>;
  readonly activeAccounts?: readonly string[];
  readonly activeProjects?: readonly string[];
}

export interface MapGithubAlert {
  readonly id: string;
  readonly kind: "PullRequest" | "Issue" | "Discussion" | "Commit" | "Release" | "Other";
  readonly number: number | null;
  readonly title: string;
  readonly reasonText: string;
  readonly url: string;
}

export interface ThreadGithubSignal {
  readonly openPrs: number;
  readonly mergedPrs: number;
  readonly alerts: readonly MapGithubAlert[];
  readonly hasActiveSignal: boolean;
}

export interface ProjectGithubSummary {
  readonly threadsWithOpenPrs: number;
  readonly threadsWithMergedPrs: number;
  readonly distinctPrCount: number;
  readonly alerts: readonly MapGithubAlert[];
  readonly stale: boolean;
}

export interface FleetMapGithubSignals {
  readonly byThreadKey: ReadonlyMap<string, ThreadGithubSignal>;
  readonly byProjectKey: ReadonlyMap<string, ProjectGithubSummary>;
  readonly markedNodeIds: ReadonlySet<string>;
}

export interface FleetMapFilters {
  readonly scope: FleetMapScope;
  readonly contextKeys?: ReadonlySet<string>;
  /** A thread that stays as context, whatever the other filters say. */
  readonly keptKey?: string | undefined;
  readonly providerKey: string | null;
  readonly accountKey: string | null;
  readonly modelKey: string | null;
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export interface Bounds extends ViewportSize {
  readonly x: number;
  readonly y: number;
}

export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** World point centered in the usable viewport, zoom scale, and bounded 2.5D parallax tilt. */
export interface Camera {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly tiltX: number;
  readonly tiltY: number;
}

export interface MapNode {
  readonly id: string;
  readonly kind: NodeKind;
  readonly key: string;
  readonly label: string;
  readonly clusterId: string | null;
  readonly parentId: string | null;
  readonly thread: CombThread | null;
  readonly account: CombAccount | null;
  readonly providerKey: string | null;
  readonly state: CombState | null;
  readonly activeCount: number;
  readonly totalCount: number;
  readonly accountCount: number;
  readonly context: boolean;
  readonly satellite: boolean;
  readonly crossAccountLabel: string | null;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly colorKey: string;
}

export interface MapEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
  readonly crossAccount: boolean;
  readonly crossProject: boolean;
  readonly working: boolean;
  readonly colorKey: string;
}

export interface MapCluster {
  readonly id: string;
  readonly label: string;
  readonly hubId: string;
  readonly providerId: string | null;
  readonly colorKey: string;
  readonly count: number;
  readonly memberIds: readonly string[];
  readonly centerX: number;
  readonly centerY: number;
  readonly radius: number;
}

export interface MapScene {
  readonly mode: ClusterMode;
  readonly nodes: readonly MapNode[];
  readonly edges: readonly MapEdge[];
  readonly clusters: readonly MapCluster[];
  readonly byId: ReadonlyMap<string, MapNode>;
  readonly clusterById: ReadonlyMap<string, MapCluster>;
  readonly matching: number;
  readonly signature: string;
}

export interface LineageSet {
  readonly nodes: ReadonlySet<string>;
  readonly edges: ReadonlySet<string>;
}

export interface ProjectedNode {
  readonly node: MapNode;
  readonly sx: number;
  readonly sy: number;
  readonly sr: number;
  readonly depthScale: number;
}

export interface FleetMapCanvasHandle {
  fit(): void;
  fitCluster(clusterId: string): void;
  fitBounds(bounds: Bounds): void;
  focusNode(nodeId: string, zoomIn?: boolean): void;
  zoomBy(factor: number): void;
  resetTilt(): void;
  /** Ends any move where it was going and reports it, before the canvas goes away. */
  rest(): void;
  focus(): void;
}

/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { type MouseEvent, useRef, useSyncExternalStore } from "react";

import { shownState } from "../cuts";
import type { CombData } from "../host";
import { PULSE_LABELS } from "../labels";
import { getCombThemeSnapshot, subscribeCombTheme } from "../themeTokens";
import type { CombAccount, CombThread } from "../types";
import type { AccountCapacity } from "./accountCapacity";
import { neighborRoleLabel } from "./FleetMapActions";
import { FleetMapAnchoredInspector } from "./FleetMapAnchoredInspector";
import type { CapacityDockAccount } from "./FleetMapCapacityDock";
import type { NeighborEntry } from "./fleetMapGraph";
import { EMPTY_COPY, type EmptyReason, SCOPE_LABELS } from "./FleetMapHud";
import { FleetMapBranchBar } from "./FleetMapInspector";
import { buildMapPalette } from "./fleetMapPalette";
import { DOCK_MARGIN } from "./fleetMapPlacement";
import type {
  Bounds,
  CapacityOf,
  ClusterMode,
  FleetMapScope,
  FleetMapWorkflow,
  MapCluster,
  MapNode,
  MapScene,
  ViewportSize,
} from "./fleetMapTypes";
import { boundsInDepth } from "./fleetMapViewport";

/** Room around a provider and its accounts when the camera goes there. */
const HUB_PADDING = 28;
/** Below this the cluster bar can reach the zoom buttons, so it sits above them. */
const BRANCH_BAR_ROOM = 820;

export interface HudMetrics {
  readonly zoomPct: number;
  readonly tilted: boolean;
  readonly viewportSize: ViewportSize;
}

/** Until the canvas has a size. */
export const UNMEASURED: HudMetrics = {
  zoomPct: 100,
  tilted: false,
  viewportSize: { width: 0, height: 0 },
};

/** The colors that the canvas paints with, for the dots around it. */
export const useMapPalette = () =>
  buildMapPalette(useSyncExternalStore(subscribeCombTheme, getCombThemeSnapshot));

/** Hands the place of the picked orb to whatever stands beside it, without rendering the map. */
export function useAnchor() {
  const rectRef = useRef<Bounds | null>(null);
  const listenerRef = useRef<((rect: Bounds | null) => void) | null>(null);
  return {
    move: (rect: Bounds | null) => {
      rectRef.current = rect;
      listenerRef.current?.(rect);
    },
    subscribe: (listener: (rect: Bounds | null) => void) => {
      listenerRef.current = listener;
      listener(rectRef.current);
      return () => {
        listenerRef.current = null;
      };
    },
  };
}

/** Opens a thread on a double click, even when click 1 put something over its orb or moved it. */
export function useThreadDoubleClick(onOpen: (thread: CombThread) => void) {
  /** The latest click on the canvas, captured before the canvas listener runs. */
  const clickRef = useRef({ x: 0, y: 0, at: -Infinity, fromCenter: 0 });
  const pressedRef = useRef<{
    readonly thread: CombThread;
    readonly x: number;
    readonly y: number;
    readonly at: number;
  } | null>(null);
  return {
    /** How far right of the middle of the map that click was. */
    fromCenter: () => clickRef.current.fromCenter,
    /** What click 1 hit, or null when it was no thread. */
    press: (thread: CombThread | null) => {
      pressedRef.current = thread === null ? null : { thread, ...clickRef.current };
    },
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      const { target, clientX: x, clientY: y, timeStamp: at, detail } = event;
      const pressed = pressedRef.current;
      pressedRef.current = null;
      const onCanvas = target instanceof HTMLCanvasElement;
      // On another element the browser can start to count again.
      const again =
        detail === 2 ||
        (!onCanvas &&
          pressed !== null &&
          at - pressed.at <= 450 &&
          Math.hypot(x - pressed.x, y - pressed.y) <= 8);
      if (pressed !== null && again) {
        event.stopPropagation();
        event.preventDefault();
        onOpen(pressed.thread);
        return;
      }
      if (!onCanvas) return;
      const { left, width } = target.getBoundingClientRect();
      clickRef.current = { x, y, at, fromCenter: x - left - width / 2 };
    },
  };
}

/** Why there is nothing on the map. */
export function emptyReasonOf(
  scope: FleetMapScope,
  ready: boolean,
  filtered: boolean,
): EmptyReason {
  if (!ready) return "loading";
  if (filtered) return "filtered";
  if (scope === "urgent") return "noUrgent";
  return scope === "live" ? "inactive" : "none";
}

/** What a provider and its shown clusters take on the map. */
export function providerBounds(
  { byId }: Pick<MapScene, "byId">,
  node: MapNode,
  own: ReadonlyArray<MapCluster>,
  visibleIds: ReadonlySet<string>,
): Bounds {
  const members = [
    node,
    ...own.flatMap(({ hubId, memberIds }) =>
      [hubId, ...memberIds].flatMap((id) => {
        const member = byId.get(id);
        return member !== undefined && visibleIds.has(id) ? [member] : [];
      }),
    ),
  ];
  // Never null, as the node itself is always in it.
  return boundsInDepth(members, HUB_PADDING)!;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function remainingHeadroomOf(item: CapacityDockAccount): number {
  const pct = item.capacity?.remainingPct ?? null;
  return pct !== null && Number.isFinite(pct) ? pct : -Infinity;
}

/** Most headroom first, unknown last, with a stable tie-breaker across machines. */
function compareDockAccounts(a: CapacityDockAccount, b: CapacityDockAccount): number {
  const aLeft = remainingHeadroomOf(a);
  const bLeft = remainingHeadroomOf(b);
  if (aLeft !== bLeft) return bLeft - aLeft;
  return (
    a.activeCount - b.activeCount ||
    compareText(a.label, b.label) ||
    compareText(a.account.key, b.account.key)
  );
}

/** Every known account, with the matching active threads that run on it. */
export function dockAccountsOf(
  { nodes, byId }: Pick<MapScene, "nodes" | "byId">,
  availableAccounts: CombData["availableAccounts"],
  capacityOf: CapacityOf,
): ReadonlyArray<CapacityDockAccount> {
  const accounts = new Map<string, CombAccount>();
  for (const account of availableAccounts ?? []) accounts.set(account.key, account);
  const active = new Map<string, number>();
  for (const { kind, context, account, activeCount } of nodes) {
    if (kind !== "thread" || context || account === null) continue;
    if (!accounts.has(account.key)) accounts.set(account.key, account);
    active.set(account.key, (active.get(account.key) ?? 0) + activeCount);
  }
  const all = [...accounts.values()];
  return all
    .map((account) => {
      const hubId = `account:${account.key}`;
      // Two machines can each have an account of the same name.
      const shared = all.some(
        ({ label, environment }) =>
          label === account.label && environment.key !== account.environment.key,
      );
      return {
        account,
        hubId,
        colorKey: account.key,
        label:
          byId.get(hubId)?.label ??
          (shared ? `${account.label} · ${account.environment.label}` : account.label),
        activeCount: active.get(account.key) ?? 0,
        capacity: capacityOf(account),
      };
    })
    .toSorted(compareDockAccounts);
}

/** Reads out what is on the map. Counts stay out of it, or every new thread would be read out. */
export function FleetMapAnnouncer({
  scope,
  mode,
  filtered,
  hiddenCount,
  clusterCount,
  reason,
  selected,
}: {
  readonly scope: FleetMapScope;
  readonly mode: ClusterMode;
  readonly filtered: boolean;
  readonly hiddenCount: number;
  readonly clusterCount: number;
  readonly reason: EmptyReason | null;
  readonly selected: MapNode | undefined;
}) {
  const view = [
    `${SCOPE_LABELS[scope]} threads by ${mode === "accounts" ? "account" : "project"}`,
    ...(filtered ? ["filtered"] : []),
    ...(hiddenCount > 0 ? [`${hiddenCount} of ${clusterCount} clusters hidden`] : []),
  ].join(", ");
  const status =
    selected === undefined || selected.thread === null
      ? ""
      : `, ${PULSE_LABELS[shownState(selected.thread)]}`;
  return (
    <div aria-live="polite" className="sr-only">
      <p>{view}</p>
      <p>{reason === null ? "" : EMPTY_COPY[reason]}</p>
      <p>{selected === undefined ? "Nothing selected" : `Selected ${selected.label}${status}`}</p>
    </div>
  );
}

/** The picked node while no panel is open: details beside a thread, or a bar for a hub. */
export function FleetMapSelection({
  node,
  neighbors,
  accountLabel,
  capacity,
  ready,
  filtered,
  workflow,
  viewportSize,
  reservedTop,
  reservedBottom,
  subscribeAnchor,
  onOpen,
  onSelectThread,
  onToggleFilter,
  onClose,
}: {
  readonly node: MapNode;
  readonly neighbors: ReadonlyArray<NeighborEntry>;
  readonly accountLabel: string | null;
  readonly capacity: AccountCapacity | null;
  readonly ready: boolean;
  readonly filtered: boolean;
  readonly workflow?: FleetMapWorkflow | undefined;
  readonly viewportSize: ViewportSize;
  readonly reservedTop: number;
  readonly reservedBottom: number;
  readonly subscribeAnchor: (listener: (rect: Bounds | null) => void) => () => void;
  readonly onOpen: (thread: CombThread) => void;
  readonly onSelectThread: (threadKey: string) => void;
  readonly onToggleFilter: () => void;
  readonly onClose: () => void;
}) {
  if (node.thread === null) {
    return (
      <FleetMapBranchBar
        node={node}
        workflow={workflow}
        label={node.label}
        activeCount={node.activeCount}
        capacity={capacity}
        filtered={filtered}
        style={{
          left: DOCK_MARGIN,
          bottom: viewportSize.width < BRANCH_BAR_ROOM ? reservedBottom : DOCK_MARGIN,
        }}
        onToggleFilter={onToggleFilter}
        onClose={onClose}
      />
    );
  }
  return (
    <FleetMapAnchoredInspector
      viewportSize={viewportSize}
      reservedTop={reservedTop}
      reservedBottom={reservedBottom}
      subscribeAnchor={subscribeAnchor}
      thread={node.thread}
      parentThread={
        neighbors.find((entry) => entry.direction === "parent" && entry.node.thread !== null)?.node
          .thread ?? null
      }
      childEntries={neighbors.flatMap((entry) =>
        entry.direction === "child" && entry.node.thread !== null
          ? [{ thread: entry.node.thread, role: neighborRoleLabel(entry) }]
          : [],
      )}
      workflow={workflow}
      accountLabel={accountLabel ?? node.thread.account.label}
      capacity={capacity}
      ready={ready}
      onOpen={onOpen}
      onSelectChild={onSelectThread}
      onClose={onClose}
    />
  );
}

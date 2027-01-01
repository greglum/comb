/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { isEditableFocused } from "../../lib/editableFocus";
import { observeResize } from "../../lib/observeResize";
import { shownState } from "../cuts";
import type { CombData } from "../host";
import type { CombThread } from "../types";
import type { GithubInboxState } from "../useGithubInbox";
import { dayOf } from "./FleetDates";
import { FleetHistory } from "./FleetHistory";
import { FleetMapCanvas } from "./FleetMapCanvas";
import { projectHubCapacities } from "./fleetMapCapacity";
import { type CapacityDockAccount, FleetMapCapacityDock } from "./FleetMapCapacityDock";
import { projectFleetMapGithub } from "./fleetMapGithub";
import {
  connectedNeighbors,
  type MapSearchHit,
  searchMapNodes,
  visibleNodeIds,
} from "./fleetMapGraph";
import { EmptyMap, FleetMapFilterHud, FleetMapRailButton, FleetMapZoomHud } from "./FleetMapHud";
import { buildConstellationScene, emptyScene } from "./fleetMapLayout";
import { clusterSwatchColor } from "./fleetMapPalette";
import { DOCK_MARGIN, NARROW_BREAKPOINT } from "./fleetMapPlacement";
import { FleetMapRail, RAIL_WIDTH } from "./FleetMapRail";
import {
  dockAccountsOf,
  emptyReasonOf,
  FleetMapAnnouncer,
  FleetMapSelection,
  providerBounds,
  UNMEASURED,
  useAnchor,
  useMapPalette,
  useThreadDoubleClick,
} from "./FleetMapSelection";
import { drawerLayout, FleetMapThreadDrawer } from "./FleetMapThreadDrawer";
import { nextUrgentNode, orderedUrgentNodes, widenScopeForState } from "./fleetMapTriage";
import type {
  CapacityOf,
  FleetMapCanvasHandle,
  FleetMapFilters,
  FleetMapWorkflow,
  MapCluster,
  MapNode,
} from "./fleetMapTypes";
import {
  readFleetMapCamera,
  saveFleetMapCamera,
  setFleetMapClustersVisible,
  setFleetMapView,
  toggleFleetMapCluster,
  useFleetMapView,
} from "./fleetMapView";

/** From this width on, the rail sits beside the map instead of over it. */
const DOCK_BREAKPOINT = 760;
/** The zoom buttons and the space around them. */
const RESERVED_BOTTOM = 56;
/** The account dock is taller than the zoom buttons. */
const RESERVED_BOTTOM_WITH_DOCK = 68;
/** With less than this beside the open rail, the bars would fold into a column. */
const MIN_ROOM_BESIDE_RAIL = 320;
/** An orb this close to the edge of the map, or to the drawer, counts as out of sight. */
const EDGE_ROOM = 24;

/** Where the camera goes once the map has drawn the node. */
interface Flight {
  readonly nodeId: string;
  readonly to: "node" | "cluster";
}

const putAwayId = (thread: CombThread | undefined) =>
  thread?.state === "settled" || thread?.state === "snoozed"
    ? `${thread.state}:${thread.key}`
    : null;

/** Every provider, account, project and thread as a constellation to pan, zoom and search. */
export function FleetMap(props: Parameters<typeof MapStage>[0]) {
  const { scope } = useFleetMapView();
  return scope === "history" ? (
    <FleetHistory capacityOf={props.capacityOf} data={props.data} onOpen={props.onOpen} />
  ) : (
    <MapStage {...props} />
  );
}
function MapStage({
  data,
  capacityOf,
  onOpen,
  workflow,
  renderThreadPreview,
  githubInbox,
}: {
  readonly data: CombData;
  readonly capacityOf: CapacityOf;
  readonly onOpen: (thread: CombThread) => void;
  readonly workflow?: FleetMapWorkflow | undefined;
  /** The live chat of a picked thread. Without it, a pick only shows the thread's details. */
  readonly renderThreadPreview?: ((thread: CombThread) => ReactNode) | undefined;
  readonly githubInbox?: GithubInboxState | undefined;
}) {
  const {
    scope,
    range = null,
    providerKey,
    accountKey,
    modelKey,
    clusterMode: mode,
    hiddenClusterIds,
    railOpen,
  } = useFleetMapView();
  const palette = useMapPalette();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [paneWidth, setPaneWidth] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** Set by picking a thread, and only then, so nothing else ever starts a chat. */
  const [liveDrawerOpen, setLiveDrawerOpen] = useState(false);
  /** The settled or snoozed thread that the open chat shows, with which of the two it is. */
  const [putAwayChat, setPutAwayChat] = useState<string | null>(null);
  const [hudHeight, setHudHeight] = useState(36);
  const [zoomHudWidth, setZoomHudWidth] = useState(168);
  const [metrics, setMetrics] = useState(UNMEASURED);
  const canvasRef = useRef<FleetMapCanvasHandle>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const flightRef = useRef<Flight | "fit" | null>(null);
  const lastPickedThreadRef = useRef<string | null>(null);
  const anchor = useAnchor();
  const doubleClick = useThreadDoubleClick(onOpen);

  const days = data.threads.map((t) => dayOf(t.activityAt));
  const today = dayOf(data.now);
  const contextKeys = range
    ? new Set(
        data.threads.filter((_, i) => days[i]! < range[0] || days[i]! > range[1]).map((t) => t.key),
      )
    : undefined;
  const chatting = liveDrawerOpen
    ? data.threads.find(({ key }) => `thread:${key}` === selectedId)
    : undefined;
  // Nothing but Settle and Snooze may take away a chat that the user may be typing in. Where it
  // stayed through those, as the parent of other work, it no longer needs that work to stay.
  const putAway = putAwayId(chatting);
  const keptKey = putAway === null || putAway === putAwayChat ? chatting?.key : undefined;
  const filters: FleetMapFilters = {
    scope,
    providerKey,
    accountKey,
    modelKey,
    keptKey,
    ...(contextKeys ? { contextKeys } : {}),
  };
  const filtered =
    range !== null || providerKey !== null || accountKey !== null || modelKey !== null;
  const built = buildConstellationScene(data.threads, data.availableAccounts ?? [], filters, mode);
  const keepsIsolatedHub =
    range === null &&
    modelKey === null &&
    ((accountKey !== null && built.byId.has(`account:${accountKey}`)) ||
      (providerKey !== null && built.byId.has(`provider:${providerKey}`)));
  // Without a filter, all idle accounts are worth a map even when there is no thread.
  const empty =
    built.matching === 0 &&
    keptKey === undefined &&
    (!data.ready ||
      (!keepsIsolatedHub && (filtered || scope !== "all" || built.nodes.length === 0)));
  const scene = empty ? emptyScene(mode) : built;
  const { byId, clusters, signature } = scene;
  const hubCapacities = projectHubCapacities(scene.nodes, capacityOf);
  const githubSignals = projectFleetMapGithub(scene, githubInbox);
  const dockAccounts = dockAccountsOf(scene, data.availableAccounts, capacityOf);
  // From the whole scene, so urgent work in a hidden cluster is still one press away.
  const urgentNodes = orderedUrgentNodes(scene.nodes);
  const visibleIds = visibleNodeIds(scene, hiddenClusterIds);
  // The other mode keeps its hidden clusters in the same set.
  const hiddenCount = clusters.filter(({ id }) => hiddenClusterIds.has(id)).length;
  const allHidden = clusters.length > 0 && hiddenCount === clusters.length;
  const shownThreads = scene.nodes.filter(
    ({ id, kind, context }) => kind === "thread" && !context && visibleIds.has(id),
  ).length;

  const reason = empty ? emptyReasonOf(scope, data.ready, filtered) : allHidden ? "hidden" : null;

  const [initialCamera] = useState(() => {
    const saved = readFleetMapCamera();
    return saved?.mode === "manual" && saved.signature === signature ? saved.camera : null;
  });

  // Hiding its cluster, a filter or new data can take the picked node off the map.
  const selected =
    selectedId !== null && visibleIds.has(selectedId) ? byId.get(selectedId) : undefined;
  const pickedThreadId = selected?.kind === "thread" ? selected.id : null;
  // Before paint, since the app sends a lost focus elsewhere on the next frame.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the map the DOM focus that a thread's own buttons lose when Settle or Snooze takes it off the map
  useLayoutEffect(() => {
    const last = lastPickedThreadRef.current;
    lastPickedThreadRef.current = pickedThreadId;
    // Still picked, but not on the map any more.
    if (last === null || last !== selectedId || pickedThreadId !== null) return;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) canvasRef.current?.focus();
  });
  const hits = searchMapNodes(scene, query, data.threads);
  const searchMatchIds =
    query.trim() === ""
      ? null
      : new Set(searchMapNodes(scene, query, [], scene.nodes.length).map(({ id }) => id));

  const wide = paneWidth === null || paneWidth >= DOCK_BREAKPOINT;
  const liveThread =
    renderThreadPreview !== undefined && liveDrawerOpen ? (selected?.thread ?? null) : null;
  // Dropped during render, or a thread that comes back to the map would start its chat again.
  if (liveDrawerOpen && liveThread === null) setLiveDrawerOpen(false);
  const shownPutAway = liveThread === null ? null : putAway;
  if (shownPutAway !== putAwayChat) setPutAwayChat(shownPutAway);
  const drawer = drawerLayout(paneWidth);
  const sheetCoversMap = liveThread !== null && drawer.mode === "sheet";
  const railShown = liveThread === null && (wide ? railOpen : drawerOpen);
  const floating = liveThread === null && !railShown ? selected : undefined;
  const coveredByDrawer = liveThread !== null && drawer.mode === "overlay" ? drawer.width : 0;
  const railCovers =
    railShown && !wide && paneWidth !== null && paneWidth - RAIL_WIDTH >= MIN_ROOM_BESIDE_RAIL;
  const narrowRailCoversMap = railShown && !wide && !railCovers;
  const mapCovered = sheetCoversMap || narrowRailCoversMap;
  // The bar of a picked hub takes the same corner; a narrow overlay leaves no room beside it.
  const dockShown =
    reason === null &&
    !mapCovered &&
    dockAccounts.length > 0 &&
    (floating === undefined || floating.thread !== null);
  const reservedTop = hudHeight + 24;
  const reservedBottom = dockShown ? RESERVED_BOTTOM_WITH_DOCK : RESERVED_BOTTOM;
  /** What the drawer or the rail covers of a map that still has room beside it. */
  const coveredRight = railCovers ? RAIL_WIDTH : coveredByDrawer;
  const insets = {
    top: reservedTop,
    // Without the rail, since a pick in it closes it and must frame the map that is left.
    right: DOCK_MARGIN + coveredByDrawer,
    bottom: reservedBottom,
    left: DOCK_MARGIN,
  };

  const colorOf = ({ id, kind, colorKey }: MapNode | MapSearchHit) =>
    clusterSwatchColor(
      colorKey,
      palette,
      kind === "provider" ? (byId.get(id)?.providerKey ?? null) : null,
    );

  const focusMap = () => canvasRef.current?.focus();
  const fit = () => canvasRef.current?.fit();
  const flyToHub = (node: MapNode) => {
    const own = clusters.filter(
      ({ id, providerId }) =>
        !hiddenClusterIds.has(id) && (id === node.clusterId || providerId === node.id),
    );
    if (node.kind !== "provider" && own.length > 0) canvasRef.current?.fitCluster(own[0]!.id);
    else canvasRef.current?.fitBounds(providerBounds(scene, node, own, visibleIds));
  };
  const fly = ({ nodeId, to }: Flight) => {
    const node = byId.get(nodeId);
    if (node === undefined) return;
    if (to === "cluster" && node.kind !== "thread") flyToHub(node);
    else canvasRef.current?.focusNode(nodeId, true);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the canvas camera to a node that only this render put on the map
  useEffect(() => {
    const flight = flightRef.current;
    if (flight === null) return;
    // A node that is still not here is not coming.
    flightRef.current = null;
    if (flight === "fit") {
      if (visibleIds.size > 0) fit();
    } else if (visibleIds.has(flight.nodeId)) fly(flight);
  });

  const closeDrawer = () => {
    setQuery("");
    setDrawerOpen(false);
  };
  /** Every pick goes through here, so the chat always belongs to the picked thread. */
  const select = (nodeId: string, isThread: boolean) => {
    const live = isThread && renderThreadPreview !== undefined;
    setSelectedId(nodeId);
    setLiveDrawerOpen(live);
    // The chat takes the place of the rail, and a search left in it would dim the map unseen.
    if (live) closeDrawer();
  };
  /** Picks a node and goes to it, at once or as soon as it is on the map. */
  const goTo = (flight: Flight) => {
    if (visibleIds.has(flight.nodeId)) fly(flight);
    else flightRef.current = flight;
    select(flight.nodeId, flight.nodeId.startsWith("thread:"));
  };
  const reveal = (clusterId: string | null) => {
    if (clusterId !== null && hiddenClusterIds.has(clusterId)) {
      setFleetMapClustersVisible([clusterId], true);
    }
  };
  /** What was pressed goes away or gets covered, and its focus must not fall to the page. */
  const leaveRail = () => {
    // Drop `inert` from the covered map before returning focus to it.
    if (narrowRailCoversMap) flushSync(closeDrawer);
    else closeDrawer();
    focusMap();
  };

  const pickNode = (node: MapNode) => {
    reveal(node.clusterId);
    if (sheetCoversMap && node.thread === null) {
      closeDrawer();
      // Drop `inert` from the covered map before returning focus to it.
      flushSync(() => goTo({ nodeId: node.id, to: "node" }));
      focusMap();
      return;
    }
    leaveRail();
    goTo({ nodeId: node.id, to: "node" });
  };
  const jumpNextUrgent = () => {
    const target = nextUrgentNode(urgentNodes, selectedId);
    if (target !== null) pickNode(target);
  };
  const pickCluster = (cluster: MapCluster) => {
    if (!wide) leaveRail();
    reveal(cluster.id);
    goTo({ nodeId: cluster.hubId, to: "cluster" });
  };
  const pickHit = (hit: MapSearchHit) => {
    leaveRail();
    if (hit.requiresAllScope) {
      const thread = data.threads.find(({ key }) => `thread:${key}` === hit.id);
      if (thread === undefined) return;
      // Only the filters that keep this thread off the map have to go.
      setFleetMapView({
        range: contextKeys?.has(thread.key) ? null : range,
        scope: widenScopeForState(scope, shownState(thread)),
        providerKey: providerKey === thread.provider.key ? providerKey : null,
        accountKey: accountKey === thread.account.key ? accountKey : null,
        modelKey: modelKey === thread.model.key ? modelKey : null,
      });
    }
    if (hit.kind === "provider") {
      const ownClusterIds = clusters
        .filter(({ providerId }) => providerId === hit.id)
        .map(({ id }) => id);
      if (ownClusterIds.length > 0 && ownClusterIds.every((id) => hiddenClusterIds.has(id))) {
        setFleetMapClustersVisible(ownClusterIds, true);
      }
    } else {
      reveal(hit.clusterId);
    }
    goTo({ nodeId: hit.id, to: hit.kind === "thread" ? "node" : "cluster" });
  };

  const pickDockAccount = ({ account, hubId }: CapacityDockAccount) => {
    // The map has an account once it has a thread of it, in both modes. An idle one needs it all.
    const onMap =
      byId.has(hubId) || scene.nodes.some(({ thread }) => thread?.account.key === account.key);

    if (mode !== "accounts" || !onMap) {
      setFleetMapView({
        clusterMode: "accounts",
        ...(onMap
          ? {}
          : { range: null, scope: "all", providerKey: null, accountKey: null, modelKey: null }),
      });
    }
    leaveRail();
    reveal(hubId);
    goTo({ nodeId: hubId, to: "cluster" });
  };

  const clearSelection = () => {
    setSelectedId(null);
    setLiveDrawerOpen(false);
  };
  type CloseChat = (() => void) | null;
  useImperativeHandle<CloseChat, CloseChat>(workflow?.closeChatRef, () =>
    liveThread === null ? null : () => flushSync(clearSelection),
  );
  /** Gives the focus to what a narrow rail leaves in reach. */
  const focusReachable = () => {
    if (narrowRailCoversMap) searchRef.current?.focus({ preventScroll: true });
    else focusMap();
  };
  const closeSelection = () => {
    // Drop `inert` from the covered map before returning focus to it.
    if (sheetCoversMap) flushSync(clearSelection);
    else clearSelection();
    focusReachable();
  };
  const backToClusters = () => {
    closeSelection();
    openRail();
  };
  const changeView = (patch: Parameters<typeof setFleetMapView>[0]) => {
    // Back to fitting, so what the change leaves is never out of sight. The canvas refits by
    // itself to a new scene, but not to other clusters of the same one, hence the second fit.
    fit();
    flightRef.current = "fit";
    setFleetMapView(patch);
  };
  /** For a button that goes away with the change, so its focus must not fall to the page. */
  const changeFromMap = (patch: Parameters<typeof changeView>[0]) => {
    focusMap();
    changeView(patch);
  };
  const clearFilters = () =>
    changeFromMap({
      range: null,
      providerKey: null,
      accountKey: null,
      modelKey: null,
      hiddenClusterIds: new Set(),
    });

  const openRail = () => {
    if (wide) setFleetMapView({ railOpen: true });
    else setDrawerOpen(true);
  };
  const collapseRail = () => {
    leaveRail();
    if (wide) setFleetMapView({ railOpen: false });
  };
  const focusSearch = () => {
    // The search box has to be there before it can take the focus.
    if (!railShown) {
      flushSync(() => {
        setLiveDrawerOpen(false);
        openRail();
      });
    }
    searchRef.current?.focus();
    searchRef.current?.select();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const { key, target } = event;
    // Keys of the chat are its own, and those of a menu or dialog get here only through React.
    if (
      !(target instanceof Element) ||
      !event.currentTarget.contains(target) ||
      target.closest("[data-comb-chat], [data-side-chat-pane]") !== null ||
      event.nativeEvent.isComposing
    ) {
      return;
    }
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (key === "/" && !isEditableFocused(target)) {
      event.preventDefault();
      focusSearch();
      return;
    }
    if ((key === "t" || key === "T") && !event.shiftKey) {
      if (event.repeat || isEditableFocused(target) || urgentNodes.length === 0) return;
      event.preventDefault();
      jumpNextUrgent();
      return;
    }
    if (key !== "Escape") return;
    if (!wide && drawerOpen) leaveRail();
    else if (selectedId !== null) closeSelection();
    else return;
    event.preventDefault();
  };

  // Threads have no project filter here, so filtering to a project hides every other one.
  const otherClusterIds = clusters
    .filter(({ hubId }) => hubId !== selected?.id)
    .map(({ id }) => id);
  const hubFiltered =
    selected?.kind === "project"
      ? otherClusterIds.length > 0 && hiddenCount === otherClusterIds.length
      : (selected?.kind === "provider" && selected.key === providerKey) ||
        (selected?.kind === "account" && selected.key === accountKey);
  const toggleHubFilter = () => {
    if (selected === undefined) return;
    // Without the filter an idle account can leave the map, and the button with it.
    focusReachable();
    if (selected.kind === "project") {
      if (hubFiltered) return changeView({ hiddenClusterIds: new Set() });
      setFleetMapClustersVisible(otherClusterIds, false);
      flyToHub(selected);
      return;
    }
    const picked = hubFiltered ? null : selected.key;
    // An account already says which provider, so only one of the two is picked.
    changeView(
      selected.kind === "account"
        ? { providerKey: null, accountKey: picked }
        : { providerKey: picked, accountKey: null },
    );
  };

  const account = selected?.thread?.account;
  const accountLabel =
    account === undefined ? null : (byId.get(`account:${account.key}`)?.label ?? account.label);
  const capacityOfNode = ({ thread, account }: MapNode) => {
    if (thread !== null) {
      const { provider, environment } = thread;
      return capacityOf({ ...thread.account, provider, environment });
    }
    return account === null ? null : capacityOf(account);
  };

  const neighbors = selected === undefined ? [] : connectedNeighbors(scene, selected.id);

  const attachPane = (node: HTMLElement | null) =>
    node === null ? undefined : observeResize(node, () => setPaneWidth(node.offsetWidth));
  const attachHud = (node: HTMLDivElement | null) =>
    node === null ? undefined : observeResize(node, () => setHudHeight(node.offsetHeight));
  const attachZoomHud = (node: HTMLDivElement | null) =>
    node === null ? undefined : observeResize(node, () => setZoomHudWidth(node.offsetWidth));

  /** The chat narrows the map around its center, which can push a picked orb out of sight. */
  const slidesAway = () =>
    liveThread === null &&
    renderThreadPreview !== undefined &&
    drawer.mode !== "sheet" &&
    paneWidth !== null &&
    Math.abs(doubleClick.fromCenter()) > (paneWidth - drawer.width) / 2 - EDGE_ROOM;

  return (
    <section
      ref={attachPane}
      aria-label="Fleet map"
      data-comb-panel=""
      data-comb-own-search=""
      onKeyDown={onKeyDown}
      onClickCapture={doubleClick.onClickCapture}
      // Clip, not hidden: a hidden box still scrolls to a focused node, away from the camera.
      className="relative flex min-h-0 min-w-0 flex-1 overflow-clip bg-background"
    >
      <FleetMapAnnouncer
        scope={scope}
        mode={mode}
        filtered={filtered}
        hiddenCount={hiddenCount}
        clusterCount={clusters.length}
        reason={reason}
        selected={selected}
      />
      <div className="relative min-w-0 flex-1" inert={mapCovered}>
        <FleetMapCanvas
          ref={canvasRef}
          scene={scene}
          visibleIds={visibleIds}
          hubCapacities={hubCapacities}
          githubMarkedIds={githubSignals.markedNodeIds}
          selectedId={selected?.id ?? null}
          searchMatchIds={searchMatchIds}
          insets={insets}
          labelRight={railCovers ? RAIL_WIDTH : 0}
          initialCamera={initialCamera}
          initialMode={initialCamera === null ? "fit" : "manual"}
          onCameraSettled={(camera, cameraMode) => {
            if (!empty) saveFleetMapCamera({ camera, mode: cameraMode, signature });
          }}
          onHudMetrics={setMetrics}
          onSelectNode={(node, { source }) => {
            const pressed = source === "pointer" ? node.thread : null;
            doubleClick.press(pressed);
            if (pressed !== null && slidesAway()) {
              flightRef.current = { nodeId: node.id, to: "node" };
            }
            select(node.id, node.thread !== null);
            if (node.kind !== "thread") flyToHub(node);
            // A thread under the pointer stays there, or a double click would miss it.
            else if (source === "keyboard") canvasRef.current?.focusNode(node.id, true);
          }}
          onOpenThread={(thread) => {
            doubleClick.press(null);
            onOpen(thread);
          }}
          onClearSelection={clearSelection}
          onFocusSearch={focusSearch}
          onAnchorChange={anchor.move}
        />
        {mapCovered ? null : (
          <FleetMapFilterHud
            ref={attachHud}
            dates={{
              min: days.reduce((a, b) => Math.min(a, b), today),
              max: days.reduce((a, b) => Math.max(a, b), today),
              range,
              onChange: (next) => {
                changeView({ range: next });
              },
            }}
            scope={scope}
            mode={mode}
            shown={shownThreads}
            matching={scene.matching}
            urgentCount={urgentNodes.length}
            coveredRight={coveredRight}
            cornerFree={railShown ? wide : liveThread !== null}
            onNextUrgent={jumpNextUrgent}
            clearable={filtered || hiddenCount > 0}
            onScope={(next) => changeView({ scope: next })}
            onMode={(next) => changeView({ clusterMode: next })}
            onClear={clearFilters}
          />
        )}
        {railShown || liveThread !== null ? null : <FleetMapRailButton onOpen={openRail} />}
        {reason === null ? (
          mapCovered ? null : (
            <FleetMapZoomHud
              ref={attachZoomHud}
              zoomPct={metrics.zoomPct}
              tilted={metrics.tilted}
              coveredRight={coveredRight}
              onZoom={(factor) => canvasRef.current?.zoomBy(factor)}
              onFit={fit}
              onResetTilt={() => canvasRef.current?.resetTilt()}
            />
          )
        ) : (
          <EmptyMap
            reason={reason}
            narrowed={scope !== "all"}
            onClear={clearFilters}
            onShowActive={() => changeFromMap({ scope: "live" })}
            onShowAll={() => changeFromMap({ scope: "all" })}
            onShowClusters={() => changeFromMap({ hiddenClusterIds: new Set() })}
          />
        )}
        {dockShown ? (
          <FleetMapCapacityDock
            accounts={dockAccounts}
            selectedId={selected?.id ?? null}
            compact={metrics.viewportSize.width - coveredRight < NARROW_BREAKPOINT}
            palette={palette}
            maxRightInset={coveredRight + zoomHudWidth + 12}
            onSelectAccount={pickDockAccount}
          />
        ) : null}
        {floating === undefined ? null : (
          <FleetMapSelection
            node={floating}
            neighbors={neighbors}
            accountLabel={accountLabel}
            capacity={capacityOfNode(floating)}
            ready={data.ready}
            filtered={hubFiltered}
            workflow={workflow}
            viewportSize={metrics.viewportSize}
            reservedTop={reservedTop}
            reservedBottom={reservedBottom}
            subscribeAnchor={anchor.subscribe}
            onOpen={onOpen}
            onSelectThread={(threadKey) => {
              const child = byId.get(`thread:${threadKey}`);
              if (child !== undefined) pickNode(child);
            }}
            onToggleFilter={toggleHubFilter}
            onClose={closeSelection}
          />
        )}
      </div>
      {selected === undefined || liveThread === null || renderThreadPreview === undefined ? null : (
        <FleetMapThreadDrawer
          key={liveThread.key}
          thread={liveThread}
          layout={drawer.mode}
          accountLabel={accountLabel ?? liveThread.account.label}
          capacity={capacityOfNode(selected)}
          neighbors={neighbors}
          githubSignal={githubSignals.byThreadKey.get(liveThread.key)}
          workflow={workflow}
          colorOf={colorOf}
          renderThreadPreview={renderThreadPreview}
          onOpenThread={onOpen}
          onPickNode={pickNode}
          onBackToClusters={backToClusters}
          onClose={closeSelection}
        />
      )}
      {railShown ? (
        <FleetMapRail
          overlay={!wide}
          coversMap={narrowRailCoversMap}
          searchRef={searchRef}
          query={query}
          hits={hits}
          info={
            selected === undefined
              ? null
              : {
                  node: selected,
                  workflow,
                  data,
                  capacityOf,
                  githubSignal: githubSignals.byThreadKey.get(selected.key),
                  projectGithubSummary: githubSignals.byProjectKey.get(selected.key),
                  neighbors,
                  accountLabel,
                  capacity: capacityOfNode(selected),
                  ready: data.ready,
                  filtered: hubFiltered,
                  onOpenThread: onOpen,
                  onPickNode: pickNode,
                  onToggleFilter: toggleHubFilter,
                  onClose: closeSelection,
                }
          }
          mode={mode}
          clusters={clusters}
          hubCapacities={hubCapacities}
          hiddenClusterIds={hiddenClusterIds}
          colorOf={colorOf}
          clusterColorOf={({ colorKey }) => clusterSwatchColor(colorKey, palette)}
          onQuery={setQuery}
          onPickHit={pickHit}
          onToggleCluster={toggleFleetMapCluster}
          onToggleAll={(visible) =>
            setFleetMapClustersVisible(
              clusters.map(({ id }) => id),
              visible,
            )
          }
          onPickCluster={pickCluster}
          onCollapse={collapseRail}
        />
      ) : null}
    </section>
  );
}

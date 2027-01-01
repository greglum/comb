/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type Ref, useId, useImperativeHandle, useLayoutEffect, useState } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { observeResize } from "../../lib/observeResize";
import { PULSE_LABELS } from "../labels";
import { getCombThemeSnapshot, subscribeCombTheme } from "../themeTokens";
import type { CombThread } from "../types";
import { sameHubCapacities } from "./fleetMapCapacity";
import { sameNodeIdSet } from "./fleetMapGithub";
import { connectedLineage } from "./fleetMapGraph";
import { createLogoLoader } from "./fleetMapLogos";
import { buildMapPalette } from "./fleetMapPalette";
import {
  createRenderResources,
  hitTestNode,
  nodeToward,
  paintScene,
  projectScene,
  type RenderResources,
  type SceneProjection,
} from "./fleetMapRenderer";
import type {
  Bounds,
  Camera,
  CameraMode,
  FleetMapCanvasHandle,
  HubCapacities,
  Insets,
  LineageSet,
  MapNode,
  MapScene,
  ViewportSize,
} from "./fleetMapTypes";
import {
  boundsInDepth,
  clamp,
  createCameraLoop,
  fitCamera,
  focusNodeCamera,
  hasArea,
  MAX_TILT,
  MIN_ZOOM,
  projectNodeRect,
  revealCamera,
  zoomAt,
} from "./fleetMapViewport";

export interface FleetMapCanvasProps {
  readonly ref?: Ref<FleetMapCanvasHandle>;
  readonly scene: MapScene;
  readonly visibleIds: ReadonlySet<string>;
  readonly selectedId: string | null;
  readonly searchMatchIds: ReadonlySet<string> | null;
  /** What each account hub has left. A change repaints the map and moves nothing. */
  readonly hubCapacities?: HubCapacities | undefined;
  /** The threads with a GitHub pip. A change repaints the map and moves nothing. */
  readonly githubMarkedIds?: ReadonlySet<string> | undefined;
  readonly insets: Insets;
  /** What the open rail covers at the right. Labels keep clear of it, and the camera does not move. */
  readonly labelRight?: number | undefined;
  readonly initialCamera: Camera | null;
  readonly initialMode: CameraMode;
  /** After a gesture or a flight ends, never while one runs. */
  readonly onCameraSettled: (camera: Camera, mode: CameraMode) => void;
  /** Once the camera rests, so that a gesture never renders the map around the canvas. */
  readonly onHudMetrics: (metrics: {
    readonly zoomPct: number;
    readonly tilted: boolean;
    readonly viewportSize: ViewportSize;
  }) => void;
  readonly onSelectNode: (node: MapNode, meta: { readonly source: "pointer" | "keyboard" }) => void;
  readonly onOpenThread: (thread: CombThread) => void;
  readonly onClearSelection: () => void;
  readonly onFocusSearch: () => void;
  /** Where the selected orb is on screen, in the same frame it is painted there. */
  readonly onAnchorChange?: (rect: Bounds | null) => void;
}

const DRAG_THRESHOLD = 4;
const WHEEL_SETTLE_MS = 120;
/** Dragging about 190px tilts the map all the way. */
const TILT_PER_PX = 0.0015;
const ZOOM_STEP = 1.25;
/** Room around a fitted map for the labels under its outermost orbs, in world px. */
const FIT_PADDING = 44;
/** A lone cluster may come closer than the whole map, near enough to read its threads. */
const CLUSTER_FIT_SCALE = 1.6;
const REVEAL_PADDING = 28;

const DIRECTIONS: Readonly<Record<string, readonly [x: number, y: number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const isSameSize = (a: ViewportSize, b: ViewportSize) =>
  a.width === b.width && a.height === b.height;
const isSameInsets = (a: Insets, b: Insets) =>
  a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
const isSameRect = (a: Bounds | null, b: Bounds | null) =>
  a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && isSameSize(a, b));

type ControllerOptions = Omit<FleetMapCanvasProps, "ref">;
interface KeyPress {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly repeat: boolean;
  preventDefault(): void;
}

/** Holds everything that moves outside React, so gestures and hovers paint without rendering. */
function createMapController(
  initial: ControllerOptions,
  onActiveChange: (id: string | null) => void,
) {
  let options = initial;
  let mode: CameraMode = initial.initialMode;
  /** False until there is a scene and a size to fit it to. */
  let placed = false;
  let size: ViewportSize = { width: 0, height: 0 };
  let host: HTMLElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let context: CanvasRenderingContext2D | null = null;
  let resources: RenderResources | null = null;
  /** What the pointer hits. Null once the scene changes, until something asks for it again. */
  let projection: SceneProjection | null = null;
  let lineage: { readonly id: string; readonly set: LineageSet | null } | null = null;
  let hoveredId: string | null = null;
  let activeId: string | null = null;
  let keyboardFocus = false;
  let pointer: { readonly x: number; readonly y: number } | null = null;
  let press: {
    readonly pointerId: number;
    readonly node: MapNode | null;
    readonly tilts: boolean;
    x: number;
    y: number;
    dragging: boolean;
  } | null = null;
  let swallowClick = false;
  /** What the first click of a double click hit. The map may slide from under the second. */
  let firstClick: MapNode | null = null;
  let settleTimer: number | null = null;
  let anchor: Bounds | null = null;
  let hud: Parameters<FleetMapCanvasProps["onHudMetrics"]>[0] | null = null;

  const visibleNode = (id: string | null) =>
    id !== null && options.visibleIds.has(id) ? options.scene.byId.get(id) : undefined;

  const litLineage = (): LineageSet | null => {
    const id = visibleNode(hoveredId)?.id ?? visibleNode(options.selectedId)?.id;
    if (id === undefined) return null;
    if (lineage?.id !== id) lineage = { id, set: connectedLineage(options.scene, id) };
    return lineage.set;
  };

  const paint = (camera: Camera) => {
    if (canvas === null || context === null || resources === null || !hasArea(size)) return;
    const { scene, visibleIds, insets, selectedId, searchMatchIds } = options;
    const width = Math.round(size.width * resources.dpr);
    const height = Math.round(size.height * resources.dpr);
    // Setting either one clears the canvas, so it waits for the frame that fills it again.
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.setTransform(resources.dpr, 0, 0, resources.dpr, 0, 0);
    projection = projectScene(scene, visibleIds, camera, size, insets);
    paintScene(context, resources, {
      scene,
      projection,
      camera,
      viewport: size,
      insets,
      labelRight: options.labelRight,
      lineage: litLineage(),
      hoveredId,
      selectedId,
      focusedId: keyboardFocus ? activeId : null,
      searchMatchIds,
      hubCapacities: options.hubCapacities,
      githubMarkedIds: options.githubMarkedIds,
      logos: logos.images,
    });
    const selected = visibleNode(selectedId);
    const rect = selected === undefined ? null : projectNodeRect(selected, camera, size, insets);
    if (isSameRect(rect, anchor)) return;
    anchor = rect;
    options.onAnchorChange?.(rect);
  };

  const publishHud = () => {
    if (!hasArea(size)) return;
    const { scale, tiltX, tiltY } = loop.getCamera();
    const next = {
      zoomPct: Math.round(scale * 100),
      tilted: Math.abs(tiltX) > 0.001 || Math.abs(tiltY) > 0.001,
      viewportSize: size,
    };
    if (
      hud !== null &&
      hud.zoomPct === next.zoomPct &&
      hud.tilted === next.tilted &&
      isSameSize(hud.viewportSize, size)
    )
      return;
    hud = next;
    options.onHudMetrics(next);
  };

  const project = (): SceneProjection =>
    (projection ??= projectScene(
      options.scene,
      options.visibleIds,
      loop.getCamera(),
      size,
      options.insets,
    ));
  const nodeAt = (point: { readonly x: number; readonly y: number }) =>
    hitTestNode(project().projected, point.x, point.y)?.node ?? null;

  const setHover = (id: string | null) => {
    if (press?.dragging !== true && canvas !== null)
      canvas.style.cursor = id === null ? "grab" : "pointer";
    if (id === hoveredId) return;
    hoveredId = id;
    loop.invalidate();
  };
  const refreshHover = () => setHover(pointer === null ? null : (nodeAt(pointer)?.id ?? null));

  const clearSettleTimer = () => {
    if (settleTimer !== null) window.clearTimeout(settleTimer);
    settleTimer = null;
  };
  const settle = () => {
    clearSettleTimer();
    // The end of the drag settles for both.
    if (press?.dragging === true) return;
    projection = null;
    refreshHover();
    publishHud();
    options.onCameraSettled(loop.getCamera(), mode);
  };

  const loop = createCameraLoop({
    camera: initial.initialCamera ?? { x: 0, y: 0, scale: 1, tiltX: 0, tiltY: 0 },
    paint,
    prefersReducedMotion: () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    onLanded: settle,
  });
  const logos = createLogoLoader(() => loop.invalidate());

  const fitted = (): Camera => {
    const { nodes } = options.scene;
    const visible = nodes.filter(({ id }) => options.visibleIds.has(id));
    // With every cluster hidden it fits them all, so one that comes back is in view.
    const bounds = boundsInDepth(visible.length > 0 ? visible : nodes, FIT_PADDING);
    return bounds === null ? loop.heading() : fitCamera(bounds, size, options.insets);
  };
  /** A fit below MIN_ZOOM stays within reach, and a pinch from there does not snap up. */
  const minScale = () =>
    Math.min(MIN_ZOOM, loop.getCamera().scale, loop.heading().scale, fitted().scale);

  const flyTo = (nextMode: CameraMode, to: Camera) => {
    // Until the first fit there is nothing to move, and that fit shows everything.
    if (!placed) return;
    clearSettleTimer();
    mode = nextMode;
    loop.flyTo(to);
  };
  const followGesture = (camera: Camera) => {
    mode = "manual";
    loop.moveTo(camera);
  };
  const fit = () => flyTo("fit", fitted());
  const reveal = (node: MapNode) => {
    const { insets } = options;
    const roomy: Insets = {
      top: insets.top + REVEAL_PADDING,
      right: insets.right + REVEAL_PADDING,
      bottom: insets.bottom + REVEAL_PADDING,
      left: insets.left + REVEAL_PADDING,
    };
    const from = loop.heading();
    // Both sets of insets have to share a center, which the same padding on each side does.
    const to = revealCamera(from, node, size, roomy);
    if (to !== null) flyTo("manual", to);
  };
  const zoomBy = (factor: number) => {
    const { insets } = options;
    const x = (insets.left + size.width - insets.right) / 2;
    const y = (insets.top + size.height - insets.bottom) / 2;
    flyTo("manual", zoomAt(loop.heading(), x, y, 0, factor, size, insets, minScale()));
  };

  /** Puts the first camera up without a flight, and refits after the room for the map changed. */
  const place = () => {
    if (!hasArea(size)) return;
    if (!placed) {
      if (options.scene.nodes.length === 0) return;
      placed = true;
      if (mode === "manual" && options.initialCamera !== null) return loop.invalidate();
      mode = "fit";
    }
    if (mode === "fit") loop.moveTo(fitted());
    else loop.invalidate();
  };

  const setActive = (id: string | null) => {
    if (id === activeId) return;
    activeId = id;
    onActiveChange(id);
    loop.invalidate();
  };
  const setKeyboardFocus = (next: boolean) => {
    if (next === keyboardFocus) return;
    keyboardFocus = next;
    loop.invalidate();
  };
  /** Where the arrow keys start: the selected node, or else the one closest to the center. */
  const firstActive = (): MapNode | undefined => {
    const selected = visibleNode(options.selectedId);
    if (selected !== undefined) return selected;
    const distance = ({ sx, sy }: { readonly sx: number; readonly sy: number }) =>
      Math.hypot(sx - size.width / 2, sy - size.height / 2);
    return project().projected.toSorted((a, b) => distance(a) - distance(b))[0]?.node;
  };

  const localPoint = (event: MouseEvent) => {
    const rect = canvas?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    if (!placed) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
    const camera = loop.getCamera();
    if (event.ctrlKey || event.metaKey) {
      const point = localPoint(event);
      // A notch of a mouse wheel is far larger than a step of a pinch.
      const factor = Math.exp(-clamp(event.deltaY * unit, -40, 40) * 0.01);
      const z = nodeAt(point)?.z ?? 0;
      followGesture(zoomAt(camera, point.x, point.y, z, factor, size, options.insets, minScale()));
    } else {
      followGesture({
        ...camera,
        x: camera.x + (event.deltaX * unit) / camera.scale,
        y: camera.y + (event.deltaY * unit) / camera.scale,
      });
    }
    // The browser never says when a wheel gesture is over.
    clearSettleTimer();
    settleTimer = window.setTimeout(settle, WHEEL_SETTLE_MS);
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    swallowClick = false;
    setKeyboardFocus(false);
    if (event.button !== 0 || !placed) return;
    press = {
      pointerId: event.pointerId,
      node: nodeAt(localPoint(event)),
      tilts: event.shiftKey,
      x: event.clientX,
      y: event.clientY,
      dragging: false,
    };
  };
  const endPress = (event: PointerEvent) => {
    if (press?.pointerId !== event.pointerId || !press.dragging) return;
    press.dragging = false;
    settle();
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    pointer = localPoint(event);
    // Before the capture, a release outside the map goes unheard.
    if (press === null || (event.buttons & 1) === 0) {
      endPress(event);
      press = null;
      refreshHover();
      return;
    }
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!press.dragging) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      press.dragging = true;
      swallowClick = true;
      canvas?.setPointerCapture(event.pointerId);
      if (canvas !== null) canvas.style.cursor = press.tilts ? "move" : "grabbing";
    }
    press.x = event.clientX;
    press.y = event.clientY;
    const camera = loop.getCamera();
    if (press.tilts) {
      followGesture({
        ...camera,
        tiltX: clamp(camera.tiltX + dx * TILT_PER_PX, -MAX_TILT, MAX_TILT),
        tiltY: clamp(camera.tiltY + dy * TILT_PER_PX, -MAX_TILT, MAX_TILT),
      });
    } else {
      followGesture({
        ...camera,
        x: camera.x - dx / camera.scale,
        y: camera.y - dy / camera.scale,
      });
    }
  };
  const onPointerLeave = () => {
    pointer = null;
    if (press?.dragging !== true) setHover(null);
  };
  const onClick = (event: MouseEvent) => {
    const node = press?.node ?? nodeAt(localPoint(event));
    press = null;
    if (swallowClick || !placed) return;
    if (event.detail >= 2) {
      // The first click already chose what this one belongs to.
      if (event.detail > 2) return;
      if (firstClick === null) fit();
      else if (firstClick.thread !== null) options.onOpenThread(firstClick.thread);
      return;
    }
    firstClick = node;
    if (node === null) return options.onClearSelection();
    setActive(node.id);
    options.onSelectNode(node, { source: "pointer" });
  };

  const readTheme = () => {
    if (host === null) return;
    const palette = buildMapPalette(getCombThemeSnapshot());
    const dpr = window.devicePixelRatio || 1;
    const { fontFamily } = getComputedStyle(host);
    if (
      resources?.palette.signature === palette.signature &&
      resources.dpr === dpr &&
      resources.fontFamily === fontFamily
    )
      return;
    resources = createRenderResources(palette, dpr, fontFamily);
    logos.read(host);
    loop.invalidate();
  };
  /** Moving the window to another display changes the DPR and not always the size. */
  const watchDpr = (signal: AbortSignal) => {
    window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`).addEventListener(
      "change",
      () => {
        readTheme();
        watchDpr(signal);
      },
      { once: true, signal },
    );
  };

  const measure = ({ clientWidth: width, clientHeight: height }: HTMLElement) => {
    if (isSameSize({ width, height }, size)) return false;
    size = { width, height };
    projection = null;
    return true;
  };

  const attach = (node: HTMLDivElement | null) => {
    const surface = node?.querySelector("canvas") ?? null;
    if (node === null || surface === null) return;
    host = node;
    canvas = surface;
    context = surface.getContext("2d", { alpha: false });
    loop.start();
    const unsubscribeTheme = subscribeCombTheme(readTheme);
    readTheme();
    measure(node);
    // A new canvas is blank, even when nothing else changed.
    loop.invalidate();
    const listeners = new AbortController();
    const { signal } = listeners;
    surface.addEventListener("wheel", onWheel, { passive: false, signal });
    surface.addEventListener("pointerdown", onPointerDown, { signal });
    surface.addEventListener("pointermove", onPointerMove, { signal });
    surface.addEventListener("pointerleave", onPointerLeave, { signal });
    for (const end of ["pointerup", "pointercancel", "lostpointercapture"] as const)
      surface.addEventListener(end, endPress, { signal });
    surface.addEventListener("click", onClick, { signal });
    watchDpr(signal);
    const unobserve = observeResize(node, () => {
      if (!measure(node)) return;
      place();
      loop.flush();
      publishHud();
    });
    // The UI font is a root style too, and a change of it alone leaves every color as it was.
    const fonts = new MutationObserver(readTheme);
    fonts.observe(document.documentElement, { attributeFilter: ["style"] });
    // Titles measured in the fallback font would keep the wrong width.
    if (document.fonts.status === "loading")
      void document.fonts.ready.then(() => {
        if (signal.aborted) return;
        resources = null;
        readTheme();
      });
    return () => {
      listeners.abort();
      unobserve();
      unsubscribeTheme();
      fonts.disconnect();
      // Leaving mid-move still saves where the map was going.
      const moving = loop.isFlying() || settleTimer !== null || press?.dragging === true;
      loop.stop();
      clearSettleTimer();
      press = pointer = null;
      hoveredId = null;
      if (moving) options.onCameraSettled(loop.getCamera(), mode);
      host = canvas = context = null;
    };
  };

  const handle: FleetMapCanvasHandle = {
    fit,
    fitCluster: (clusterId) => {
      const cluster = options.scene.clusterById.get(clusterId);
      if (cluster === undefined) return;
      const members = [cluster.hubId, ...cluster.memberIds].flatMap((id) => visibleNode(id) ?? []);
      const bounds = boundsInDepth(members, FIT_PADDING);
      if (bounds === null) return;
      flyTo("manual", fitCamera(bounds, size, options.insets, CLUSTER_FIT_SCALE));
    },
    fitBounds: (bounds) =>
      flyTo("manual", fitCamera(bounds, size, options.insets, CLUSTER_FIT_SCALE)),
    focusNode: (nodeId, zoomIn = false) => {
      const node = options.scene.byId.get(nodeId);
      if (node !== undefined) flyTo("manual", focusNodeCamera(node, loop.heading().scale, zoomIn));
    },
    zoomBy,
    resetTilt: () => flyTo(mode, { ...loop.heading(), tiltX: 0, tiltY: 0 }),
    rest: () => {
      press = null;
      loop.moveTo(loop.heading());
      settle();
    },
    focus: () => host?.focus({ preventScroll: true }),
  };

  return {
    attach,
    handle,
    /** Takes what React committed. Callbacks are new on every render and never paint. */
    update: (next: ControllerOptions) => {
      const last = options;
      options = next;
      const sceneChanged =
        next.scene !== last.scene ||
        // By value, since every render of the map makes this set again.
        !sameNodeIdSet(next.visibleIds, last.visibleIds);
      const insetsChanged = !isSameInsets(next.insets, last.insets);
      const capacitiesChanged = !sameHubCapacities(next.hubCapacities, last.hubCapacities);
      if (sceneChanged || insetsChanged) projection = null;
      if (next.scene !== last.scene) lineage = null;
      if (visibleNode(hoveredId) === undefined) hoveredId = null;
      if (
        next.selectedId !== last.selectedId &&
        next.selectedId !== null &&
        visibleNode(next.selectedId) !== undefined
      ) {
        setActive(next.selectedId);
      } else if (activeId !== null && visibleNode(activeId) === undefined) {
        setActive(null);
      }
      if (host !== null && sceneChanged) logos.read(host);
      if (!placed) {
        place();
        publishHud();
      } else if (next.scene.signature !== last.scene.signature && mode === "fit") {
        if (next.scene.nodes.length > 0) fit();
        else loop.invalidate();
      } else if (insetsChanged && mode === "fit") {
        place();
        publishHud();
      } else if (
        sceneChanged ||
        insetsChanged ||
        next.labelRight !== last.labelRight ||
        next.selectedId !== last.selectedId ||
        next.searchMatchIds !== last.searchMatchIds ||
        capacitiesChanged ||
        !sameNodeIdSet(next.githubMarkedIds, last.githubMarkedIds)
      ) {
        loop.invalidate();
      }
    },
    onFocus: () => {
      if (host?.matches(":focus-visible") !== true) return;
      setKeyboardFocus(true);
      if (activeId === null) setActive(firstActive()?.id ?? null);
    },
    onBlur: () => setKeyboardFocus(false),
    selectOption: (node: MapNode) => {
      setActive(node.id);
      options.onSelectNode(node, { source: "keyboard" });
    },
    onKeyDown: (event: KeyPress) => {
      const { key } = event;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const direction = DIRECTIONS[key];
      if (direction !== undefined) {
        event.preventDefault();
        setKeyboardFocus(true);
        const next =
          activeId === null
            ? firstActive()
            : nodeToward(project().projected, activeId, direction)?.node;
        if (next === undefined) return;
        setActive(next.id);
        reveal(next);
        return;
      }
      if (key === "Escape") {
        // With nothing to clear, whatever is around the map may want it.
        if (options.selectedId !== null) event.preventDefault();
        options.onClearSelection();
        return;
      }
      if (key === "Enter" || key === " ") {
        // A key still held from the button that gave the map its focus must not pick a node.
        const active = event.repeat ? undefined : visibleNode(activeId);
        if (active !== undefined) options.onSelectNode(active, { source: "keyboard" });
      } else if (key === "+" || key === "=") zoomBy(ZOOM_STEP);
      else if (key === "-") zoomBy(1 / ZOOM_STEP);
      else if (key === "0") fit();
      else if (key === "/") options.onFocusSearch();
      else return;
      event.preventDefault();
    },
  };
}

function optionLabel(
  { kind, label, state, activeCount, totalCount }: MapNode,
  hasGithubActivity: boolean,
): string {
  if (kind === "thread")
    return `${label}${state === null ? "" : `, ${PULSE_LABELS[state]}`}${hasGithubActivity ? ", has GitHub activity" : ""}`;
  return `${label}, ${kind}, ${activeCount} of ${totalCount} active`;
}

/** The map itself: a canvas for the eyes, and a list box with the same nodes for the rest. */
export function FleetMapCanvas({ ref, ...options }: FleetMapCanvasProps) {
  const { scene, visibleIds, selectedId, githubMarkedIds } = options;
  const [activeId, setActiveId] = useState<string | null>(null);
  const [controller] = useState(() => createMapController(options, setActiveId));
  const baseId = useId();
  useImperativeHandle(ref, () => controller.handle, [controller]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the committed scene to the canvas, which lives outside React, before the browser paints
  useLayoutEffect(() => controller.update(options));

  const nodes = scene.nodes.filter(({ id }) => visibleIds.has(id));
  // By place, since a node id may hold spaces, which aria-activedescendant would split at.
  const activeIndex = activeId === null ? -1 : nodes.findIndex(({ id }) => id === activeId);

  return (
    <div
      ref={controller.attach}
      role="listbox"
      aria-label="Fleet map constellation"
      aria-activedescendant={activeIndex < 0 ? undefined : `${baseId}-${activeIndex}`}
      tabIndex={0}
      onFocus={controller.onFocus}
      onBlur={controller.onBlur}
      onKeyDown={controller.onKeyDown}
      className="absolute inset-0 overflow-clip outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <canvas aria-hidden="true" className="absolute inset-0 size-full touch-none" />
      <div hidden>
        {scene.nodes.map(({ id, kind, providerKey, label }) =>
          // A custom endpoint has no logo, only the mark of the protocol it speaks.
          kind === "provider" && providerKey !== null && providerKey !== "openaiCompatible" ? (
            <span key={id} data-provider-logo={providerKey}>
              <ProviderInstanceIcon
                driverKind={ProviderDriverKind.make(providerKey)}
                displayName={label}
              />
            </span>
          ) : null,
        )}
      </div>
      {nodes.map((node, index) => (
        <div
          key={node.id}
          id={`${baseId}-${index}`}
          role="option"
          aria-selected={node.id === selectedId}
          className="sr-only"
          onClick={() => controller.selectOption(node)}
        >
          {optionLabel(node, githubMarkedIds?.has(node.id) === true)}
        </div>
      ))}
    </div>
  );
}

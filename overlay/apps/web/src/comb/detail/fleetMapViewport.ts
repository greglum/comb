import type { Bounds, Camera, Insets, MapNode, ViewportSize } from "./fleetMapTypes";

export type { Bounds, Camera, CameraMode, Insets, ViewportSize } from "./fleetMapTypes";

/** How far the eye is from the plane at z = 0. A smaller value deepens the perspective. */
export const FOCAL_LENGTH = 640;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4.0;
export const MAX_AUTO_FIT_SCALE = 1.25;
export const MAX_TILT = 0.28;
export const ANIMATION_MS = 220;

const MIN_FIT_SCALE = 0.05;
/** The least a fly-in to a node zooms to, enough for thread titles. */
const FOCUS_SCALE = 1.35;
const VISIBLE_TOLERANCE = 0.5;

export const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);
export const hasArea = ({ width, height }: ViewportSize) => width > 0 && height > 0;

type DepthPoint = Pick<MapNode, "x" | "y" | "z" | "radius">;

/** How much closer things at `z` look. Nothing gets as far as the eye. */
const perspective = (z: number) => FOCAL_LENGTH / (FOCAL_LENGTH - Math.min(z, FOCAL_LENGTH * 0.9));

const usableCenter = (viewport: ViewportSize, insets: Insets) => ({
  centerX: insets.left + (viewport.width - insets.left - insets.right) / 2,
  centerY: insets.top + (viewport.height - insets.top - insets.bottom) / 2,
});

export function projectPoint(
  x: number,
  y: number,
  z: number,
  camera: Camera,
  viewport: ViewportSize,
  insets: Insets,
): { readonly sx: number; readonly sy: number; readonly depthScale: number } {
  const { centerX, centerY } = usableCenter(viewport, insets);
  const depthScale = perspective(z);
  const k = camera.scale * depthScale;
  return {
    sx: centerX + (x - camera.x + z * camera.tiltX) * k,
    sy: centerY + (y - camera.y + z * camera.tiltY) * k,
    depthScale,
  };
}

/** The world point at depth `z` that is drawn at a point on screen. */
export function unprojectPoint(
  sx: number,
  sy: number,
  z: number,
  camera: Camera,
  viewport: ViewportSize,
  insets: Insets,
): { readonly x: number; readonly y: number } {
  const { centerX, centerY } = usableCenter(viewport, insets);
  const k = camera.scale * perspective(z);
  return {
    x: camera.x + (sx - centerX) / k - z * camera.tiltX,
    y: camera.y + (sy - centerY) / k - z * camera.tiltY,
  };
}

/** Goes below MIN_ZOOM when it has to, so that every node of a large fleet is on screen. */
export function fitCamera(
  bounds: Bounds,
  viewport: ViewportSize,
  insets: Insets,
  maxScale = MAX_AUTO_FIT_SCALE,
): Camera {
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  if (!hasArea(bounds) || !hasArea(viewport)) return { x, y, scale: 1, tiltX: 0, tiltY: 0 };
  const width = Math.max(1, viewport.width - insets.left - insets.right);
  const height = Math.max(1, viewport.height - insets.top - insets.bottom);
  const fill = Math.min(width / bounds.width, height / bounds.height, maxScale);
  return { x, y, scale: Math.max(MIN_FIT_SCALE, fill), tiltX: 0, tiltY: 0 };
}

/**
 * The bounds to give `fitCamera` so that nodes nearer than z = 0, which perspective pushes
 * outward, still end up on screen. Null without nodes.
 */
export function boundsInDepth(nodes: Iterable<DepthPoint>, padding = 0): Bounds | null {
  const points = [...nodes];
  if (points.length === 0) return null;
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y, radius } of points) {
    left = Math.min(left, x - radius);
    top = Math.min(top, y - radius);
    right = Math.max(right, x + radius);
    bottom = Math.max(bottom, y + radius);
  }
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  let halfWidth = 0;
  let halfHeight = 0;
  for (const { x, y, z, radius } of points) {
    const depthScale = perspective(z);
    halfWidth = Math.max(halfWidth, (Math.abs(x - centerX) + radius) * depthScale);
    halfHeight = Math.max(halfHeight, (Math.abs(y - centerY) + radius) * depthScale);
  }
  halfWidth += padding;
  halfHeight += padding;
  return {
    x: centerX - halfWidth,
    y: centerY - halfHeight,
    width: halfWidth * 2,
    height: halfHeight * 2,
  };
}

/** Multiplies the zoom by `factor` and keeps what is under the pointer at depth `z` in place. */
export function zoomAt(
  camera: Camera,
  pointerX: number,
  pointerY: number,
  z: number,
  factor: number,
  viewport: ViewportSize,
  insets: Insets,
  minScale: number,
  maxScale = MAX_ZOOM,
): Camera {
  const scale = clamp(camera.scale * factor, minScale, maxScale);
  const before = unprojectPoint(pointerX, pointerY, z, camera, viewport, insets);
  const after = unprojectPoint(pointerX, pointerY, z, { ...camera, scale }, viewport, insets);
  return {
    ...camera,
    x: camera.x + before.x - after.x,
    y: camera.y + before.y - after.y,
    scale,
  };
}

/** How far a span moves to lie within `low..high`. One too long to fit is centered. */
function shiftInto(start: number, length: number, low: number, high: number): number {
  if (length > high - low) return (low + high - length) / 2 - start;
  return start < low ? low - start : Math.min(0, high - start - length);
}

function projectRect(
  { x, y, z, radius }: DepthPoint,
  camera: Camera,
  viewport: ViewportSize,
  insets: Insets,
): Bounds {
  const { sx, sy, depthScale } = projectPoint(x, y, z, camera, viewport, insets);
  const sr = radius * camera.scale * depthScale;
  return { x: sx - sr, y: sy - sr, width: sr * 2, height: sr * 2 };
}

/** The shortest pan that shows all of `node`, or null when it is already in view. */
export function revealCamera(
  camera: Camera,
  node: { readonly x: number; readonly y: number; readonly z: number; readonly radius: number },
  viewport: ViewportSize,
  insets: Insets,
): Camera | null {
  if (!hasArea(viewport)) return null;
  const rect = projectRect(node, camera, viewport, insets);
  const dx = shiftInto(rect.x, rect.width, insets.left, viewport.width - insets.right);
  const dy = shiftInto(rect.y, rect.height, insets.top, viewport.height - insets.bottom);
  if (Math.abs(dx) < VISIBLE_TOLERANCE && Math.abs(dy) < VISIBLE_TOLERANCE) return null;
  const k = camera.scale * perspective(node.z);
  return { ...camera, x: camera.x - dx / k, y: camera.y - dy / k };
}

/** Looks straight at `node`. The tilt resets, since it would push a node with depth off center. */
export function focusNodeCamera(
  node: { readonly x: number; readonly y: number; readonly z: number; readonly radius: number },
  currentScale: number,
  zoomIn = false,
): Camera {
  const scale = Math.min(MAX_ZOOM, zoomIn ? Math.max(currentScale, FOCUS_SCALE) : currentScale);
  return { x: node.x, y: node.y, scale, tiltX: 0, tiltY: 0 };
}

export function projectNodeRect(
  node: MapNode,
  camera: Camera,
  viewport: ViewportSize,
  insets: Insets,
): Bounds {
  return projectRect(node, camera, viewport, insets);
}

function mixCamera(from: Camera, to: Camera, progress: number): Camera {
  const eased = 1 - (1 - progress) ** 3;
  const mix = (a: number, b: number) => a + (b - a) * eased;
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    // By ratio, so that zooming in and out look equally fast all the way.
    scale: from.scale * (to.scale / from.scale) ** eased,
    tiltX: mix(from.tiltX, to.tiltX),
    tiltY: mix(from.tiltY, to.tiltY),
  };
}

export interface CameraLoopOptions {
  readonly camera: Camera;
  readonly paint: (camera: Camera) => void;
  readonly prefersReducedMotion: () => boolean;
  /** After the last frame of a flight. A flight that a gesture takes over never lands. */
  readonly onLanded: () => void;
}

/**
 * Owns the camera and the only `requestAnimationFrame` of the map. It paints on demand: at most
 * one frame is ever queued, and a map at rest has none.
 */
export function createCameraLoop({
  camera: initial,
  paint,
  prefersReducedMotion,
  onLanded,
}: CameraLoopOptions) {
  let camera = initial;
  let flight: { readonly from: Camera; readonly to: Camera; start: number | null } | null = null;
  let frameId: number | null = null;
  let running = true;

  const invalidate = () => {
    if (running && frameId === null) frameId = requestAnimationFrame(draw);
  };
  function draw(now: number) {
    frameId = null;
    let moving = false;
    let landed = false;
    if (flight !== null) {
      flight.start ??= now;
      const elapsed = now - flight.start;
      moving = elapsed < ANIMATION_MS;
      landed = !moving;
      camera = moving ? mixCamera(flight.from, flight.to, elapsed / ANIMATION_MS) : flight.to;
      if (landed) flight = null;
    }
    paint(camera);
    if (moving) invalidate();
    // What hears of the paint may have sent the camera on already.
    if (landed && flight === null) onLanded();
  }

  return {
    invalidate,
    getCamera: () => camera,
    /** Where the camera is going, so that quick presses of a zoom button add up. */
    heading: () => flight?.to ?? camera,
    isFlying: () => flight !== null,
    /** Follows a gesture, which takes over from any flight. */
    moveTo: (next: Camera) => {
      flight = null;
      camera = next;
      invalidate();
    },
    flyTo: (to: Camera) => {
      if (prefersReducedMotion()) {
        flight = null;
        camera = to;
        invalidate();
        onLanded();
        return;
      }
      flight = { from: camera, to, start: null };
      invalidate();
    },
    /** Paints now, for a resize, which would otherwise show one stretched frame. */
    flush: () => {
      if (!running) return;
      if (frameId !== null) cancelAnimationFrame(frameId);
      frameId = null;
      paint(camera);
      if (flight !== null) invalidate();
    },
    start: () => {
      running = true;
    },
    /** Drops the queued frame and ends any flight where it was going. */
    stop: () => {
      running = false;
      if (frameId !== null) cancelAnimationFrame(frameId);
      frameId = null;
      camera = flight?.to ?? camera;
      flight = null;
    },
  };
}

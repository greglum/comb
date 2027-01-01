export const INSPECTOR_WIDTH = 304;
export const INSPECTOR_MAX_HEIGHT = 360;
export const NODE_GAP = 12;
export const DOCK_MARGIN = 16;
export const NARROW_BREAKPOINT = 560;

/** Edges in viewport coordinates, which a `DOMRect` relative to the viewport also satisfies. */
export interface AnchorRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface InspectorPosition {
  readonly mode: "anchored" | "dock" | "sheet";
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

/**
 * Puts the inspector right of, left of or below its node, whichever first fits whole between the
 * reserved bands. With no room beside the node it docks bottom left, or becomes a sheet when narrow.
 */
export function computeInspectorPosition({
  anchorRect,
  inspectorHeight,
  viewport,
  reservedTop,
  reservedBottom,
}: {
  readonly anchorRect: AnchorRect;
  readonly inspectorHeight: number;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly reservedTop: number;
  readonly reservedBottom: number;
}): InspectorPosition {
  const floor = viewport.height - reservedBottom;
  const docked = {
    left: DOCK_MARGIN,
    top: Math.max(reservedTop, floor - inspectorHeight),
  };
  if (viewport.width < NARROW_BREAKPOINT) {
    return { mode: "sheet", ...docked, width: Math.max(0, viewport.width - 2 * DOCK_MARGIN) };
  }

  const beside = [
    { left: anchorRect.right + NODE_GAP, top: anchorRect.top },
    { left: anchorRect.left - NODE_GAP - INSPECTOR_WIDTH, top: anchorRect.top },
    { left: anchorRect.left, top: anchorRect.bottom + NODE_GAP },
  ].find(
    ({ left, top }) =>
      left >= DOCK_MARGIN &&
      left + INSPECTOR_WIDTH <= viewport.width - DOCK_MARGIN &&
      top >= reservedTop &&
      top + inspectorHeight <= floor,
  );
  return beside === undefined
    ? { mode: "dock", ...docked, width: INSPECTOR_WIDTH }
    : { mode: "anchored", ...beside, width: INSPECTOR_WIDTH };
}

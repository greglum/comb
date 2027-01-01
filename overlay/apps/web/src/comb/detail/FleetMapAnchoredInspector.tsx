import { type ComponentProps, useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { FleetMapThreadInspector } from "./FleetMapInspector";
import {
  computeInspectorPosition,
  DOCK_MARGIN,
  INSPECTOR_MAX_HEIGHT,
  INSPECTOR_WIDTH,
} from "./fleetMapPlacement";
import type { Bounds, ViewportSize } from "./fleetMapTypes";

/** Keeps the inspector beside its node. It moves in the DOM, so a pan renders nothing. */
export function FleetMapAnchoredInspector({
  viewportSize,
  reservedTop,
  reservedBottom,
  subscribeAnchor,
  ...details
}: {
  readonly viewportSize: ViewportSize;
  readonly reservedTop: number;
  readonly reservedBottom: number;
  readonly subscribeAnchor: (listener: (rect: Bounds | null) => void) => () => void;
} & Omit<ComponentProps<typeof FleetMapThreadInspector>, "position" | "maxHeight" | "ref">) {
  const section = useRef<HTMLElement>(null);
  const [inspectorHeight, setInspectorHeight] = useState(0);
  const available = viewportSize.height - reservedTop - reservedBottom;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the canvas camera, which lives outside React, and goes over the position React wrote before the browser paints it
  useLayoutEffect(() =>
    subscribeAnchor((anchor) => {
      const lowestTop = Math.max(
        reservedTop,
        viewportSize.height - reservedBottom - inspectorHeight,
      );
      // Without a node to stand beside, this is off screen, and so it docks.
      const { x, y, width, height } = anchor ?? {
        x: -INSPECTOR_WIDTH * 2,
        y: 0,
        width: 0,
        height: 0,
      };
      const position = computeInspectorPosition({
        // Beside a node low on the map it slides up, where it would otherwise dock over the node.
        anchorRect: { left: x, top: Math.min(y, lowestTop), right: x + width, bottom: y + height },
        inspectorHeight,
        viewport: viewportSize,
        reservedTop,
        reservedBottom,
      });
      const style = section.current?.style;
      style?.setProperty("left", `${position.left}px`);
      style?.setProperty("top", `${position.top}px`);
      style?.setProperty("width", `${position.width}px`);
    }),
  );

  const attach = (node: HTMLElement | null) => {
    section.current = node;
    if (node === null) return;
    return observeResize(node, () => setInspectorHeight(node.offsetHeight));
  };

  return (
    <FleetMapThreadInspector
      {...details}
      ref={attach}
      position={{ mode: "dock", left: DOCK_MARGIN, top: reservedTop, width: INSPECTOR_WIDTH }}
      maxHeight={Math.min(INSPECTOR_MAX_HEIGHT, Math.max(0, available))}
    />
  );
}

import { describe, expect, it } from "vite-plus/test";

import { computeInspectorPosition } from "./fleetMapPlacement";

const node = (left: number, top: number, width = 200) => ({
  left,
  top,
  right: left + width,
  bottom: top + 50,
});

const place = (overrides: Partial<Parameters<typeof computeInspectorPosition>[0]> = {}) =>
  computeInspectorPosition({
    anchorRect: node(100, 100),
    inspectorHeight: 300,
    viewport: { width: 1000, height: 800 },
    reservedTop: 48,
    reservedBottom: 64,
    ...overrides,
  });

describe("computeInspectorPosition", () => {
  it.each([
    ["it reaches under the top band", node(100, -100)],
    ["it reaches past the bottom band", node(100, 437)],
    ["it is off screen", node(-900, 100)],
  ])("docks bottom left when nothing fits beside the node because %s", (_name, anchorRect) => {
    expect(place({ anchorRect })).toEqual({ mode: "dock", left: 16, top: 436, width: 304 });
  });

  it("keeps the top of a too tall inspector below the top band", () => {
    expect(place({ inspectorHeight: 900 })).toMatchObject({ mode: "dock", top: 48 });
  });

  it("becomes a full width sheet only under the narrow breakpoint", () => {
    expect(place({ viewport: { width: 559, height: 800 } })).toEqual({
      mode: "sheet",
      left: 16,
      top: 436,
      width: 527,
    });
    expect(place({ viewport: { width: 560, height: 800 } }).mode).not.toBe("sheet");
  });
});

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Camera } from "./fleetMapTypes";
import {
  boundsInDepth,
  createCameraLoop,
  fitCamera,
  MAX_ZOOM,
  MIN_ZOOM,
  projectPoint,
  revealCamera,
  unprojectPoint,
  zoomAt,
} from "./fleetMapViewport";

const VIEWPORT = { width: 1000, height: 700 };
const INSETS = { top: 60, right: 20, bottom: 80, left: 40 };
const TILTED: Camera = { x: -137.5, y: 42.25, scale: 0.8, tiltX: 0.21, tiltY: -0.13 };
const FLAT: Camera = { x: 0, y: 0, scale: 1, tiltX: 0, tiltY: 0 };

const project = (x: number, y: number, z: number, camera: Camera) =>
  projectPoint(x, y, z, camera, VIEWPORT, INSETS);

describe("projectPoint", () => {
  it("round-trips through unprojectPoint across depths", () => {
    for (const z of [-180, -40, 0, 60, 220]) {
      for (const camera of [FLAT, TILTED]) {
        const { sx, sy } = project(312.5, -88, z, camera);
        const back = unprojectPoint(sx, sy, z, camera, VIEWPORT, INSETS);
        expect(back.x).toBeCloseTo(312.5, 8);
        expect(back.y).toBeCloseTo(-88, 8);
      }
    }
  });
});

describe("zoomAt", () => {
  it("holds the point under the cursor across depths, clamped or not", () => {
    for (const z of [-120, 0, 150]) {
      let camera = TILTED;
      const { x, y } = unprojectPoint(613, 287, z, camera, VIEWPORT, INSETS);
      const scales: number[] = [];
      for (const factor of [1.3, 0.7, 1.01, 9, 1.2, 0.01, 0.5, 2.2]) {
        camera = zoomAt(camera, 613, 287, z, factor, VIEWPORT, INSETS, MIN_ZOOM);
        scales.push(camera.scale);
        const { sx, sy } = project(x, y, z, camera);
        expect(sx).toBeCloseTo(613, 6);
        expect(sy).toBeCloseTo(287, 6);
      }
      expect(Math.max(...scales)).toBe(MAX_ZOOM);
      expect(Math.min(...scales)).toBe(MIN_ZOOM);
    }
  });
});

describe("fitCamera", () => {
  it("stays finite with no viewport or no scene", () => {
    const none = { x: 0, y: 0, width: 0, height: 0 };
    expect(fitCamera(none, VIEWPORT, INSETS)).toEqual(FLAT);
    expect(fitCamera({ ...none, width: 9, height: 9 }, none, INSETS).scale).toBe(1);
  });

  it("keeps near nodes on screen, which perspective pushes outward", () => {
    const nodes = [
      { x: -900, y: -500, z: 200, radius: 20 },
      { x: 700, y: 620, z: -150, radius: 30 },
      { x: 860, y: -100, z: 120, radius: 8 },
    ];
    const camera = fitCamera(boundsInDepth(nodes)!, VIEWPORT, INSETS);
    for (const node of nodes) expect(revealCamera(camera, node, VIEWPORT, INSETS)).toBeNull();
    expect(boundsInDepth([])).toBeNull();
  });
});

describe("createCameraLoop", () => {
  afterEach(() => void vi.unstubAllGlobals());

  function mount(reducedMotion = false) {
    const frames = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    let now = 1000;
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
      frames.set(nextId, run);
      return nextId++;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => void frames.delete(id));
    const paint = vi.fn();
    const onLanded = vi.fn();
    const loop = createCameraLoop({
      camera: FLAT,
      paint,
      prefersReducedMotion: () => reducedMotion,
      onLanded,
    });
    const step = () => {
      const due = [...frames.values()];
      frames.clear();
      now += 16;
      for (const run of due) run(now);
    };
    return { loop, frames, paint, onLanded, step };
  }

  it("queues at most one frame for any number of changes, and none at rest", () => {
    const { loop, frames, paint, step } = mount();
    expect(frames.size).toBe(0);
    for (let x = 1; x <= 50; x += 1) loop.moveTo({ ...FLAT, x });
    loop.invalidate();
    expect(frames.size).toBe(1);
    step();
    expect(paint).toHaveBeenCalledExactlyOnceWith({ ...FLAT, x: 50 });
    expect(frames.size).toBe(0);
  });

  it("queues frames only while a flight lasts, and lands exactly on its target", () => {
    const { loop, frames, paint, onLanded, step } = mount();
    const to = { x: 300, y: -40, scale: 2, tiltX: 0, tiltY: 0 };
    loop.flyTo({ ...FLAT, x: -999 });
    loop.flyTo(to);
    expect(loop.heading()).toEqual(to);
    let steps = 0;
    while (frames.size > 0 && steps < 100) {
      expect(frames.size).toBe(1);
      step();
      steps += 1;
    }
    // 220ms at 16ms a frame, and the first frame only starts the clock.
    expect(steps).toBe(15);
    expect(paint).toHaveBeenLastCalledWith(to);
    expect(onLanded).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
  });

  it("jumps with reduced motion, and lets a gesture take over a flight", () => {
    const reduced = mount(true);
    reduced.loop.flyTo({ ...FLAT, x: 80 });
    reduced.step();
    expect(reduced.paint).toHaveBeenCalledExactlyOnceWith({ ...FLAT, x: 80 });
    expect(reduced.frames.size).toBe(0);

    const { loop, frames, onLanded, step } = mount();
    loop.flyTo({ ...FLAT, x: 80 });
    step();
    loop.moveTo({ ...FLAT, x: 5 });
    step();
    expect(loop.getCamera().x).toBe(5);
    expect(frames.size).toBe(0);
    expect(onLanded).not.toHaveBeenCalled();
  });

  it("drops the queued frame when stopped, and paints nothing until it starts again", () => {
    const { loop, frames } = mount();
    loop.flyTo({ ...FLAT, x: 80 });
    loop.stop();
    loop.invalidate();
    expect(frames.size).toBe(0);
    expect(loop.getCamera().x).toBe(80);
    loop.start();
    loop.invalidate();
    expect(frames.size).toBe(1);
  });
});

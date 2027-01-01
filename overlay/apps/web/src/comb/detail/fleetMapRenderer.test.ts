import { parseThemeColor, themeColorToHex, themeContrastRatio } from "@t3tools/shared/themeColors";
import { describe, expect, it } from "vite-plus/test";

import {
  EMBER_THEME,
  GROVE_THEME,
  IRIS_THEME,
  OCEAN_THEME,
  T3_CHAT_THEME,
  type ThemeAppearance,
  type ThemeDefinition,
} from "../../themePalette";
import { createThemeTokens, fallbackThemeTokens, type CombThemeTokens } from "../themeTokens";
import type { CombAccount } from "../types";
import type { AccountCapacity } from "./accountCapacity";
import { projectHubCapacities, sameHubCapacities } from "./fleetMapCapacity";
import {
  ALL_LABELS_SCALE,
  computeLabels,
  createTextFitter,
  HUBS_ONLY_SCALE,
  type LabelInput,
} from "./fleetMapLabels";
import { buildMapPalette, clusterSwatchColor, hubColors } from "./fleetMapPalette";
import {
  hitTestNode,
  nodeToward,
  paintScene,
  projectScene,
  type RenderResources,
} from "./fleetMapRenderer";
import type { Camera, HubCapacity, MapNode, MapScene, ProjectedNode } from "./fleetMapTypes";

const VIEWPORT = { width: 1000, height: 700 };
const INSETS = { top: 60, right: 20, bottom: 40, left: 20 };
const CAMERA: Camera = { x: 0, y: 0, scale: 1, tiltX: 0, tiltY: 0 };

const node = (id: string, patch: Partial<MapNode> = {}): MapNode => ({
  id,
  kind: "thread",
  key: id,
  label: id,
  clusterId: null,
  parentId: null,
  thread: null,
  account: null,
  providerKey: null,
  state: "quiet",
  activeCount: 0,
  totalCount: 0,
  accountCount: 0,
  context: false,
  satellite: false,
  crossAccountLabel: null,
  x: 0,
  y: 0,
  z: 0,
  radius: 10,
  colorKey: id,
  ...patch,
});
const at = (id: string, sx: number, sy: number, patch: Partial<MapNode> = {}): ProjectedNode => {
  const made = node(id, patch);
  return { node: made, sx, sy, sr: made.radius, depthScale: 1 };
};

describe("projectScene", () => {
  it("leaves hidden nodes out and sorts the rest back to front, small before large", () => {
    const nodes = [
      node("near", { z: 80 }),
      node("large", { radius: 30 }),
      node("hidden", { z: 200 }),
      node("small", { radius: 5 }),
      node("far", { z: -80 }),
    ];
    const visible = new Set(["near", "large", "small", "far"]);
    const { projected, projectedById } = projectScene({ nodes }, visible, CAMERA, VIEWPORT, INSETS);
    expect(projected.map((item) => item.node.id)).toEqual(["far", "small", "large", "near"]);
    expect(projectedById.has("hidden")).toBe(false);
    // The hidden node is the nearest one here, and must not take the click.
    const { sx, sy } = projectedById.get("near")!;
    expect(hitTestNode(projected, sx, sy)?.node.id).toBe("near");
  });
});

describe("hitTestNode", () => {
  it("takes the front orb where two overlap, and the exact one before a closer near miss", () => {
    const back = at("back", 100, 100, { radius: 20 });
    const front = at("front", 110, 100, { radius: 20 });
    expect(hitTestNode([back, front], 105, 100)?.node.id).toBe("front");
    expect(hitTestNode([back, front], 85, 100)?.node.id).toBe("back");
    const tiny = at("tiny", 124, 100, { radius: 2 });
    expect(hitTestNode([back, tiny], 119, 100)?.node.id).toBe("back");
  });

  it("widens small orbs to 11px and picks the nearest", () => {
    const small = [at("a", 100, 100, { radius: 2 }), at("b", 112, 100, { radius: 2 })];
    expect(hitTestNode(small, 105, 100)?.node.id).toBe("a");
    expect(hitTestNode(small, 107, 100)?.node.id).toBe("b");
    expect(hitTestNode(small, 100, 111)?.node.id).toBe("a");
    expect(hitTestNode(small, 100, 111.5)).toBeNull();
  });
});

describe("nodeToward", () => {
  const items = [
    at("center", 500, 300),
    at("right", 600, 310),
    at("diagonal", 540, 360),
    at("left", 400, 300),
    at("up", 500, 100),
  ];
  it.each([
    ["right", [1, 0], "right"],
    ["left", [-1, 0], "left"],
    ["up", [0, -1], "up"],
    ["down", [0, 1], "diagonal"],
  ] as const)("goes %s to the node most in line", (_, direction, expected) => {
    expect(nodeToward(items, "center", direction)?.node.id).toBe(expected);
  });

  it("stays when nothing lies that way or the node is gone", () => {
    expect(nodeToward(items, "left", [-1, 0])).toBeNull();
    expect(nodeToward(items, "gone", [1, 0])).toBeNull();
  });
});

describe("computeLabels", () => {
  /** Six pixels a character. */
  const measure = (text: string) => text.length * 6;
  const labelsOf = (projected: ProjectedNode[], patch: Partial<LabelInput> = {}) =>
    computeLabels({
      projected,
      scale: 1.5,
      viewport: VIEWPORT,
      insets: INSETS,
      fontFamily: "sans-serif",
      fitText: createTextFitter(measure),
      lineage: null,
      hoveredId: null,
      selectedId: null,
      focusedId: null,
      searchMatchIds: null,
      ...patch,
    });
  const idsOf = (labels: ReturnType<typeof labelsOf>) => labels.map(({ id }) => id).toSorted();

  const spread = [
    at("provider", 200, 200, { kind: "provider", state: null }),
    at("project", 400, 200, { kind: "project", state: null }),
    at("urgent", 600, 200, { state: "needsYou" }),
    at("satellite", 800, 200, { satellite: true }),
    at("quiet", 200, 400),
  ];

  it("names hubs only when zoomed out, then threads, then satellites", () => {
    expect(idsOf(labelsOf(spread, { scale: HUBS_ONLY_SCALE - 0.01 }))).toEqual([
      "project",
      "provider",
    ]);
    expect(idsOf(labelsOf(spread, { scale: HUBS_ONLY_SCALE }))).toEqual([
      "project",
      "provider",
      "quiet",
      "urgent",
    ]);
    expect(labelsOf(spread, { scale: ALL_LABELS_SCALE })).toHaveLength(5);
  });

  it("names what is hovered, matched or in the lineage at any zoom", () => {
    const labels = labelsOf(spread, {
      scale: 0.3,
      hoveredId: "quiet",
      lineage: { nodes: new Set(["quiet", "satellite"]), edges: new Set() },
      searchMatchIds: new Set(["urgent"]),
    });
    expect(idsOf(labels)).toEqual(["project", "provider", "quiet", "satellite", "urgent"]);
    expect(labels[0]!.id).toBe("quiet");
    expect(labels.filter(({ dimmed }) => dimmed).map(({ id }) => id)).toEqual([
      "provider",
      "project",
    ]);
  });

  it("does not name every thread of a large hub that is lit while zoomed out", () => {
    const crowd = Array.from({ length: 20 }, (_, index) => at(`t${index}`, 100 + index * 40, 400));
    const hub = at("hub", 500, 200, { kind: "project", state: null });
    const lit = {
      hoveredId: "hub",
      lineage: {
        nodes: new Set(["hub", ...crowd.map((item) => item.node.id)]),
        edges: new Set<string>(),
      },
    };
    expect(idsOf(labelsOf([hub, ...crowd], { ...lit, scale: 0.5 }))).toEqual(["hub"]);
    expect(
      labelsOf([hub, ...crowd], { ...lit, scale: HUBS_ONLY_SCALE + 0.1 }).length,
    ).toBeGreaterThan(5);
  });

  it("never lets labels overlap or leave the room between the insets", () => {
    const crowd = Array.from({ length: 400 }, (_, index) =>
      at(`thread number ${index}`, (index * 137) % 1000, (index * 89) % 700, {
        radius: 3 + (index % 9),
        kind: index % 10 === 0 ? "project" : "thread",
      }),
    );
    const labels = labelsOf(crowd, { selectedId: "thread number 7" });
    expect(labels.length).toBeGreaterThan(20);
    expect(labels[0]!.id).toBe("thread number 7");
    for (const [index, { rect: a }] of labels.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(INSETS.left);
      expect(a.y).toBeGreaterThanOrEqual(INSETS.top);
      expect(a.x + a.width).toBeLessThanOrEqual(VIEWPORT.width - INSETS.right);
      expect(a.y + a.height).toBeLessThanOrEqual(VIEWPORT.height - INSETS.bottom);
      for (const { rect: b } of labels.slice(index + 1)) {
        const apart =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y;
        expect(apart).toBe(true);
      }
    }
  });

  it("names a provider only when no account of its own says it already", () => {
    const account = (id: string, label: string) =>
      at(id, 300, 400, { kind: "account", parentId: "claude", label });
    const claude = (accountCount: number) =>
      at("claude", 300, 200, { kind: "provider", label: "Claude", accountCount });
    const work = at("work", 700, 400, { kind: "account", parentId: "claude", label: "Work" });
    expect(idsOf(labelsOf([claude(2), account("a", "Home"), work]))).toEqual([
      "a",
      "claude",
      "work",
    ]);
    const twins = [claude(2), account("a", "Claude"), work];
    expect(idsOf(labelsOf(twins))).toEqual(["a", "work"]);
    const lineage = { nodes: new Set(["a", "claude"]), edges: new Set<string>() };
    expect(idsOf(labelsOf(twins, { lineage }))).toEqual(["a", "work"]);
    expect(idsOf(labelsOf(twins, { selectedId: "claude" }))).toContain("claude");
    expect(idsOf(labelsOf([claude(1), account("a", "Home")]))).toEqual(["a"]);
  });

  it("sets a hub's name below it, and a title beside its mark on the side away from the hub", () => {
    const hub = at("hub", 500, 300, { kind: "project", state: null });
    const child = { parentId: "hub" };
    const labels = labelsOf([hub, at("east", 700, 300, child), at("west", 300, 300, child)]);
    const rectOf = (id: string) => labels.find((label) => label.id === id)!.rect;
    expect(rectOf("hub").y).toBeGreaterThan(310);
    expect(rectOf("east").x).toBeGreaterThan(710);
    expect(rectOf("west").x + rectOf("west").width).toBeLessThan(290);
    // At the edge of the map it takes the other side.
    const [edge] = labelsOf([at("orb", 960, 300)]);
    expect(edge!.rect.x + edge!.rect.width).toBeLessThan(950);
  });

  it("keeps titles off the hub, even the ones in the lineage", () => {
    const hub = at("hub", 500, 300, { kind: "project", state: null, radius: 20 });
    const [title] = labelsOf([hub, at("child", 500, 270)], {
      lineage: { nodes: new Set(["child"]), edges: new Set() },
    });
    expect(title!.id).toBe("child");
    expect(title!.rect.y + title!.rect.height).toBeLessThanOrEqual(284);
  });

  it("cuts long titles with an ellipsis, never through an emoji", () => {
    const shorten = createTextFitter(measure);
    expect(shorten("short", "f", 60)).toEqual({ text: "short", width: 30 });
    expect(shorten("a rather long title", "f", 60)).toEqual({ text: "a rather\u2026", width: 54 });
    // Three emoji are six UTF-16 units, so a cut by unit would leave half of one.
    expect(shorten("\u{1F680}\u{1F680}\u{1F680}", "f", 20).text).toBe("\u{1F680}\u2026");
  });
});

describe("hub capacities", () => {
  const account = (key: string) => ({ key }) as CombAccount;
  const reading = (remainingPct: number | null, tone: AccountCapacity["tone"] = "normal") =>
    ({ remainingPct, tone }) as AccountCapacity;

  it("keeps known accounts only, clamped to 0 through 100", () => {
    const readings: Record<string, AccountCapacity | null> = {
      known: reading(42, "warning"),
      over: reading(140),
      under: reading(-5, "error"),
      wordless: reading(null),
      broken: reading(Number.NaN),
      unknown: null,
    };
    const nodes = [
      ...Object.keys(readings).map((key) => node(key, { kind: "account", account: account(key) })),
      node("bare", { kind: "account" }),
      node("project", { kind: "project", account: account("known") }),
    ];
    const capacities = projectHubCapacities(nodes, ({ key }) => readings[key] ?? null);
    expect([...capacities]).toEqual([
      ["known", { remainingPct: 42, tone: "warning" }],
      ["over", { remainingPct: 100, tone: "normal" }],
      ["under", { remainingPct: 0, tone: "error" }],
    ]);
  });

  it("compares by value, where none at all is the same as empty", () => {
    const one = (remainingPct: number, tone: HubCapacity["tone"] = "normal", id = "a") =>
      new Map([[id, { remainingPct, tone }]]);
    expect(sameHubCapacities(undefined, new Map())).toBe(true);
    expect(sameHubCapacities(one(50), one(50))).toBe(true);
    expect(sameHubCapacities(undefined, one(50))).toBe(false);
    expect(sameHubCapacities(one(50), one(51))).toBe(false);
    expect(sameHubCapacities(one(50), one(50, "error"))).toBe(false);
    expect(sameHubCapacities(one(50), one(50, "normal", "b"))).toBe(false);
  });
});

const HUB_COLOR = "#123456";
const resourcesFor = (dark: boolean): RenderResources => {
  const palette = buildMapPalette(fallbackThemeTokens(dark));
  return {
    palette,
    dpr: 1,
    fontFamily: "sans-serif",
    fitText: createTextFitter((text) => text.length * 6),
    swatch: () => HUB_COLOR,
    hub: () => hubColors(HUB_COLOR, palette),
  };
};

describe("paintScene labels", () => {
  it("keeps labels clear of the open rail", () => {
    const hubs = [
      at("west", 300, 300, { kind: "project", state: null }),
      at("east", 720, 300, { kind: "project", state: null }),
      at("covered", 850, 300, { kind: "project", state: null }),
    ];
    /** The name of each painted label, with the x of its middle. */
    const labelsOf = (labelRight?: number) => {
      const labels = new Map<string, number>();
      const noop = () => {};
      const context = {
        beginPath: noop,
        arc: noop,
        fill: noop,
        stroke: noop,
        fillRect: noop,
        setLineDash: noop,
        strokeText: noop,
        fillText: (text: string, x: number) => void labels.set(text, x),
      };
      paintScene(context as unknown as CanvasRenderingContext2D, resourcesFor(true), {
        scene: {
          nodes: hubs.map((hub) => hub.node),
          edges: [],
          clusters: [],
        } as unknown as MapScene,
        projection: {
          projected: hubs,
          projectedById: new Map(hubs.map((hub) => [hub.node.id, hub])),
        },
        camera: CAMERA,
        viewport: VIEWPORT,
        insets: INSETS,
        labelRight,
        lineage: null,
        hoveredId: null,
        selectedId: null,
        focusedId: null,
        searchMatchIds: null,
      });
      return labels;
    };
    expect(Object.fromEntries(labelsOf())).toEqual({ west: 300, east: 720, covered: 850 });
    const beside = labelsOf(264);
    expect([...beside.keys()].toSorted()).toEqual(["east", "west"]);
    expect(beside.get("west")).toBe(300);
    // It moves to the left of its orb, where all of it is clear of the rail.
    expect(beside.get("east")! + ("east".length * 6 + 6) / 2).toBeLessThan(710);
  });
});

const surfaceTokens = (
  dark: boolean,
  patch: Partial<Omit<CombThemeTokens, "dark" | "signature">>,
) => createThemeTokens(dark, { ...fallbackThemeTokens(dark), ...patch });

function shippedTokens(theme: ThemeDefinition, appearance: ThemeAppearance): CombThemeTokens {
  const colors = theme.variants?.[appearance] ?? theme.colors;
  const hex = (color: string) => themeColorToHex(color)!.slice(0, 7);
  return surfaceTokens(appearance === "dark", {
    background: hex(colors.canvas),
    card: hex(colors.surface),
    raised: hex(colors.surfaceRaised),
    foreground: hex(colors.text),
    mutedForeground: hex(colors.mutedForeground),
    primary: hex(colors.messageAction),
    ring: hex(colors.focus),
    warning: hex(colors.warning),
    destructive: hex(colors.error),
    updateForeground: hex(colors.updateForeground),
  });
}

const THEMES: readonly (readonly [name: string, tokens: CombThemeTokens])[] = [
  ["fallback dark", fallbackThemeTokens(true)],
  ["fallback light", fallbackThemeTokens(false)],
  ...[T3_CHAT_THEME, GROVE_THEME, EMBER_THEME, OCEAN_THEME, IRIS_THEME].flatMap((theme) =>
    (["dark", "light"] as const).map(
      (appearance) => [`${theme.id} ${appearance}`, shippedTokens(theme, appearance)] as const,
    ),
  ),
  [
    "warm charcoal",
    surfaceTokens(true, {
      background: "#1c1917",
      card: "#292524",
      raised: "#44403c",
      primary: "#f97316",
      updateForeground: "#f97316",
    }),
  ],
  ["mid gray", surfaceTokens(true, { background: "#777777", card: "#808080", raised: "#8a8a8a" })],
  [
    "mid orange",
    surfaceTokens(false, { background: "#b05c38", card: "#c06a44", raised: "#a04c28" }),
  ],
  // No text color reaches 4.5:1 on all of these until the backdrops move together.
  [
    "split surfaces",
    surfaceTokens(true, { background: "#000000", card: "#ffffff", raised: "#ffffff" }),
  ],
  // Only near-white and rather dark colors reach 3:1 here, so many swatches start out as white.
  [
    "a sliver of light colors",
    surfaceTokens(true, {
      background: "#546fa4",
      card: "#09d8bf",
      raised: "#e9a08a",
      foreground: "#80c100",
      mutedForeground: "#cb97cc",
      primary: "#b724fe",
      updateForeground: "#d578d8",
    }),
  ],
  [
    "one color for everything",
    surfaceTokens(false, {
      background: "#808080",
      card: "#808080",
      raised: "#808080",
      foreground: "#808080",
      mutedForeground: "#808080",
      primary: "#808080",
      ring: "#808080",
      updateForeground: "#808080",
    }),
  ],
  [
    "gray capacity matching track",
    surfaceTokens(true, {
      background: "#121212",
      card: "#121212",
      raised: "#121212",
      mutedForeground: "#aaaaaa",
      primary: "#eeeeee",
      success: "#757575",
      warning: "#757575",
      destructive: "#757575",
      infoForeground: "#757575",
    }),
  ],
  [
    "white primary on light surface",
    surfaceTokens(false, {
      background: "#fafafa",
      card: "#fafafa",
      raised: "#fafafa",
      primary: "#ffffff",
      updateForeground: "#ffffff",
    }),
  ],
  [
    "white primary on mid-light gray",
    surfaceTokens(false, {
      background: "#8d8d8d",
      card: "#8d8d8d",
      raised: "#8d8d8d",
      primary: "#ffffff",
      updateForeground: "#ffffff",
    }),
  ],
];

const rgb = (hex: string) => {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
  const [r, g, b] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  return { r: r!, g: g!, b: b! };
};

const oklabDist = (a: string, b: string) => {
  const c1 = parseThemeColor(a)!.color;
  const c2 = parseThemeColor(b)!.color;
  const r1 = (c1.h * Math.PI) / 180;
  const r2 = (c2.h * Math.PI) / 180;
  return Math.hypot(
    c1.L - c2.L,
    c1.C * Math.cos(r1) - c2.C * Math.cos(r2),
    c1.C * Math.sin(r1) - c2.C * Math.sin(r2),
  );
};

describe("map colors across themes", () => {
  /** The contrast of a color with the backdrop. */
  const contrast = ({ bgBase }: ReturnType<typeof buildMapPalette>, color: string) =>
    themeContrastRatio(rgb(color), rgb(bgBase));

  it("keeps labels at 4.5:1 and marks at 3:1 across all themes", () => {
    for (const [name, tokens] of THEMES) {
      const palette = buildMapPalette(tokens);
      const { labelPrimary, labelSecondary, labelMuted } = palette;
      for (const color of [labelPrimary, labelSecondary, labelMuted]) {
        expect(contrast(palette, color), `${name}: label ${color}`).toBeGreaterThanOrEqual(4.5);
      }
      const { focusRing, selectionRing, crossAccountStroke, githubPip, stateRing, capacityArc } =
        palette;
      const marks = [focusRing, selectionRing, crossAccountStroke, githubPip];
      for (const color of [...marks, ...Object.values(stateRing), ...Object.values(capacityArc)]) {
        expect(contrast(palette, color), `${name}: mark ${color}`).toBeGreaterThanOrEqual(3);
      }
      expect(githubPip.toLowerCase(), `${name}: githubPip vs unread`).not.toBe(
        stateRing.unread.toLowerCase(),
      );
      expect(
        oklabDist(githubPip, stateRing.unread),
        `${name}: githubPip oklab distance`,
      ).toBeGreaterThanOrEqual(0.14);
      for (const tone of [capacityArc.normal, capacityArc.warning, capacityArc.error]) {
        expect(tone.toLowerCase(), `${name}: capacityArc ${tone} vs track`).not.toBe(
          capacityArc.track.toLowerCase(),
        );
        expect(
          oklabDist(tone, capacityArc.track),
          `${name}: capacityArc ${tone} oklab distance`,
        ).toBeGreaterThanOrEqual(0.15);
      }
    }
  });

  it("has 30 cluster colors and an accent for each provider that stand out across all themes", () => {
    for (const [name, tokens] of THEMES) {
      const palette = buildMapPalette(tokens);
      const colors = new Set(
        Array.from({ length: 2000 }, (_, index) =>
          clusterSwatchColor(`project:${index}`, palette).toLowerCase(),
        ),
      );
      expect(colors.size, `${name}: cluster color count`).toBe(30);
      for (const provider of ["claudeAgent", "antigravity", "codex", "githubCopilot", "cursor"]) {
        colors.add(clusterSwatchColor("x", palette, provider));
      }
      for (const color of colors) {
        expect(contrast(palette, color), `${name}: swatch ${color}`).toBeGreaterThanOrEqual(3);
        const { fill, ink } = hubColors(color, palette);
        expect(
          themeContrastRatio(rgb(ink), rgb(fill)),
          `${name}: count on ${fill}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

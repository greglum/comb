import {
  parseThemeColor,
  solveOklchLightness,
  THEME_BLACK_FOREGROUND,
  THEME_WHITE_FOREGROUND,
  themeContrastRatio,
  themeOklchToRgb,
  type ThemeRgbColor,
  themeRgbToHexColor,
} from "@t3tools/shared/themeColors";

import type { CombThemeTokens } from "../themeTokens";
import { hashString } from "./fleetMapGraph";

/** The colors of the map, worked out from the theme, since a canvas cannot read CSS variables. */
export interface MapThemePalette {
  readonly dark: boolean;
  /** Equal for two palettes only when the theme colors are. */
  readonly signature: string;
  readonly bgBase: string;
  readonly labelPrimary: string;
  readonly labelSecondary: string;
  readonly labelMuted: string;
  readonly labelHalo: string;
  readonly focusRing: string;
  /** Around what is hovered or selected. */
  readonly selectionRing: string;
  /** What a provider's logo stands on. */
  readonly tile: string;
  readonly tileBorder: string;
  readonly edgeDimAlpha: number;
  readonly edgeBaseAlpha: number;
  readonly edgeLitAlpha: number;
  readonly crossAccountStroke: string;
  readonly stateRing: {
    readonly needsYou: string;
    readonly failed: string;
    readonly working: string;
    readonly unread: string;
  };
  /** The ring around an account hub that shows what is left of its limits. */
  readonly capacityArc: {
    readonly track: string;
    readonly normal: string;
    readonly warning: string;
    readonly error: string;
  };
  /** The dot on a thread with GitHub activity, never the color of the unread one. */
  readonly githubPip: string;
}

const DARK_SWATCHES = [
  "#68A8FF",
  "#F5B54B",
  "#F47783",
  "#51D5BE",
  "#B296FF",
  "#F18BC9",
  "#8ED46A",
  "#60CBEF",
  "#E69A70",
  "#8898FF",
] as const;

const LIGHT_SWATCHES = [
  "#2563C5",
  "#A45A08",
  "#B7354B",
  "#087B71",
  "#7046BE",
  "#AA367B",
  "#427C25",
  "#08799D",
  "#A64F28",
  "#4657BA",
] as const;

/** How far each repeat of the ten hues moves to white (above 0) or black (below 0). */
const DARK_SHIFTS = [0, 0.34, -0.26] as const;
const LIGHT_SHIFTS = [0, -0.2, 0.16] as const;

const PROVIDER_ACCENTS: ReadonlyMap<string, readonly [dark: string, light: string]> = new Map([
  ["claudeAgent", ["#E38665", "#C55B38"]],
  ["antigravity", ["#6FA2E8", "#3B6CB0"]],
  ["codex", ["#A6E3B7", "#1F7A54"]],
  ["githubCopilot", ["#B296FF", "#6A46BE"]],
  ["cursor", ["#60CBEF", "#0E7490"]],
]);

const channels = (hex: string) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];

/** Moves a `#RRGGBB` color toward another by `amount`, from 0 to 1. */
export function mixHex(from: string, to: string, amount: number): string {
  const target = channels(to);
  const mixed = channels(from).map((value, index) =>
    Math.round(value + (target[index]! - value) * amount)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${mixed.join("")}`;
}

export function withAlpha(hex: string, alpha: number): string {
  return `rgba(${channels(hex).join(", ")}, ${alpha})`;
}

type Oklch = NonNullable<ReturnType<typeof parseThemeColor>>["color"];

const TEXT_CONTRAST = 4.5;
const MARK_CONTRAST = 3;

const toRgb = (hex: string): ThemeRgbColor => {
  const [r, g, b] = channels(hex);
  return { r, g, b };
};
const toOklch = (hex: string): Oklch => parseThemeColor(hex)!.color;
const toHex = (color: Oklch) => themeRgbToHexColor(themeOklchToRgb(color));
const worstContrast = (color: ThemeRgbColor, surfaces: readonly ThemeRgbColor[]) =>
  Math.min(...surfaces.map((surface) => themeContrastRatio(color, surface)));

/** Perceptual distance in OKLab between two `#RRGGBB` colors. */
function oklabDistance(firstHex: string, secondHex: string): number {
  const first = toOklch(firstHex);
  const second = toOklch(secondHex);
  const firstRad = (first.h * Math.PI) / 180;
  const secondRad = (second.h * Math.PI) / 180;
  return Math.hypot(
    first.L - second.L,
    first.C * Math.cos(firstRad) - second.C * Math.cos(secondRad),
    first.C * Math.sin(firstRad) - second.C * Math.sin(secondRad),
  );
}

/** `seed` itself when it stands out from every surface, or else the closest lightness that does. */
function readableOn(seed: string, surfaces: readonly ThemeRgbColor[], minimum: number): string {
  if (worstContrast(toRgb(seed), surfaces) >= minimum) return seed;
  const base = toOklch(seed);
  const [nearest] = (["lighter", "darker"] as const)
    .map((direction) => solveOklchLightness(base, surfaces, minimum, direction))
    // The solver may fall short, so measure the 8-bit color that the canvas gets.
    .filter((color) => worstContrast(toRgb(toHex(color)), surfaces) >= minimum)
    .toSorted((a, b) => Math.abs(a.L - base.L) - Math.abs(b.L - base.L));
  if (nearest !== undefined) return toHex(nearest);
  const white = worstContrast(THEME_WHITE_FOREGROUND, surfaces);
  return white >= worstContrast(THEME_BLACK_FOREGROUND, surfaces) ? "#ffffff" : "#000000";
}

const PIP_HUE_SHIFTS = [60, 120, 180, 240, 300] as const;
const PIP_FALLBACKS = ["#a78bfa", "#f472b6", "#2dd4bf", "#fbbf24", "#000000", "#ffffff"] as const;
/** Below this a turned hue looks the same. */
const PIP_MIN_CHROMA = 0.16;
const PIP_MIN_DISTANCE = 0.14;
const ARC_MIN_DISTANCE = 0.15;
const ARC_LIGHTNESS_STEPS = [0.96, 0.88, 0.8, 0.72, 0.28, 0.2, 0.12, 0.04] as const;

/** Picks a contrast-safe mark perceptually separated from `against`. */
function resolveDistinctMark(
  seed: string,
  against: string,
  surfaces: readonly ThemeRgbColor[],
  minDistance: number,
  fallbacks: readonly string[],
  tryLightnessFirst = false,
): string {
  const mark = (color: string) => readableOn(color, surfaces, MARK_CONTRAST);
  const initial = mark(seed);
  let best = initial;
  let bestDistance = oklabDistance(initial, against);
  if (bestDistance >= minDistance) return initial;

  const consider = (candidate: string) => {
    const resolved = mark(candidate);
    const distance = oklabDistance(resolved, against);
    if (distance > bestDistance) {
      best = resolved;
      bestDistance = distance;
    }
    return distance >= minDistance;
  };

  const base = toOklch(initial);
  if (tryLightnessFirst) {
    for (const L of ARC_LIGHTNESS_STEPS) {
      const candidate = toHex({ ...base, L });
      if (worstContrast(toRgb(candidate), surfaces) < MARK_CONTRAST) continue;
      if (consider(candidate)) return best;
    }
  }

  // Rotate from the contrast-adjusted seed at mid-gamut lightness so white/black seeds keep chroma.
  const midL = Math.min(0.72, Math.max(0.42, base.L));
  const chroma = Math.max(base.C, PIP_MIN_CHROMA);
  for (const shift of PIP_HUE_SHIFTS) {
    if (consider(toHex({ L: midL, C: chroma, h: base.h + shift }))) return best;
  }
  for (const fallback of fallbacks) {
    if (consider(fallback)) return best;
  }
  return best;
}

function computePalette(tokens: CombThemeTokens): MapThemePalette {
  const { dark, signature, foreground, mutedForeground, primary } = tokens;
  const bgBase = tokens.background;
  const surfaces = [toRgb(bgBase)];
  const text = (seed: string) => readableOn(seed, surfaces, TEXT_CONTRAST);
  const mark = (seed: string) => readableOn(seed, surfaces, MARK_CONTRAST);

  const unread = mark(primary);
  const githubPip = resolveDistinctMark(
    tokens.updateForeground,
    unread,
    surfaces,
    PIP_MIN_DISTANCE,
    PIP_FALLBACKS,
  );
  const track = mark(mixHex(bgBase, mutedForeground, 0.65));
  const calmFallbacks = [foreground, mutedForeground, "#ffffff", "#000000"] as const;
  const arc = (seed: string, fallbacks: readonly string[]) =>
    resolveDistinctMark(seed, track, surfaces, ARC_MIN_DISTANCE, fallbacks, true);

  return {
    dark,
    signature,
    bgBase,
    labelPrimary: text(foreground),
    labelSecondary: text(mixHex(foreground, mutedForeground, 0.45)),
    labelMuted: text(mutedForeground),
    labelHalo: bgBase,
    focusRing: mark(tokens.ring),
    selectionRing: mark(foreground),
    tile: mixHex(bgBase, foreground, dark ? 0.08 : 0.04),
    tileBorder: mixHex(bgBase, foreground, 0.2),
    edgeDimAlpha: dark ? 0.1 : 0.18,
    edgeBaseAlpha: dark ? 0.38 : 0.45,
    edgeLitAlpha: 0.95,
    crossAccountStroke: mark(mutedForeground),
    stateRing: {
      needsYou: mark(tokens.infoForeground),
      failed: mark(foreground),
      working: mark(tokens.info),
      unread,
    },
    capacityArc: {
      track,
      normal: arc(tokens.success, calmFallbacks),
      warning: arc(tokens.infoForeground, calmFallbacks),
      error: arc(foreground, calmFallbacks),
    },
    githubPip,
  };
}

const palettes = new WeakMap<CombThemeTokens, MapThemePalette>();

/** The palette of a theme snapshot, always the same object for the same snapshot. */
export function buildMapPalette(tokens: CombThemeTokens): MapThemePalette {
  let palette = palettes.get(tokens);
  if (palette === undefined) {
    palette = computePalette(tokens);
    palettes.set(tokens, palette);
  }
  return palette;
}

interface PaletteSwatches {
  readonly slots: readonly string[];
  readonly accents: ReadonlyMap<string, string>;
}

const HUE_STEP = 6;
const MAX_HUE_STEPS = 30;
const LIGHTNESS_STEPS = 100;

/** `seed` made readable, with its hue turned a little until no other swatch has it. */
function uniqueSwatch(
  seed: string,
  surfaces: readonly ThemeRgbColor[],
  taken: ReadonlySet<string>,
): string {
  const first = readableOn(seed, surfaces, MARK_CONTRAST);
  if (!taken.has(first.toLowerCase())) return first;
  const base = toOklch(first);
  for (let step = 1; step <= MAX_HUE_STEPS; step += 1) {
    for (const turn of [step * HUE_STEP, -step * HUE_STEP]) {
      const color = readableOn(toHex({ ...base, h: base.h + turn }), surfaces, MARK_CONTRAST);
      if (!taken.has(color.toLowerCase())) return color;
    }
  }
  // Next to white or black no hue is left to turn, so look for another lightness.
  const { C, h } = toOklch(seed);
  for (let step = 1; step <= LIGHTNESS_STEPS; step += 1) {
    for (const move of [step / LIGHTNESS_STEPS, -step / LIGHTNESS_STEPS]) {
      const L = base.L + move;
      if (L < 0 || L > 1) continue;
      const color = toHex({ L, C, h });
      if (!taken.has(color) && worstContrast(toRgb(color), surfaces) >= MARK_CONTRAST) return color;
    }
  }
  return first;
}

const swatchesByPalette = new WeakMap<MapThemePalette, PaletteSwatches>();

function swatchesOf(palette: MapThemePalette): PaletteSwatches {
  const cached = swatchesByPalette.get(palette);
  if (cached !== undefined) return cached;
  const surfaces = [toRgb(palette.bgBase)];
  const hues = palette.dark ? DARK_SWATCHES : LIGHT_SWATCHES;
  const shifts = palette.dark ? DARK_SHIFTS : LIGHT_SHIFTS;
  const taken = new Set<string>();
  const slots = shifts.flatMap((shift) =>
    hues.map((hue) => {
      const seed =
        shift === 0 ? hue : mixHex(hue, shift > 0 ? "#FFFFFF" : "#000000", Math.abs(shift));
      const color = uniqueSwatch(seed, surfaces, taken);
      taken.add(color.toLowerCase());
      return color;
    }),
  );
  const accents = new Map(
    Array.from(PROVIDER_ACCENTS, ([key, [dark, light]]) => [
      key,
      readableOn(palette.dark ? dark : light, surfaces, MARK_CONTRAST),
    ]),
  );
  const made = { slots, accents };
  swatchesByPalette.set(palette, made);
  return made;
}

/**
 * The color of a cluster, always the same for the same key and theme. A known `providerKey` wins,
 * so only pass it for the provider's own orb.
 */
export function clusterSwatchColor(
  colorKey: string,
  palette: MapThemePalette,
  providerKey?: string | null,
): string {
  const { slots, accents } = swatchesOf(palette);
  const accent = providerKey == null ? undefined : accents.get(providerKey);
  return accent ?? slots[hashString(colorKey) % slots.length]!;
}

export interface HubColors {
  readonly fill: string;
  /** Reads on `fill`. */
  readonly ink: string;
}

/** The disc of a hub, tinted with the color of its cluster, and the number on it. */
export function hubColors(color: string, { bgBase, dark, labelPrimary }: MapThemePalette) {
  const fill = mixHex(bgBase, color, dark ? 0.2 : 0.12);
  return { fill, ink: readableOn(labelPrimary, [toRgb(fill)], TEXT_CONTRAST) } satisfies HubColors;
}

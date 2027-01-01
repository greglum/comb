import {
  mixThemeRgbColors,
  parseThemeColor,
  themeOklchToRgb,
  type ThemeRgbColor,
  themeRgbToHexColor,
} from "@t3tools/shared/themeColors";

import { subscribeThemeCss } from "../themeCss";

/** The colors of the applied theme as opaque `#rrggbb`, for what cannot read CSS variables. */
export interface CombThemeTokens {
  readonly dark: boolean;
  /** Equal for two snapshots only when every color is. */
  readonly signature: string;
  readonly background: string;
  readonly card: string;
  readonly raised: string;
  readonly foreground: string;
  readonly mutedForeground: string;
  readonly primary: string;
  readonly ring: string;
  readonly warning: string;
  readonly destructive: string;
  readonly success: string;
  readonly info: string;
  readonly infoForeground: string;
  readonly updateForeground: string;
}

type TokenName = Exclude<keyof CombThemeTokens, "dark" | "signature">;
type TokenColors = Readonly<Record<TokenName, string>>;
interface ResolvedColor {
  readonly rgb: ThemeRgbColor;
  readonly alpha: number;
}

/** The variables of each token, the preferred one first. */
const TOKEN_VARIABLES: Readonly<Record<TokenName, readonly string[]>> = {
  background: ["--background"],
  card: ["--card"],
  raised: ["--surface-raised"],
  foreground: ["--contrast-foreground", "--foreground"],
  mutedForeground: ["--contrast-muted-foreground", "--muted-foreground"],
  primary: ["--primary"],
  ring: ["--contrast-ring", "--ring"],
  warning: ["--warning"],
  destructive: ["--destructive", "--error"],
  success: ["--success"],
  info: ["--info"],
  infoForeground: ["--info-foreground", "--info"],
  updateForeground: ["--update-foreground", "--update", "--primary"],
};
const TOKEN_NAMES = Object.keys(TOKEN_VARIABLES) as TokenName[];
const VARIABLES = [...new Set(Object.values(TOKEN_VARIABLES).flat())];

const DARK_FALLBACK: TokenColors = {
  background: "#0b0d16",
  card: "#141a2d",
  raised: "#1a2138",
  foreground: "#f4f6fc",
  mutedForeground: "#939cb4",
  primary: "#68a8ff",
  ring: "#68a8ff",
  warning: "#ffc24d",
  destructive: "#ff7a70",
  success: "#5eead4",
  info: "#5be1f5",
  infoForeground: "#5be1f5",
  updateForeground: "#a78bfa",
};
const LIGHT_FALLBACK: TokenColors = {
  background: "#f7f9fc",
  card: "#ffffff",
  raised: "#ffffff",
  foreground: "#141a2b",
  mutedForeground: "#5c6680",
  primary: "#1d4ed8",
  ring: "#1d4ed8",
  warning: "#a45a08",
  destructive: "#cf3340",
  success: "#0f766e",
  info: "#067f9e",
  infoForeground: "#067f9e",
  updateForeground: "#6d28d9",
};

/** Adds the signature to a set of resolved colors. */
export function createThemeTokens(dark: boolean, colors: TokenColors): CombThemeTokens {
  const signature = [dark ? "1" : "0", ...TOKEN_NAMES.map((name) => colors[name])].join("|");
  return { ...colors, dark, signature };
}

const DARK_TOKENS = createThemeTokens(true, DARK_FALLBACK);
const LIGHT_TOKENS = createThemeTokens(false, LIGHT_FALLBACK);

/** The colors without a document, always the same object for one appearance. */
export function fallbackThemeTokens(dark: boolean): CombThemeTokens {
  return dark ? DARK_TOKENS : LIGHT_TOKENS;
}

function parseColor(value: string): ResolvedColor | null {
  const parsed = parseThemeColor(value);
  return parsed === null ? null : { rgb: themeOklchToRgb(parsed.color), alpha: parsed.alpha };
}

/**
 * Colors that only the browser can work out, such as `color-mix()`. It reads computed styles and
 * no geometry, so it never forces a layout.
 */
function createColorProbe() {
  const host = document.createElement("div");
  host.ariaHidden = "true";
  host.dataset.combThemeProbe = "";
  host.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;width:0;height:0;overflow:hidden";
  const spans = new Map<string, HTMLSpanElement>();
  document.documentElement.append(host);
  return {
    resolve: (variables: readonly string[]): Map<string, ResolvedColor | null> => {
      // All writes come first, so that the reads share one style recalculation.
      for (const variable of variables) {
        if (spans.has(variable)) continue;
        const span = document.createElement("span");
        // A transition would report the color it starts from.
        span.style.cssText = `transition:none;animation:none;forced-color-adjust:none;background-color:var(${variable})`;
        spans.set(variable, span);
        host.append(span);
      }
      return new Map(
        variables.map((variable) => {
          const color = parseColor(getComputedStyle(spans.get(variable)!).backgroundColor);
          // An expression that is no color computes to transparent.
          return [variable, color === null || color.alpha === 0 ? null : color];
        }),
      );
    },
    remove: () => host.remove(),
  };
}

type ColorProbe = ReturnType<typeof createColorProbe>;
let probe: ColorProbe | null = null;

function readThemeTokens(): CombThemeTokens {
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined")
    return fallbackThemeTokens(false);
  const root = document.documentElement;
  const dark = root.classList.contains("dark");
  const fallback = fallbackThemeTokens(dark);

  const style = getComputedStyle(root);
  const resolved = new Map<string, ResolvedColor | null>();
  const unresolved: string[] = [];
  for (const variable of VARIABLES) {
    const value = style.getPropertyValue(variable).trim();
    const color = value === "" ? null : parseColor(value);
    resolved.set(variable, color);
    if (value !== "" && color === null) unresolved.push(variable);
  }
  if (unresolved.length > 0) {
    probe ??= createColorProbe();
    for (const [variable, color] of probe.resolve(unresolved)) resolved.set(variable, color);
  }

  const over = (base: ThemeRgbColor, name: TokenName): ThemeRgbColor => {
    for (const variable of TOKEN_VARIABLES[name]) {
      const color = resolved.get(variable);
      if (color != null) return mixThemeRgbColors(base, color.rgb, color.alpha);
    }
    return parseColor(fallback[name])!.rgb;
  };
  const background = over(parseColor(fallback.background)!.rgb, "background");
  const card = over(background, "card");
  const raised = over(card, "raised");
  const backdrop = mixThemeRgbColors(background, card, 0.35);
  const surfaces: Partial<Record<TokenName, ThemeRgbColor>> = { background, card, raised };
  const colors = Object.fromEntries(
    TOKEN_NAMES.map((name) => [name, themeRgbToHexColor(surfaces[name] ?? over(backdrop, name))]),
  ) as Record<TokenName, string>;
  return createThemeTokens(dark, colors);
}

const listeners = new Set<() => void>();
let snapshot: CombThemeTokens | null = null;
let disconnect: (() => void) | null = null;

function releaseProbe(): void {
  probe?.remove();
  probe = null;
}

/** Reads the theme again, and keeps the same object while no color changed. */
function refresh(): CombThemeTokens {
  const next = readThemeTokens();
  if (snapshot?.signature !== next.signature) snapshot = next;
  // Without a subscriber nothing would remove it later.
  if (disconnect === null) releaseProbe();
  return snapshot!;
}

const holdsStyle = (nodes: NodeList) =>
  Array.from(nodes).some((node) => node instanceof HTMLStyleElement);

/** Whether a `<style>` came, went or changed its text. The rest of the head has no theme colors. */
function touchesStyle({ target, addedNodes, removedNodes }: MutationRecord): boolean {
  // Setting textContent swaps the text node, which is a child change of the style itself.
  return (
    target instanceof HTMLStyleElement ||
    target.parentNode instanceof HTMLStyleElement ||
    holdsStyle(addedNodes) ||
    holdsStyle(removedNodes)
  );
}

function connect(): () => void {
  let active = true;
  let pending = false;
  // Applying a theme writes its CSS first and its variables after, so wait until both are there.
  const schedule = () => {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      if (!active) return;
      const before = snapshot;
      if (refresh() === before) return;
      for (const listener of listeners) listener();
    });
  };
  const root = new MutationObserver(schedule);
  root.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme-id"],
  });
  const head = new MutationObserver((records) => {
    if (records.some(touchesStyle)) schedule();
  });
  head.observe(document.head, { childList: true, subtree: true, characterData: true });
  const unsubscribeCss = subscribeThemeCss(schedule);
  return () => {
    active = false;
    root.disconnect();
    head.disconnect();
    unsubscribeCss();
  };
}

/** The current colors, always the same object until one of them changes. */
export function getCombThemeSnapshot(): CombThemeTokens {
  return disconnect !== null && snapshot !== null ? snapshot : refresh();
}

/** Calls `listener` after the colors changed. One set of observers serves every subscriber. */
export function subscribeCombTheme(listener: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  // Its own key, so that subscribing one function twice takes two calls to undo.
  const entry = () => listener();
  listeners.add(entry);
  if (disconnect === null) {
    disconnect = connect();
    refresh();
  }
  return () => {
    if (!listeners.delete(entry) || listeners.size > 0) return;
    disconnect?.();
    disconnect = null;
    releaseProbe();
  };
}

import appCss from "../../index.css?inline";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import { applyThemeCss } from "../../themeCss";
import {
  applyThemeColorPreview,
  applyThemePalette,
  EMBER_THEME,
  GROVE_THEME,
} from "../../themePalette";
import type { CombData } from "../host";
import { getCombThemeSnapshot, subscribeCombTheme } from "../themeTokens";
import type { CombAccount, CombThread } from "../types";
import { FleetMap } from "./FleetMap";
import { buildMapPalette, clusterSwatchColor } from "./fleetMapPalette";
import { readFleetMapCamera, saveFleetMapCamera, setFleetMapView } from "./fleetMapView";

const LAPTOP = EnvironmentId.make("laptop");
const ENV = { key: "laptop", label: "Laptop" };
const ACCOUNT: CombAccount = {
  key: "laptop:codex",
  label: "Codex",
  provider: { key: "codex", label: "Codex" },
  environment: ENV,
  instanceId: "codex",
};
const THREAD: CombThread = {
  key: "laptop:t1",
  ref: { environmentId: LAPTOP, threadId: ThreadId.make("t1") },
  title: "Paint the map",
  state: "working",
  unread: false,
  project: { key: "laptop:alpha", label: "alpha" },
  repo: null,
  environment: ENV,
  provider: ACCOUNT.provider,
  account: { key: ACCOUNT.key, label: ACCOUNT.label },
  model: { key: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  group: null,
  branch: null,
  tags: [],
  parentKey: null,
  rootKey: "laptop:t1",
  runningSubagents: 0,
  pullRequests: 0,
  githubPrKeys: [],
  githubIssueKeys: [],
  pinned: false,
  activityAt: 1_700_000_000_000,
  askedAt: 1_700_000_000_000,
  workingSince: 1_700_000_000_000,
  snoozedUntil: null,
  limitResetAt: null,
  note: null,
};
const DATA = {
  ready: true,
  now: 1_700_001_000_000,
  threads: [THREAD],
  availableAccounts: [ACCOUNT],
  providers: new Map(),
  projectsByKey: new Map(),
  environmentIds: [LAPTOP],
} as unknown as CombData;

const PROBE = "[data-comb-theme-probe]";

/** The app's own stylesheet and the default dark theme, put back as they were at the end. */
function useDarkTheme() {
  const stack = new DisposableStack();
  const root = document.documentElement;
  const { className } = root;
  const inline = root.getAttribute("style") ?? "";
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  root.classList.add("dark");
  stack.defer(() => {
    applyThemePalette("dark");
    applyThemeCss(undefined);
    root.className = className;
    root.setAttribute("style", inline);
    style.remove();
  });
  return stack;
}

function injectStyle(css: string): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  return style;
}

async function mountMap() {
  const stack = new AsyncDisposableStack();
  stack.use(useDarkTheme());
  saveFleetMapCamera(null);
  setFleetMapView({
    tab: "map",
    scope: "live",
    clusterMode: "accounts",
    providerKey: null,
    accountKey: null,
    modelKey: null,
    hiddenClusterIds: new Set(),
    railOpen: true,
  });
  stack.defer(() => saveFleetMapCamera(null));
  await page.viewport(1200, 760);
  const screen = stack.use(
    await render(
      <SharedTooltipProvider>
        <div className="@container/cockpit flex h-screen w-screen flex-col bg-background">
          <FleetMap data={DATA} capacityOf={() => null} onOpen={() => {}} />
        </div>
      </SharedTooltipProvider>,
    ),
  );
  await screen.getByRole("button", { name: "Fit" }).click();
  await vi.waitFor(() => expect(readFleetMapCamera()).not.toBeNull());
  const context = document.querySelector("canvas")!.getContext("2d")!;
  /** The backdrop in a corner that no orb or label reaches. */
  const corner = () => Array.from(context.getImageData(1, 1, 1, 1).data.slice(0, 3));
  /** Waits until the corner shows the backdrop of the live theme. */
  const expectPainted = () =>
    vi.waitFor(() => {
      const { bgBase } = buildMapPalette(getCombThemeSnapshot());
      const wanted = [1, 3, 5].map((at) => Number.parseInt(bgBase.slice(at, at + 2), 16));
      const off = corner().map((value, index) => Math.abs(value - wanted[index]!));
      expect(Math.max(...off)).toBeLessThanOrEqual(2);
    });
  await expectPainted();
  return {
    screen,
    /** The font of the last label painted. */
    labelFont: () => context.font,
    /** Makes a change to the theme, and waits for its colors to reach the canvas. */
    paintAfter: async (change: () => void) => {
      const before = getCombThemeSnapshot();
      change();
      await vi.waitFor(() => expect(getCombThemeSnapshot()).not.toBe(before));
      await expectPainted();
    },
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

describe("FleetMap theme", () => {
  it("repaints once for each theme of the same appearance and once for its logos, with the dots in the same colors", async () => {
    await using mounted = await mountMap();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    using _raf = { [Symbol.dispose]: () => raf.mockRestore() };
    const dot = () =>
      mounted.screen
        .getByRole("group", { name: "Account limits" })
        .element()
        .querySelector<HTMLElement>("[style*='background-color']")!;
    const seen = new Set([buildMapPalette(getCombThemeSnapshot()).signature]);

    const switches = [
      () => applyThemePalette("ember", "dark"),
      () => applyThemePalette("grove", "dark"),
      // The theme editor writes its draft straight to the root.
      () =>
        applyThemeColorPreview(
          { ...EMBER_THEME.variants!.dark!, canvas: "#1c1917", surface: "#3b2f2a" },
          "dark",
          undefined,
        ),
      // An adopted sheet, with an expression that only the browser can work out.
      () =>
        applyThemeCss(
          "html:root[data-theme-id]:not([data-theme-id='']) { --background: color-mix(in oklab, #402010 80%, white); }",
        ),
    ];
    for (const [index, change] of switches.entries()) {
      await mounted.paintAfter(change);
      // Counted from the first switch. A logo in the text color loads again, which paints once more.
      expect(raf.mock.calls.length).toBeGreaterThan(index);
      expect(raf.mock.calls.length).toBeLessThanOrEqual(2 * (index + 1));
      const palette = buildMapPalette(getCombThemeSnapshot());
      expect(palette.dark).toBe(true);
      expect(seen).not.toContain(palette.signature);
      seen.add(palette.signature);
      const [r, g, b] = [1, 3, 5].map((at) =>
        Number.parseInt(clusterSwatchColor(ACCOUNT.key, palette).slice(at, at + 2), 16),
      );
      await vi.waitFor(() =>
        expect(getComputedStyle(dot()).backgroundColor).toBe(`rgb(${r}, ${g}, ${b})`),
      );
    }
  });

  it("stays idle until a color changes", async () => {
    await using mounted = await mountMap();
    const raf = vi.spyOn(window, "requestAnimationFrame");
    using _raf = { [Symbol.dispose]: () => raf.mockRestore() };
    const root = document.documentElement;

    const meta = document.createElement("meta");
    const link = document.createElement("link");
    document.head.append(meta, link);
    const unrelated = injectStyle(".not-on-the-map { color: red; }");
    root.style.setProperty("--not-a-color", "1px");
    root.classList.add("not-a-theme");
    using _cleanup = {
      [Symbol.dispose]: () => {
        for (const element of [meta, link, unrelated]) element.remove();
        root.classList.remove("not-a-theme");
      },
    };
    applyThemePalette("dark");
    // The observers and the store answer in microtasks, and a repaint asks for its frame there.
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(raf).not.toHaveBeenCalled();

    const style = document.createElement("style");
    const edits = [
      () => {
        style.textContent = "html:root { --background: rgb(60 20 20) !important; }";
        document.head.append(style);
      },
      () => {
        style.textContent = "html:root { --background: rgb(20 60 20) !important; }";
      },
      () => {
        style.firstChild!.nodeValue = "html:root { --background: rgb(20 20 60) !important; }";
      },
      () => style.remove(),
    ];
    for (const [index, edit] of edits.entries()) {
      await mounted.paintAfter(edit);
      expect(raf).toHaveBeenCalledTimes(index + 1);
    }

    // The UI font is a root style that changes no color, and the labels need it.
    root.style.setProperty("--font-sans", "monospace");
    await vi.waitFor(() => expect(mounted.labelFont()).toContain("monospace"));
  });

  it("lets go of the page when it unmounts", async () => {
    await using mounted = await mountMap();
    expect(document.querySelectorAll(PROBE)).toHaveLength(1);
    const disconnected = vi.spyOn(MutationObserver.prototype, "disconnect");
    using _spy = { [Symbol.dispose]: () => disconnected.mockRestore() };
    await mounted.screen.unmount();
    expect(document.querySelector(PROBE)).toBeNull();
    // The root and head observers of the store, and the font observer of the canvas.
    expect(disconnected.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});

describe("theme tokens", () => {
  it("resolves expressions, alpha and missing variables to opaque colors", () => {
    using _theme = useDarkTheme();
    const style = injectStyle(`html:root {
      --background: rgb(0 0 0) !important;
      --card: rgb(255 255 255 / 0.5) !important;
      --surface-raised: color-mix(in srgb, white 50%, transparent) !important;
      --info: oklch(from rgb(0 0 255) l c h) !important;
      --contrast-foreground: !important;
      --foreground: rgb(1 2 3) !important;
      --success: not-a-color !important;
    }`);
    using _style = { [Symbol.dispose]: () => style.remove() };
    const tokens = getCombThemeSnapshot();
    expect(tokens).toMatchObject({
      dark: true,
      background: "#000000",
      card: "#808080",
      raised: "#bfbfbf",
      info: "#0000ff",
      foreground: "#010203",
      success: "#5eead4",
    });
    for (const [name, color] of Object.entries(tokens))
      if (name !== "dark" && name !== "signature") expect(color).toMatch(/^#[0-9a-f]{6}$/);
    // A read without a subscriber leaves nothing behind.
    expect(document.querySelector(PROBE)).toBeNull();
    expect(getCombThemeSnapshot()).toBe(tokens);
  });

  it("tells every subscriber once, after the whole theme is there", async () => {
    using _theme = useDarkTheme();
    const first: string[] = [];
    const second = vi.fn();
    const unsubscribe = [
      subscribeCombTheme(() => first.push(getCombThemeSnapshot().signature)),
      subscribeCombTheme(second),
    ];
    const before = getCombThemeSnapshot();
    applyThemePalette(GROVE_THEME.id, "dark");
    expect(getCombThemeSnapshot()).toBe(before);
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    expect(first).toEqual([getCombThemeSnapshot().signature]);

    unsubscribe[0]!();
    expect(document.querySelector(PROBE)).not.toBeNull();
    unsubscribe[1]!();
    expect(document.querySelector(PROBE)).toBeNull();
    // With nobody listening, a read is still fresh.
    applyThemePalette(EMBER_THEME.id, "dark");
    expect(getCombThemeSnapshot().signature).not.toBe(first[0]);
    expect(second).toHaveBeenCalledTimes(1);
  });
});

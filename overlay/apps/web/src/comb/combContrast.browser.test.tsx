import appCss from "../index.css?inline";
import combCss from "./comb.css?inline";
import {
  getDefaultThemeColors,
  themeContrastRatio,
  type ThemeRgbColor,
} from "@t3tools/shared/themeColors";
import { BUILT_IN_THEME_IDS } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { applyThemeCss } from "../themeCss";
import { applyThemeColorPreview, applyThemePalette } from "../themePalette";
import { type AccountCapacity, CAPACITY_TONE } from "./detail/accountCapacity";
import { CapacityBar, FleetHealthStrip } from "./detail/FleetCharts";
import { buildMapPalette } from "./detail/fleetMapPalette";
import { parseGithubProfile } from "./detail/githubProfile";
import { GithubShippingWidget } from "./detail/GithubShippingWidget";
import { AttentionSection } from "./detail/PulseCards";
import { CombNotificationsPanel } from "./detail/CombNotificationsPanel";
import { CombAttentionMark, CombMachineIcon, CombPrChecksMark, StateMark } from "./marks";
import { makeCombData, makeCombThread } from "./combHarness.browser";
import { COMB_NOTIFICATIONS_STORAGE_KEY, type CombNotificationItem } from "./combNotifications";
import { getCombThemeSnapshot } from "./themeTokens";
import type { CombMachineColorSlot, CombThread } from "./types";

type Mode = "light" | "dark";
type ThemeColors = ReturnType<typeof getDefaultThemeColors>;

/** `kurofoam` is a draft of the theme editor, with the colors a suite gives. */
function applyTheme(id: string, mode: Mode, kurofoam: ThemeColors): void {
  if (id === "kurofoam") applyThemeColorPreview(kurofoam, mode, undefined);
  else applyThemePalette(id === "default" ? mode : id, mode);
  document.documentElement.classList.toggle("dark", mode === "dark");
}

/** A transition would report the color it starts from. */
function finishAnimations(): void {
  for (const animation of document.getAnimations()) animation.finish();
}

function injectStyle(css: string) {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

/** The app's and Comb's styles, with ways to read colors. The page is put back at the end. */
function openThemeLab() {
  const stack = new DisposableStack();
  const root = document.documentElement;
  const { className } = root;
  const inline = root.getAttribute("style") ?? "";
  stack.use(injectStyle(appCss));
  stack.use(injectStyle(combCss));
  const probe = document.createElement("div");
  document.body.append(probe);
  stack.defer(() => {
    probe.remove();
    applyThemePalette("light");
    applyThemeCss(undefined);
    root.className = className;
    root.setAttribute("style", inline);
  });
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  /** The pixel these colors make, the last on top. Computed ones can be in any color space. */
  const paint = (...layers: ReadonlyArray<string>): ThemeRgbColor => {
    canvas.clearRect(0, 0, 1, 1);
    for (const layer of layers) {
      canvas.fillStyle = layer;
      canvas.fillRect(0, 0, 1, 1);
    }
    const [r = 0, g = 0, b = 0] = canvas.getImageData(0, 0, 1, 1).data;
    return { r, g, b };
  };
  const resolve = (color: string) => {
    probe.style.backgroundColor = color;
    return getComputedStyle(probe).backgroundColor;
  };
  return {
    paint,
    resolve,
    token: (name: string) => resolve(`var(${name})`),
    /** Of a color on the pixel that the layers below it make. */
    contrast: (color: string, ...layers: ReadonlyArray<string>) =>
      themeContrastRatio(paint(...layers, color), paint(...layers)),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

const fill = (element: Element) => getComputedStyle(element).backgroundColor;
const ink = (element: Element) => getComputedStyle(element).color;

/** The surfaces and inks of KuroFoam Slate that a sidebar row is drawn with. */
const OUTLINE_KUROFOAM = {
  dark: {
    ...getDefaultThemeColors("dark"),
    canvas: "#101719",
    sidebar: "#0b1113",
    surface: "#1b2528",
    surfaceRaised: "#293539",
    text: "#e9efeb",
    sidebarForeground: "#e9efeb",
    mutedForeground: "#afbfbd",
    accentSurface: "#274044",
    messageAction: "#6cd6cc",
  },
  light: {
    ...getDefaultThemeColors("light"),
    canvas: "#eff1ee",
    sidebar: "#e4e9e6",
    surface: "#ffffff",
    surfaceRaised: "#f6f9fa",
    text: "#192623",
    sidebarForeground: "#192623",
    mutedForeground: "#445a64",
    accentSurface: "#dbe9e8",
    messageAction: "#005a53",
  },
};
const OUTLINE_THEMES = (["light", "dark"] as const).flatMap((mode) =>
  (["default", "kurofoam", ...BUILT_IN_THEME_IDS] as const).map((id) => ({ id, mode })),
);
const SLOTS: ReadonlyArray<CombMachineColorSlot> = [0, 1, 2, 3, 4, 5];
const CHECKS = ["passing", "pending", "failing"] as const;
const REASONS = ["approval", "question", "action", "request", "limit"] as const;
/** The backgrounds a row of the outline paints, on the list and on the open project's tint. */
const ROWS = {
  resting: "",
  hovered: "bg-sidebar-row-hover/60",
  selected: "bg-sidebar-foreground/10",
};

const MARKS = (
  <>
    {SLOTS.map((colorSlot) => (
      <span key={colorSlot} data-mark={`machine ${colorSlot}`}>
        <CombMachineIcon
          machine={{ key: "m", label: "Machine", kind: "laptop", isLocal: false, colorSlot }}
        />
      </span>
    ))}
    {CHECKS.map((checks) => (
      <span key={checks} data-mark={`checks ${checks}`}>
        <CombPrChecksMark checks={checks} />
      </span>
    ))}
    {REASONS.map((reason) => (
      <span key={reason} data-mark={`reason ${reason}`}>
        <CombAttentionMark state={reason === "limit" ? "failed" : "needsYou"} reason={reason} />
      </span>
    ))}
  </>
);

it("keeps every machine, checks and reason mark at 3:1 on every row of every theme", async () => {
  await using stack = new AsyncDisposableStack();
  const { contrast, paint } = stack.use(openThemeLab());
  // The Comb page takes the sidebar colors of the theme; the app sidebar sets its own.
  const screen = stack.use(
    await render(
      <SharedTooltipProvider>
        {["page", "app sidebar"].map((scope) => (
          <div
            key={scope}
            data-scope={scope}
            {...(scope === "page" ? {} : { "data-app-sidebar": "" })}
            className="bg-sidebar text-sidebar-foreground"
          >
            {[false, true].map((washed) =>
              Object.entries(ROWS).map(([row, background]) => (
                <div
                  key={`${row} ${washed}`}
                  data-surface={washed ? `${row} on wash` : row}
                  {...(washed ? { className: "comb-project-wash", "data-frame": "only" } : {})}
                >
                  <div data-row="" className={background}>
                    {MARKS}
                  </div>
                </div>
              )),
            )}
          </div>
        ))}
      </SharedTooltipProvider>,
    ),
  );

  const cells: Array<{ at: string; ratio: number }> = [];
  for (const { id, mode } of OUTLINE_THEMES) {
    applyTheme(id, mode, OUTLINE_KUROFOAM[mode]);
    finishAnimations();
    const canvasColor = getComputedStyle(document.body).backgroundColor;

    for (const scope of screen.container.querySelectorAll<HTMLElement>("[data-scope]"))
      for (const surface of scope.querySelectorAll<HTMLElement>("[data-surface]")) {
        const layers = [
          canvasColor,
          getComputedStyle(scope).backgroundColor,
          getComputedStyle(surface, "::before").backgroundColor,
          getComputedStyle(surface.querySelector("[data-row]")!).backgroundColor,
        ];
        for (const mark of surface.querySelectorAll<HTMLElement>("[data-mark]")) {
          const ratio = contrast(ink(mark.querySelector("svg")!), ...layers);
          const at = `${mark.dataset.mark}: ${id} ${mode}, ${scope.dataset.scope}, ${surface.dataset.surface}`;
          cells.push({ at, ratio });
        }
      }
  }
  expect(cells).toHaveLength(
    OUTLINE_THEMES.length * 2 * 6 * (SLOTS.length + CHECKS.length + REASONS.length),
  );
  expect(cells.filter(({ ratio }) => !(ratio >= 3))).toEqual([]);

  // The wash is really there and opaque, or the cells above measured the bare list twice.
  const list = screen.container.querySelector("[data-scope=page]")!;
  const wash = getComputedStyle(list.querySelector(".comb-project-wash")!, "::before");
  const washPixel = paint(wash.backgroundColor);
  expect(washPixel).not.toEqual(paint(fill(list)));
  expect(paint("#ff00ff", wash.backgroundColor)).toEqual(washPixel);
  expect([wash.borderTopWidth, wash.borderTopLeftRadius]).toEqual(["0px", "8px"]);
});

const CHECKED_AT = "2026-12-30T18:00:00.000Z";
const NOW = Date.parse(CHECKED_AT);
const DAY_MS = 24 * 60 * 60_000;
const FIRST_WEEK = "2026-10-11";
const WEEKS = Array.from({ length: 12 }, (_, index) => index);

const SHIPPING = {
  openTotal: 3,
  openPublic: 3,
  mergedPublic: 49,
  openSampled: 3,
  openBefore: 0,
  repoCount: 4,
  weeks: WEEKS.map((index) => ({
    startDate: new Date(Date.parse(FIRST_WEEK) + index * 7 * DAY_MS).toISOString().slice(0, 10),
    // One merge was not read, so that the popover also says what its counts leave out.
    merged: index === 11 ? 5 : 4,
    sampled: 4,
    repos: Math.min(index + 1, 4),
    stillOpen: index === 11 ? 3 : 0,
  })),
  repos: ["app", "docs", "site", "tools"].map((name, index) => ({
    repo: `acme/${name}`,
    openPrs: index === 0 ? 3 : 0,
    mergedPrs: 12 - index,
    // One more repository each week until all four have merges, so that every level is drawn.
    recentMerged12w: WEEKS.map((week) => (week < index ? 0 : 1)),
    lastMergedAt: "2026-12-28T00:00:00.000Z",
  })),
};

/** Through the parser. */
function snapshotOf() {
  const snapshot = parseGithubProfile(
    JSON.stringify({
      version: 2,
      pollIntervalSec: 900,
      checkedAt: CHECKED_AT,
      staleReason: null,
      login: "example",
      profileUrl: "https://github.com/example",
      calendar: Array.from({ length: 364 }, (_, index) => {
        const day = NOW - (363 - index) * DAY_MS;
        const week = Math.floor((day - Date.parse(FIRST_WEEK)) / (7 * DAY_MS));
        return { date: new Date(day).toISOString().slice(0, 10), count: week < 0 ? 0 : week % 5 };
      }),
      stats: {
        commits: 724,
        prs: 186,
        reviews: 83,
        issues: 24,
        totalContributions: 144,
        mergedPrsTotal: 1_264,
        externalMergedPrs: 951,
        distinctExternalRepos: 37,
        distinctExternalReposExact: false,
        currentStreak: 4,
        bestStreak: 28,
        activeToday: true,
      },
      shipping: SHIPPING,
    }),
  );
  if (snapshot === null) throw new Error("The fixture is not valid");
  return snapshot;
}

/** `--primary` is the message action of a theme, and not its accent. */
const SHIPPING_KUROFOAM = {
  ...getDefaultThemeColors("dark"),
  canvas: "#101719",
  surface: "#152023",
  text: "#f1f5f6",
  accent: "#6cd6cc",
  messageAction: "#6cd6cc",
};
const SHIPPING_BUILT_IN = ["default", "grove", "ocean", "ember", "iris", "t3-chat"];
/** Each appearance in one run, so that nearly every step keeps the `dark` class as it is. */
const SHIPPING_THEMES = [
  ...SHIPPING_BUILT_IN.map((id) => ({ id, mode: "light" as const })),
  ...SHIPPING_BUILT_IN.map((id) => ({ id, mode: "dark" as const })),
  { id: "kurofoam", mode: "dark" as const },
];

async function openShipping() {
  await using stack = new AsyncDisposableStack();
  const lab = stack.use(openThemeLab());
  const container = document.createElement("div");
  container.style.width = "460px";
  const screen = stack.use(
    await render(
      <SharedTooltipProvider>
        <GithubShippingWidget
          profile={{
            status: "ready",
            stale: false,
            refreshing: false,
            refresh: async () => {},
            snapshot: snapshotOf(),
          }}
          nowMs={NOW}
          projects={[]}
          activeProjects={[]}
          onFilterProject={() => {}}
        />
      </SharedTooltipProvider>,
      { container },
    ),
  );
  const owned = stack.move();
  return { ...lab, screen, [Symbol.asyncDispose]: () => owned.disposeAsync() };
}

const one = (root: ParentNode, selector: string) => {
  const element = root.querySelector(selector);
  if (element === null) throw new Error(`Nothing matches ${selector}`);
  return element;
};
describe("GitHub shipping themes", () => {
  it("recolors the levels, Clear and the badges in place, and keeps them readable", async () => {
    await using widget = await openShipping();
    const { contrast, paint, token } = widget;
    const { container } = widget.screen;
    await userEvent.click(one(container, `[data-week="${FIRST_WEEK}"]`));
    // The first four weeks have one to four repositories, a level each.
    const bars = SHIPPING.weeks
      .slice(0, 4)
      .map(({ startDate }) => one(container, `[data-week="${startDate}"] [data-mark="repos"]`));
    const clear = one(container, "[data-clear]");
    // A level from 1 to 3 has a next one, so its mark is in the ink and not in plain text.
    const badge = one(
      container,
      'li :is([data-level="1"], [data-level="2"], [data-level="3"])[role="img"]',
    );
    const glyph = one(badge, "svg");
    const tick = one(badge, ":scope > span > span");

    let before: string | null = null;
    for (const theme of SHIPPING_THEMES) {
      const name = `${theme.id} ${theme.mode}`;
      applyTheme(theme.id, theme.mode, SHIPPING_KUROFOAM);
      const background = token("--background");
      if (theme.id === "kurofoam") {
        expect(
          ["--background", "--card", "--foreground", "--primary"].map((role) => paint(token(role))),
        ).toEqual(
          [
            SHIPPING_KUROFOAM.canvas,
            SHIPPING_KUROFOAM.surface,
            SHIPPING_KUROFOAM.text,
            SHIPPING_KUROFOAM.messageAction,
          ].map((color) => paint(color)),
        );
      }

      const colors = bars.map((bar) => JSON.stringify(paint(background, fill(bar))));
      expect(new Set(colors).size, name).toBe(4);
      const steps = bars.map((bar) => contrast(fill(bar), background));
      expect(steps[0], name).toBeGreaterThan(1.3);
      for (const [index, step] of steps.slice(1).entries()) {
        expect(step / steps[index]!, `${name}, level ${index + 2}`).toBeGreaterThan(1.2);
      }

      for (const color of [ink(clear), ink(glyph), fill(tick)]) {
        expect(paint(color), name).toEqual(paint(token("--comb-action-ink")));
        expect(contrast(color, background), name).toBeGreaterThanOrEqual(4.5);
      }
      // The same elements each time, so a theme that changes nothing would show here.
      const now = JSON.stringify([colors[3], paint(ink(glyph))]);
      expect(now, name).not.toBe(before);
      before = now;
    }
    expect([...bars, clear, badge].every((element) => element.isConnected)).toBe(true);
  });

  it("tells merged, open and pinned work apart on the card and in the popover", async () => {
    await using widget = await openShipping();
    const { contrast, paint, token } = widget;
    const { container } = widget.screen;
    await userEvent.click(one(container, `[data-week="${FIRST_WEEK}"]`));
    await userEvent.click(widget.screen.getByRole("button", { name: "+2 more shown" }));
    const list = page.getByRole("list", { name: "All repositories shown" });
    await expect.element(list).toBeVisible();
    const popup = list.element();
    expect(container.contains(popup)).toBe(false);
    const panel = popup.closest('[data-slot="popover-popup"]')!;
    const texts = [...panel.querySelectorAll("*")].filter((element) =>
      [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim()),
    );
    for (const text of ["Last 12 weeks", "Repository", "M", "Observed in up to 100"]) {
      expect(texts.some((element) => element.textContent!.startsWith(text))).toBe(true);
    }

    for (const theme of SHIPPING_THEMES) {
      const name = `${theme.id} ${theme.mode}`;
      applyTheme(theme.id, theme.mode, SHIPPING_KUROFOAM);
      for (const text of texts) {
        expect(
          contrast(ink(text), token("--popover")),
          `${name}: ${text.textContent}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      const merged = token("--comb-ship-merged");
      const week = one(container, '[data-week="2026-12-27"]');
      expect(paint(fill(one(week, '[data-mark="merged"]'))), name).toEqual(paint(merged));
      for (const [root, surface] of [
        [container, token("--background")],
        [popup, token("--popover")],
      ] as const) {
        const open = getComputedStyle(one(root, '[data-mark="repo-open"]'));
        expect(open.borderTopWidth, name).toBe("1px");
        expect(paint(surface, open.backgroundColor), name).toEqual(paint(surface));
        expect(contrast(open.borderTopColor, surface), name).toBeGreaterThanOrEqual(3);

        const rest = fill(one(root, '[data-mark="repo-merged"]'));
        const pinned = fill(one(root, '[data-mark="repo-pinned"]'));
        expect(paint(pinned), name).toEqual(paint(merged));
        expect(contrast(rest, surface), name).toBeGreaterThan(1.5);
        expect(
          themeContrastRatio(paint(surface, pinned), paint(surface, rest)),
          name,
        ).toBeGreaterThanOrEqual(2.5);
      }
    }
  });
});

/** The same theme with the overlay that a popover shows. */
const ATTENTION_KUROFOAM = {
  dark: { ...OUTLINE_KUROFOAM.dark, surfaceOverlay: "#303e43" },
  light: { ...OUTLINE_KUROFOAM.light, surfaceOverlay: "#f6f9fa" },
};
const THREAD = makeCombThread("t1", {
  title: "Paint the map",
  state: "working",
  project: { key: "laptop:alpha", label: "alpha" },
  model: { key: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  activityAt: 1_700_000_000_000,
  askedAt: 1_700_000_000_000,
  workingSince: 1_700_000_000_000,
});
const DATA = makeCombData({ threads: [THREAD], now: 1_700_001_000_000 });
const ATTENTION_THEMES = (["dark", "light"] as const).flatMap((mode) =>
  (["default", "kurofoam", "ember"] as const).map((id) => ({ id, mode })),
);
const STATES = ["needsYou", "failed", "unread", "working", "quiet", "snoozed", "settled"] as const;
const TONES = ["normal", "warning", "error"] as const;
const capacity = (tone: AccountCapacity["tone"]): AccountCapacity => ({
  label: "50% left",
  resetsIn: null,
  tone,
  remainingPct: 50,
  detail: "",
});
const NOTIFICATIONS = (
  [
    "approval",
    "question",
    "action",
    "request",
    "failed",
    "limited",
    "permission_denied",
    "completed",
  ] as const
).flatMap((kind) =>
  (["unread", "read", "dismissed"] as const).map((status): CombNotificationItem => ({
    id: `${kind} ${status}`,
    kind,
    environmentId: THREAD.ref.environmentId,
    threadId: THREAD.ref.threadId,
    threadKey: THREAD.key,
    projectName: "alpha",
    reason: null,
    occurredAt: DATA.now,
    readAt: status === "read" ? DATA.now : null,
    dismissedAt: status === "dismissed" ? DATA.now : null,
  })),
);
const WARNING_ROLES = ["warning", "error", "destructive"].flatMap((role) => [
  `--${role}`,
  `--${role}-foreground`,
  `--${role}-surface`,
]);

describe("attention palette", () => {
  it("stands out on every surface of every theme, and uses no warning or error color", async () => {
    await using stack = new AsyncDisposableStack();
    const { contrast, paint, resolve, token } = stack.use(openThemeLab());
    localStorage.setItem(
      COMB_NOTIFICATIONS_STORAGE_KEY,
      JSON.stringify({ version: 1, items: NOTIFICATIONS, seen: [], seenThrough: 0 }),
    );
    stack.defer(() => localStorage.removeItem(COMB_NOTIFICATIONS_STORAGE_KEY));
    /** The text color with the opacity of the element and all around it, which `color` leaves out. */
    const inkOf = (element: Element) => {
      let opacity = 1;
      for (let each: Element | null = element; each !== null; each = each.parentElement)
        opacity *= Number(getComputedStyle(each).opacity);
      return resolve(`color-mix(in srgb, ${ink(element)} ${opacity * 100}%, transparent)`);
    };

    const blocked = (id: string, limited: boolean): CombThread => ({
      ...THREAD,
      key: id,
      title: id,
      state: "failed",
      note: limited ? "Usage limit reached" : "Stopped",
      limitResetAt: limited ? "2026-12-31T00:00:00.000Z" : null,
    });
    const screen = stack.use(
      await render(
        <SharedTooltipProvider>
          <div data-palette="" className="@container/cockpit">
            {STATES.map((state) => (
              <span key={state} data-state={state}>
                <StateMark state={state} />
              </span>
            ))}
            {TONES.map((tone) => (
              <span key={tone} data-tone={tone}>
                <CapacityBar capacity={capacity(tone)} />
                <CapacityBar capacity={capacity(tone)} size="tight" />
                <span data-text="" className={CAPACITY_TONE[tone]}>
                  50%
                </span>
              </span>
            ))}
            <FleetHealthStrip
              counts={{ needsYou: 1, failed: 1, unread: 1, working: 1, quiet: 1 }}
              activeStates={new Set()}
              onToggleState={() => {}}
            />
            <AttentionSection
              title="Blocked"
              state="failed"
              kind="blocked"
              threads={[blocked("limited", true), blocked("stopped", false)]}
              nowMs={0}
              onShowAll={() => {}}
              onOpen={() => {}}
            />
            <CombNotificationsPanel data={DATA} onOpenThread={() => {}} />
          </div>
        </SharedTooltipProvider>,
      ),
    );
    await screen.getByRole("button", { name: "History" }).click();
    const root = screen.container.querySelector("[data-palette]")!;
    const markColor = (state: (typeof STATES)[number]) => {
      const style = getComputedStyle(root.querySelector(`[data-state=${state}] > span > *`)!);
      if (state === "working") return style.borderTopColor;
      return state === "settled" ? style.color : style.backgroundColor;
    };
    const badges = [...root.querySelectorAll("[data-slot=badge]")];
    expect(badges.map((badge) => badge.textContent)).toEqual([
      expect.stringMatching(/^Limit/),
      "Failed",
    ]);
    const icons = [...root.querySelectorAll("[data-comb-panel] li > button > svg")];
    expect(icons).toHaveLength(NOTIFICATIONS.length);

    for (const { id, mode } of ATTENTION_THEMES) {
      const theme = `${id} ${mode}`;
      applyTheme(id, mode, ATTENTION_KUROFOAM[mode]);
      finishAnimations();

      const [background, card, popover, sidebar, accent, hover, selected, raised] = [
        "var(--background)",
        "var(--card)",
        "var(--popover)",
        "var(--sidebar)",
        "var(--accent)",
        "color-mix(in oklab, var(--accent) 50%, transparent)",
        "color-mix(in oklab, var(--sidebar-foreground) 10%, transparent)",
        "var(--surface-raised)",
      ].map(resolve) as [string, string, string, string, string, string, string, string];
      const surfaces = Object.entries({
        background: [background],
        hoverOnCanvas: [background, hover],
        activeOnCanvas: [background, accent],
        card: [background, card],
        popover: [background, popover],
        sidebar: [background, sidebar],
        active: [background, card, accent],
        selected: [background, sidebar, selected],
      });
      for (const [name, layers] of surfaces) {
        const on = `${theme} on ${name}`;
        for (const state of STATES)
          expect(contrast(markColor(state), ...layers), `${on}: ${state}`).toBeGreaterThanOrEqual(
            3,
          );
        // No selected row of the outline shows a capacity.
        if (name === "selected") continue;
        for (const tone of TONES) {
          const [bar, tightBar, text] = root.querySelector(`[data-tone=${tone}]`)!.children;
          for (const [barKind, barEl] of [
            ["default", bar!],
            ["tight", tightBar!],
          ] as const) {
            expect(
              contrast(fill(barEl.firstElementChild!), ...layers),
              `${on}: ${tone} ${barKind} fill`,
            ).toBeGreaterThanOrEqual(3);
            expect(
              contrast(fill(barEl.firstElementChild!), ...layers, fill(barEl)),
              `${on}: ${tone} ${barKind} fill on its track`,
            ).toBeGreaterThanOrEqual(3);
          }
          expect(
            contrast(inkOf(text!), ...layers),
            `${on}: ${tone} capacity`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const [index, icon] of icons.entries())
        for (const surface of [[background], [background, card]])
          for (const row of [[], [hover]]) {
            expect(
              contrast(inkOf(icon), ...surface, ...row),
              `${theme}: ${NOTIFICATIONS[index]!.id} icon`,
            ).toBeGreaterThanOrEqual(3);
          }
      for (const badge of badges) {
        const { backgroundColor } = getComputedStyle(badge);
        const { color } = getComputedStyle(badge.firstElementChild ?? badge);
        // The row of a picked account rests on the accent, and the composer can be a raised surface.
        for (const surface of [[card], [card, accent], [raised]]) {
          const layers = [background, ...surface, backgroundColor];
          expect(
            contrast(color, ...layers),
            `${theme}: ${badge.textContent}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }

      const map = buildMapPalette(getCombThemeSnapshot());
      const { track: _, ...arcs } = map.capacityArc;
      for (const [name, color] of Object.entries({
        ...map.stateRing,
        ...arcs,
        crossAccount: map.crossAccountStroke,
      }))
        expect(contrast(color, map.bgBase), `${theme} map: ${name}`).toBeGreaterThanOrEqual(3);

      // With these roles in a color of their own, whatever still used one would show it.
      const drawn = () => [
        ...[...root.querySelectorAll("*")].map((element) => {
          const { color, backgroundColor, borderColor, boxShadow } = getComputedStyle(element);
          return [color, backgroundColor, borderColor, boxShadow].join(" ");
        }),
        ...Object.values(buildMapPalette(getCombThemeSnapshot()).stateRing),
        ...Object.values(buildMapPalette(getCombThemeSnapshot()).capacityArc),
        buildMapPalette(getCombThemeSnapshot()).crossAccountStroke,
      ];
      const before = drawn();
      // Taken away with the turn, even one that fails, as the other tests share this page.
      using _sentinel = injectStyle(
        `html:root:root:root { ${WARNING_ROLES.map((role) => `${role}: #ff00ff !important;`).join(" ")} }`,
      );
      expect(paint(token("--warning")), theme).toEqual({ r: 255, g: 0, b: 255 });
      expect(paint(token("--destructive")), theme).toEqual({ r: 255, g: 0, b: 255 });
      finishAnimations();
      expect(drawn(), theme).toEqual(before);
    }
  });
});

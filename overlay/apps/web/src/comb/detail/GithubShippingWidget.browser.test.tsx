import appCss from "../../index.css?inline";
import combCss from "../comb.css?inline";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SharedTooltipProvider } from "../../components/ui/shared-tooltip";
import type { GithubProfileState } from "../useGithubProfile";
import { type GithubProfileSnapshot, parseGithubProfile } from "./githubProfile";
import { GithubShippingWidget } from "./GithubShippingWidget";

const CHECKED_AT = "2026-12-30T18:00:00.000Z";
const NOW = Date.parse(CHECKED_AT);
type ReadyProfile = Extract<GithubProfileState, { readonly status: "ready" }>;
const SNAPSHOT: Omit<GithubProfileSnapshot, "shipping"> = {
  checkedAt: CHECKED_AT,
  staleReason: null,
  login: "example",
  profileUrl: "https://github.com/example",
  calendar: Array.from({ length: 364 }, (_, index) => ({
    date: new Date(NOW - (363 - index) * 24 * 60 * 60_000).toISOString().slice(0, 10),
    count: index % 12,
  })),
  stats: {
    commits: 724,
    prs: 186,
    reviews: 83,
    issues: 24,
    totalContributions: 1_986,
    mergedPrsTotal: 1_264,
    externalMergedPrs: 951,
    distinctExternalRepos: 37,
    distinctExternalReposExact: false,
    currentStreak: 3,
    bestStreak: 11,
    activeToday: true,
  },
};
/** The first week the card shows, and the one that holds today. */
const WIDE_FIRST = "2026-10-11";
const THIS_WEEK = "2026-12-27";

const APP_MERGES = [2, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 4];
/** `acme/app` is the first, and each after it has one merge in the first week. */
const REPOS = Array.from({ length: 10 }, (_, index) => {
  const recentMerged12w = index === 0 ? APP_MERGES : [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return {
    repo: ["acme/app", "acme/a-site-with-quite-a-long-name"][index] ?? `other/repo-${index}`,
    openPrs: index === 0 ? 3 : 0,
    mergedPrs: index === 0 ? 12 : 1,
    recentMerged12w,
    lastMergedAt: index === 0 ? "2026-12-28T00:00:00.000Z" : "2026-10-12T00:00:00.000Z",
  };
});
const WEEKS = APP_MERGES.map((merges, index) => {
  const merged = index === 0 ? 11 : merges;
  return {
    startDate: new Date(Date.parse(WIDE_FIRST) + index * 7 * 24 * 60 * 60_000)
      .toISOString()
      .slice(0, 10),
    merged,
    sampled: merged,
    repos: index === 0 ? 10 : merges > 0 ? 1 : 0,
    stillOpen: index === 11 ? 2 : 0,
  };
});
const SHIPPING = {
  openTotal: 7,
  openPublic: 3,
  mergedPublic: 900,
  openSampled: 3,
  openBefore: 1,
  repoCount: 24,
  weeks: WEEKS,
  repos: REPOS,
};
/** November 8, sampled. */
const SAMPLED = {
  ...SHIPPING,
  weeks: WEEKS.map((week, index) =>
    index === 4 ? { ...week, merged: 1_118, sampled: 100, repos: 23 } : week,
  ),
};

/** Through the parser so that it cannot differ from what the collector may write. */
function enriched(shipping: Record<string, unknown> = {}): ReadyProfile {
  const parsed = parseGithubProfile(
    JSON.stringify({
      version: 2,
      pollIntervalSec: 900,
      ...SNAPSHOT,
      shipping: { ...SHIPPING, ...shipping },
    }),
  );
  if (parsed === null) throw new Error("The fixture is not valid");
  return {
    status: "ready",
    stale: false,
    refreshing: false,
    refresh: async () => {},
    snapshot: parsed,
  };
}

const project = (key: string, name = "app") => {
  const [environmentId = "", id = ""] = key.split(":");
  return {
    environmentId: EnvironmentId.make(environmentId),
    id: ProjectId.make(id),
    title: `Project ${id}`,
    archivedAt: null,
    repositoryIdentity: {
      canonicalKey: `github.com/acme/${name}`,
      provider: "github",
      owner: "Acme",
      name,
    },
  } as unknown as EnvironmentProject;
};

/** A null height lets the card size itself, as it does on a narrow page. */
async function openWidget(
  width: number,
  height: number | null,
  props: Partial<ComponentProps<typeof GithubShippingWidget>> = {},
) {
  await using stack = new AsyncDisposableStack();
  // Without the app's styles nothing is small, and every size below would pass.
  const style = document.createElement("style");
  style.textContent = appCss + combCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const slot = document.createElement("div");
  slot.className = "grid";
  const resize = (nextWidth: number, nextHeight: number | null) => {
    slot.style.width = `${nextWidth}px`;
    slot.style.height = nextHeight === null ? "auto" : `${nextHeight}px`;
  };
  resize(width, height);
  const widgetOf = (next: typeof props) => (
    <SharedTooltipProvider>
      <button type="button">Before</button>
      <GithubShippingWidget
        profile={enriched()}
        nowMs={NOW}
        projects={[]}
        activeProjects={[]}
        onFilterProject={() => {}}
        className="min-h-0"
        {...next}
      />
    </SharedTooltipProvider>
  );
  const screen = stack.use(await render(widgetOf(props), { container: slot }));
  // Out of the grid, so the card alone fills the slot.
  screen.container.querySelector("button")!.style.position = "fixed";
  const chart = screen.getByRole("group", { name: /by week$/u }).element();
  const weeks = () => [...chart.querySelectorAll<HTMLElement>("[data-week]")];
  const owned = stack.move();
  return {
    screen,
    resize,
    update: (next: typeof props) => screen.rerender(widgetOf(next)),
    card: () => chart.closest<HTMLElement>("[data-comb-panel]")!,
    weekCount: () => weeks().length,
    week: (startDate: string) => chart.querySelector<HTMLElement>(`[data-week="${startDate}"]`)!,
    focused: () => document.activeElement?.getAttribute("data-week") ?? null,
    /** Every week that Tab can stop on. */
    entries: () => weeks().flatMap((week) => (week.tabIndex === 0 ? [week.dataset.week] : [])),
    pinned: () =>
      weeks().flatMap((week) =>
        week.getAttribute("aria-pressed") === "true" ? [week.dataset.week] : [],
      ),
    readout: () => screen.container.querySelector("[data-readout]")!.textContent,
    announced: () => screen.getByRole("status").element().textContent,
    chartHeight: () => chart.getBoundingClientRect().height,
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

describe("GithubShippingWidget", () => {
  it("moves over the weeks from one way in by Tab, and pins with the keyboard", async () => {
    await using widget = await openWidget(460, 320);
    expect(widget.weekCount()).toBe(12);
    expect(widget.entries()).toEqual([THIS_WEEK]);
    expect(widget.readout()).toBe("This week · 4 merged · 1 repo · 6 contributions");

    widget.week(THIS_WEEK).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(widget.focused()).toBe(THIS_WEEK);
    await userEvent.keyboard("{ArrowLeft}");
    expect(widget.focused()).toBe("2026-12-20");
    expect(widget.readout()).toMatch(/^Dec 20–26 · /u);
    await userEvent.keyboard("{Home}{ArrowLeft}");
    expect(widget.focused()).toBe(WIDE_FIRST);
    expect(widget.entries()).toEqual([WIDE_FIRST]);

    await userEvent.keyboard("{Enter}");
    expect(widget.pinned()).toEqual([WIDE_FIRST]);
    expect(widget.announced()).toMatch(/^Pinned October 11, 2026 to October 17, 2026, /u);
    await userEvent.keyboard("{End}");
    expect(widget.focused()).toBe(THIS_WEEK);
    expect(widget.readout()).toMatch(/^Oct 11–17 · /u);

    // Out and back in, Tab lands on the pin.
    await userEvent.tab();
    expect(widget.focused()).toBeNull();
    expect(widget.entries()).toEqual([WIDE_FIRST]);
    await userEvent.tab({ shift: true });
    expect(widget.focused()).toBe(WIDE_FIRST);
    await userEvent.keyboard(" ");
    expect(widget.pinned()).toEqual([]);
    expect(widget.announced()).toBe("Week unpinned");
  });

  it("unpins with Clear and Escape, and leaves an Escape with nothing to clear alone", async () => {
    await using widget = await openWidget(460, 320);
    const escapes: Array<boolean> = [];
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") escapes.push(event.defaultPrevented);
    };
    using stack = new DisposableStack();
    document.addEventListener("keydown", onKeyDown);
    stack.defer(() => document.removeEventListener("keydown", onKeyDown));

    await userEvent.click(widget.week("2026-11-08"));
    await userEvent.keyboard("{Escape}");
    expect(widget.pinned()).toEqual([]);
    await userEvent.keyboard("{Escape}");
    expect(escapes).toEqual([true, false]);

    const clear = widget.screen.getByRole("button", { name: "Clear pinned week" });
    await userEvent.click(widget.week("2026-11-08"));
    await userEvent.tab();
    await expect.element(clear).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(widget.pinned()).toEqual([]);
    expect(widget.focused()).toBe(THIS_WEEK);
    await expect.element(clear).not.toBeInTheDocument();
  });
});

describe("GithubShippingWidget with pull requests by week", () => {
  const NOV_8 = "2026-11-08";
  const popup = () => page.getByRole("dialog");
  const moreButton = (widget: Awaited<ReturnType<typeof openWidget>>, name = "View top 10") =>
    widget.screen.getByRole("button", { name, exact: true });

  it("links the summary to the author's pull requests", async () => {
    await using widget = await openWidget(460, null, { profile: enriched() });
    const open = widget.screen.getByRole("link", { name: /^3 open/u });
    await expect
      .element(open)
      .toHaveAttribute("href", "https://github.com/pulls?q=is%3Apr+is%3Aopen+author%3Aexample");
    await expect.element(open).toHaveAttribute("rel", "noopener noreferrer");
    await expect
      .element(open)
      .toHaveAccessibleName(/7 open with private ones\. 1 opened before these 12 weeks/u);
    // The weeks add up to 21, which is not the lifetime total.
    const merged = widget.screen.getByRole("link", { name: /^21 merged/u });
    await expect
      .element(merged)
      .toHaveAttribute("href", "https://github.com/pulls?q=is%3Apr+is%3Amerged+author%3Aexample");
    await expect.element(merged).toMatchTextContent(/Last 12 weeks/u);
  });

  it("keeps a pin and the focus through a resize and a refresh, until the week is gone", async () => {
    await using widget = await openWidget(460, 320, { profile: enriched() });
    await userEvent.click(widget.week(WIDE_FIRST));
    widget.resize(300, 210);
    await vi.waitFor(() => expect(widget.chartHeight()).toBe(40));
    await widget.update({ profile: enriched({ openTotal: 8 }) });
    expect(widget.pinned()).toEqual([WIDE_FIRST]);
    expect(widget.focused()).toBe(WIDE_FIRST);

    const fresh = enriched();
    const next = { ...fresh.snapshot, calendar: fresh.snapshot.calendar.slice(0, -4) };
    const weeks = [{ ...WEEKS[1]!, startDate: "2026-10-04" }, ...WEEKS.slice(0, -1)];
    await widget.update({
      profile: { ...fresh, snapshot: { ...next, shipping: { ...next.shipping, weeks } } },
    });
    expect(widget.pinned()).toEqual([WIDE_FIRST]);
    await widget.update({ profile: enriched() });
    await userEvent.click(widget.week(THIS_WEEK));
    await widget.update({
      profile: { ...fresh, snapshot: { ...next, shipping: { ...next.shipping, weeks } } },
    });
    expect(widget.pinned()).toEqual([]);
    await widget.update({ profile: enriched() });
    expect(widget.pinned()).toEqual([]);
  });

  it("marks a sample as a lower bound in the readout, the rows and the popover", async () => {
    await using widget = await openWidget(460, null, { profile: enriched(SAMPLED) });
    await userEvent.click(widget.week(NOV_8));
    expect(widget.readout()).toMatch(/^Nov 8–14 · 1,118 merged · ≥23 repos · /u);
    await expect
      .element(widget.screen.getByRole("link", { name: /^acme\/app/u }))
      .toMatchTextContent(/≥12M · 3O/u);
    // A week that was read in full is exact, whatever the others are.
    const app = widget.screen.getByRole("link", { name: /^acme\/app/u });
    await expect.element(app).toHaveAccessibleName(/≥6 merged Nov 8–14/u);
    await userEvent.click(widget.week(THIS_WEEK));
    await expect.element(app).toHaveAccessibleName(/\. 4 merged Dec 27–30/u);
    await userEvent.click(moreButton(widget));
    await expect.element(popup().getByText(/^Observed in up to 100/u)).toBeVisible();
  });

  it("shows ten repositories over the page, and gives the focus back", async () => {
    await using widget = await openWidget(460, null, { profile: enriched() });
    const height = widget.card().offsetHeight;
    await userEvent.click(widget.week(NOV_8));
    const more = moreButton(widget);
    await userEvent.click(more);
    await expect.element(popup().getByText("Top 10 of 24 repos")).toBeVisible();
    await expect.element(popup().getByText(/^Observed/u)).not.toBeInTheDocument();
    const links = popup().getByRole("link");
    expect(links.elements().map((link) => link.getAttribute("href"))).toEqual(
      expect.arrayContaining(
        REPOS.map(({ repo }) => `https://github.com/${repo}/pulls?q=is%3Apr+author%3Aexample`),
      ),
    );
    expect(links.elements()).toHaveLength(10);
    links.elements()[9]!.focus();
    await expect.element(links.nth(9)).toBeInViewport();
    expect(widget.card().offsetHeight).toBe(height);

    // The Escape is for the popover alone, and leaves the pin.
    await userEvent.keyboard("{Escape}");
    await expect.element(popup()).not.toBeInTheDocument();
    await expect.element(more).toHaveFocus();
    expect(widget.pinned()).toEqual([NOV_8]);

    await userEvent.click(more);
    await expect.element(popup()).toBeVisible();
    await userEvent.click(widget.screen.getByRole("heading", { name: "GitHub shipping" }));
    await expect.element(popup()).not.toBeInTheDocument();
  });

  it("filters by a local project next to a link, and links a repository without one", async () => {
    const onFilterProject = vi.fn();
    const props = {
      profile: enriched(),
      projects: [project("laptop:app"), project("laptop:else", "else")],
      onFilterProject,
    };
    await using widget = await openWidget(460, null, props);
    const app = widget.screen.getByRole("button", { name: /^acme\/app\. .*Filters the queue/u });
    await expect.element(app).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(app);
    expect(onFilterProject.mock.calls).toEqual([["laptop:app"]]);
    await widget.update({ ...props, activeProjects: ["laptop:app"] });
    await expect.element(app).toHaveAttribute("aria-pressed", "true");

    const appLink = widget.screen.getByRole("link", {
      name: "Your pull requests in acme/app on GitHub",
    });
    await expect
      .element(appLink)
      .toHaveAttribute("href", "https://github.com/acme/app/pulls?q=is%3Apr+author%3Aexample");
    expect(widget.card().querySelector("a a, a button, button a, button button")).toBeNull();

    const site = widget.screen.getByRole("link", { name: /^acme\/a-site.*Opens on GitHub$/u });
    await expect.element(site).toHaveAttribute("target", "_blank");
    await expect
      .element(widget.screen.getByRole("button", { name: /^acme\/a-site/u }))
      .not.toBeInTheDocument();

    // The same row in the popover, which closes behind it.
    await userEvent.click(moreButton(widget));
    await userEvent.click(popup().getByRole("button", { name: /^acme\/app/u }));
    expect(onFilterProject).toHaveBeenCalledTimes(2);
    await expect.element(popup()).not.toBeInTheDocument();
  });

  it("keeps its links and filters on a stale snapshot", async () => {
    const onFilterProject = vi.fn();
    const fresh = enriched();
    await using widget = await openWidget(460, null, {
      profile: {
        ...fresh,
        stale: true,
        snapshot: { ...fresh.snapshot, staleReason: "gh was not found" },
      },
      projects: [project("laptop:app")],
      onFilterProject,
    });
    await expect
      .element(widget.screen.getByText(/^Stale/u))
      .toMatchTextContent(/gh was not found/u);
    await expect
      .element(widget.screen.getByRole("link", { name: /^3 open/u }))
      .toHaveAttribute("href", "https://github.com/pulls?q=is%3Apr+is%3Aopen+author%3Aexample");
    await userEvent.click(widget.screen.getByRole("button", { name: /^acme\/app/u }));
    expect(onFilterProject.mock.calls).toEqual([["laptop:app"]]);
  });
});

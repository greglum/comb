import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import {
  makeCombProject,
  makeCombThread,
  mountComb,
  openCombThread,
  combOutline,
} from "../combHarness.browser";
import type { CombActions } from "../useCombActions";

const DAY = "2026-12-30T00:00:00.000Z";
type Snapshot = NonNullable<ThreadPullRequestLink["snapshot"]>;

const link = (number: number, snapshot: Partial<Snapshot> | null = {}) =>
  ({
    host: "github.com",
    repository: "acme/app",
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    source: "manual",
    linkedAt: DAY,
    snapshot: snapshot && {
      state: "open",
      title: `Change ${number}`,
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      updatedAt: DAY,
      syncedAt: DAY,
      ...snapshot,
    },
    stack: null,
  }) as ThreadPullRequestLink;

const SHARED = link(12, {
  title: "Keep the queue steady while it loads",
  checksState: "failing",
  reviewDecision: "changes-requested",
});
const THREADS = [
  makeCombThread("Fix the queue", { state: "needsYou", activityAt: 9 }),
  // Read, and held in place, so it is no longer unread.
  makeCombThread("Review the queue", { state: "unread", unread: false, activityAt: 5 }),
  makeCombThread("Check the queue", { activityAt: 3 }),
  makeCombThread("Ship the site", { project: { key: "laptop:site", label: "site" } }),
];
const linksOf = (...links: ReadonlyArray<ReadonlyArray<ThreadPullRequestLink>>) =>
  new Map(links.map((each, index) => [THREADS[index]!.key, each]));
const LINKS = linksOf(
  [SHARED, link(9, null)],
  [SHARED],
  [SHARED],
  [link(40, { title: "sentinel-title" })],
);
const DATA = {
  threads: THREADS,
  projects: [makeCombProject("app"), makeCombProject("site")],
  readPullRequestLinks: () => LINKS,
};
const PICKED = { filters: [{ dimension: "project" as const, keys: ["laptop:app"] }] };
const actions = {} as CombActions;
const HEADING = /^Pull requests linked to threads/u;

describe("pull requests of a picked project", () => {
  it("shows them once a project is picked from the keyboard, and filters as before", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await mountComb(stack, { data: DATA, actions });
    const card = screen.getByRole("region", { name: "Projects" });
    const project = card.getByRole("button", { name: /^app/u });
    await expect.element(project).toHaveAttribute("aria-pressed", "false");
    expect(card.getByRole("region", { name: HEADING }).query()).toBeNull();

    (project.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");

    await expect.element(project).toHaveAttribute("aria-pressed", "true");
    const list = card.getByRole("region", { name: HEADING });
    await expect
      .element(list.getByText(/Open · Checks failing · Changes requested/u))
      .toBeVisible();
    await expect.element(list.getByText("State unknown")).toBeVisible();
    expect(list.getByText(/sentinel-title/u).query()).toBeNull();
    expect(
      combOutline(screen)
        .row(/Ship the site/u)
        .query(),
    ).toBeNull();
    const shared = list.getByRole("link", { name: /^#12 Keep the queue steady/u });
    await expect.element(shared).toHaveAttribute("href", "https://github.com/acme/app/pull/12");
    await expect.element(shared).toHaveAttribute("rel", "noreferrer noopener");

    // From the project on to its first link, that link's threads, and the rest of them.
    (project.element() as HTMLElement).focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(shared).toHaveFocus();
    const threads = list.getByRole("list", { name: "Threads linked to acme/app#12" });
    await expect.poll(() => threads.getByRole("button").elements()).toHaveLength(2);
    await userEvent.keyboard("{Tab}{Tab}{Tab}");
    await expect
      .element(list.getByRole("button", { name: "Show 1 more thread of acme/app#12" }))
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => threads.getByRole("button").elements()).toHaveLength(3);
    await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
    await expect
      .element(list.getByRole("button", { name: "Open thread of #12, Quiet: Review the queue" }))
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => openCombThread(screen)).toBe(THREADS[1]!.key);
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/Keep the queue steady|acme/u);
  });

  it("shows six, then a step more, then six again, and says when none is linked", async () => {
    await using stack = new AsyncDisposableStack();
    const many = linksOf(Array.from({ length: 40 }, (_, index) => link(index + 1)));
    const { screen, updateThreads } = await mountComb(stack, {
      data: { ...DATA, readPullRequestLinks: () => many },
      actions,
      cut: PICKED,
    });
    const list = screen.getByRole("region", { name: HEADING });
    const links = () => list.getByRole("link").elements();
    await expect.poll(links).toHaveLength(6);
    await list.getByRole("button", { name: "Show 25 more pull requests" }).click();
    await expect.poll(links).toHaveLength(31);
    await list.getByRole("button", { name: "Show 9 more pull requests" }).click();
    await expect.poll(links).toHaveLength(40);
    await list.getByRole("button", { name: "Show fewer pull requests" }).click();
    await expect.poll(links).toHaveLength(6);

    await updateThreads([THREADS[1]!]);
    await expect.element(list.getByText("None linked yet")).toBeVisible();
  });

  it("tells two repositories apart, and keeps the start of a long right-to-left title", async () => {
    await using stack = new AsyncDisposableStack();
    const title = "תיקון התור כך שיישאר יציב גם בזמן טעינה ארוכה מאוד ".repeat(6).trim();
    const { screen } = await mountComb(stack, {
      data: {
        ...DATA,
        readPullRequestLinks: () =>
          linksOf([
            link(9, null),
            { ...link(9, null), repository: "acme/site" },
            link(7, { title }),
          ]),
      },
      actions,
      cut: PICKED,
    });
    const list = screen.getByRole("region", { name: HEADING });
    for (const repository of ["acme/app", "acme/site"]) {
      await expect
        .element(list.getByRole("link", { name: new RegExp(`^#9 in ${repository} `, "u") }))
        .toBeVisible();
    }
    const box = list.getByRole("link", { name: /^#7 / }).element();
    const text = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, (node) =>
      node.textContent!.includes("תיקון") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    );
    const first = document.createRange();
    const node = text.nextNode()!;
    const start = node.textContent!.indexOf("ת");
    first.setStart(node, start);
    first.setEnd(node, start + 1);
    const edges = box.getBoundingClientRect();
    expect(first.getBoundingClientRect().right).toBeLessThanOrEqual(edges.right + 1);
    expect(first.getBoundingClientRect().left).toBeGreaterThan(edges.left);
  });

  it("gives threads that share a title and state their own button names", async () => {
    await using stack = new AsyncDisposableStack();
    const threads = ["a", "b", "c"].map((id) =>
      makeCombThread("Fix the queue", { key: `laptop:twin-${id}` }),
    );
    threads.push(makeCombThread("Ship it"));
    const { screen } = await mountComb(stack, {
      data: {
        ...DATA,
        threads,
        readPullRequestLinks: () => new Map(threads.map(({ key }) => [key, [SHARED]])),
      },
      actions,
      cut: PICKED,
    });
    const list = screen.getByRole("list", { name: "Threads linked to acme/app#12" });
    await screen.getByRole("button", { name: /^Show 2 more threads/u }).click();
    for (const place of [1, 2, 3]) {
      await expect
        .element(
          list.getByRole("button", {
            name: new RegExp(`Fix the queue ?, ${place} of 3 with this title$`, "u"),
          }),
        )
        .toBeVisible();
    }
    await expect.element(list.getByRole("button", { name: /: ?Ship it$/u })).toBeVisible();
  });

  it("shows them on a narrow pane after going from the queue to the Comb home", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await mountComb(stack, {
      data: DATA,
      actions,
      cut: PICKED,
      viewport: [420, 900],
    });
    await screen.getByRole("button", { name: "Comb home" }).click();
    const list = screen.getByRole("region", { name: HEADING });
    await expect.element(list.getByRole("link", { name: /^#12/u })).toBeInTheDocument();
  });
});
